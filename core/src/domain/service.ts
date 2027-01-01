import type { PictureRef } from '../storage/pictures-sqlite.ts'
import type { Repository } from './repository.ts'
import type { EventBus } from './bus.ts'
import type { EventDto } from './event.ts'
import { DomainError, HandleTakenError } from './types.ts'
import type { PostWithAuthor, User, Post } from './types.ts'
import type { LogicalStore } from '../logical/store.ts'
import { PostRemovedError, type Act, type RemovalActor } from '../logical/local.ts'
import type { Cursor } from './source-repository.ts'
import type { ReplyPage } from '../storage/page-cards-sqlite.ts'
import { hasReservedWord } from './reserved-names.ts'
import type { ApproveInput, ApproveResult } from '../storage/people-sqlite.ts'
import { bannableDomain, normalizeEmail, type BanKind } from './bans.ts'

// The local-write commands the service drives — all it calls on the store.
export type LocalWriteStore = Pick<LogicalStore,
  'createLocalPost' | 'createAct' | 'aboutOf' | 'bareAct' | 'replyTargetVisible' | 'editLocalPost' | 'deleteLocalPost'
  | 'cancelEvent' | 'deleteLocalAccount' | 'addLocalFollow' | 'removeLocalFollow' | 'updateUserProfile'>

export const HANDLE_RE = /^[a-z0-9-]{1,64}$/

function normalizeHandle(handle: string): string {
  const normalized = handle.toLowerCase()
  if (!HANDLE_RE.test(normalized)) throw new DomainError('invalid handle')
  return normalized
}

// What somebody writes. answers: the shown response to `post` it answers; answerThere: the key of the
// answer from another network. does: for registered, approved members only.
export interface Entry {
  content: string // may be empty with pictures, and for a like, repost or bookmark
  title?: string // of an article
  pictures?: PictureRef[]
  inReplyTo?: { post: Post; answers?: { id: string; page: string }; answerThere?: string } | { page: ReplyPage }
  does?: Act
  event?: EventDto // with a title; for registered, approved members only
  published?: string // from an app: when it was written, never later than now
  once?: string // the browser's number for it: a second one is not made
}
// had: the member did it before; changed: with another answer now. gotWords: that one had none, and has these now. unknown: what it is about may not be seen.
export type SubmitResult = { kind: 'published'; post: PostWithAuthor; gotWords?: true } | { kind: 'had'; id: string; changed?: true } | { kind: 'unknown' | 'guest' | 'waiting' } | { kind: 'held' } | { kind: 'full' } | { kind: 'too_long' }

export function createService(repo: Repository, bus: EventBus, publicUrl: string | null, logical: LocalWriteStore) {
  async function ensureLocalUser(handle: string, displayName: string): Promise<User> {
    const normalized = normalizeHandle(handle)
    for (let attempt = 0; attempt < 2; attempt++) {
      const existing = await repo.getUserByHandle(normalized)
      if (existing) {
        if (existing.kind !== 'local') throw new DomainError('handle belongs to a remote user')
        return existing
      }
      try {
        return await repo.createLocalUser({ handle: normalized, displayName })
      } catch (err) {
        if (err instanceof HandleTakenError && attempt === 0) continue // lost the race; re-read
        throw err
      }
    }
    throw new DomainError('handle lookup raced') // unreachable in practice
  }

  // The one way a local account goes away: core rows and login in one transaction, so
  // a crash cannot leave a working login behind.
  // `feeds` also deletes the other feeds they added, listed first because their
  // subscriptions go with the account.
  function destroyAccount(user: { id: string; authUserId: string | null }, opts: { feeds?: boolean } = {}): void {
    repo.people.write(() => {
      const now = new Date().toISOString()
      const others = opts.feeds ? repo.sources.accountFeeds(user.id).others.map((f) => f.id) : []
      logical.deleteLocalAccount({ accountId: user.id, actorId: user.id, now })
      if (user.authUserId) repo.deleteAuthRows(user.authUserId)
      repo.sources.removeSources(others, user.id, now)
    })
  }

  async function published(author: User, id: string, bareLike = false): Promise<PostWithAuthor> {
    const stored = await repo.getPost(id)
    bus.emitNewPost({ authorId: author.id, handle: author.handle, bareLike })
    return { ...(stored as Post), author }
  }

  const service = {
    // Sign-ups that never verified go with the ban; a verified account is a person who
    // may be innocent (a whole-domain ban), so it is reported instead.
    addBan(kind: BanKind, value: string): { removedSignUps: number; stillActive: string[] } {
      return repo.people.write(() => {
        repo.people.addBan(kind, value, new Date().toISOString())
        const matches = repo.people.accountsMatching(kind, value)
        const unverified = matches.filter((m) => !m.verified)
        for (const m of unverified) {
          if (m.userId) destroyAccount({ id: m.userId, authUserId: m.authUserId })
          else repo.deleteAuthRows(m.authUserId)
        }
        return { removedSignUps: unverified.length, stillActive: matches.filter((m) => m.verified).map((m) => m.label) }
      })
    },
    async banPerson(userId: string, wholeDomain: boolean, opts: { feeds?: boolean } = {}): Promise<{ removedSignUps: number; stillActive: string[] } | { error: 'unknown' | 'remote' }> {
      const user = await repo.getUser(userId)
      if (!user) return { error: 'unknown' }
      if (user.kind !== 'local') return { error: 'remote' }
      const email = repo.people.emailOfPerson(userId) // null for a guest: only delete
      const domain = email && wholeDomain ? bannableDomain(email) : null
      const wasPublic = repo.people.isVisible(user.id)
      const result = repo.people.write(() => {
        destroyAccount(user, opts)
        const r = email ? service.addBan('email', normalizeEmail(email)) : { removedSignUps: 0, stillActive: [] }
        if (!domain) return r
        const d = service.addBan('domain', domain)
        return { removedSignUps: r.removedSignUps + d.removedSignUps, stillActive: [...new Set([...r.stillActive, ...d.stillActive])] }
      })
      if (wasPublic) bus.emitNewPost({ authorId: user.id, handle: user.handle }) // peers drop the account's posts too
      return result
    },

    async createLocalPostAs(handle: string, displayName: string, content: string, replyTo?: Post, more: { title?: string; answersPage?: string; replyPage?: ReplyPage; pictures?: PictureRef[]; event?: EventDto; published?: string; once?: string } = {}): Promise<PostWithAuthor> {
      const author = await ensureLocalUser(handle, displayName)
      // The command atomically commits the post + logical metadata +
      // journal upsert in one write. Read the stored post back (the write API's response shape)
      // (posts stays the content authority), then emit only the after-commit
      // local-feed push hint.
      const dto = logical.createLocalPost({ author, content, replyToId: replyTo?.id ?? null, now: new Date().toISOString(), publicUrl: publicUrl ?? null, ...more })
      return published(author, dto.id)
    },
    byNumber(authorId: string, key: string) { return repo.people.byNumber(authorId, key) },
    people: repo.people,
    profiles: repo.profiles,
    pageCards: repo.pageCards,
    linkCards: repo.linkCards,
    pictures: repo.pictures,
    // What the create routes call. A person who is not approved writes into the
    // waiting list instead; publishing (approval off) approves them, so whoever has a
    // public post is always approved.
    async submitPost(author: User, { content, title, pictures, inReplyTo, does, event, published: writtenAt, once }: Entry): Promise<SubmitResult> {
      const now = new Date().toISOString()
      if (does) {
        const kind = service.mayNotAct(author.id)
        if (kind) return { kind }
        const made = logical.createAct({ author, act: does, content, pictures, now, published: writtenAt, once })
        if (!made) return { kind: 'unknown' }
        repo.people.stampApproved(author.id, now)
        if (made.changed) bus.emitNewPost({ authorId: author.id, handle: author.handle, bareLike: logical.bareAct(made.id) !== null })
        if (made.gotWords) return { kind: 'published', gotWords: true, post: await published(author, made.id) }
        return made.isNew ? { kind: 'published', post: await published(author, made.id, !content && does.does !== 'repost') } : { kind: 'had', id: made.id, changed: made.changed }
      }
      const no = event && service.mayNotAct(author.id)
      if (no) return { kind: no }
      const { post: replyTo, answers, answerThere, page: replyPage } = (inReplyTo ?? {}) as Partial<Extract<Entry['inReplyTo'], { post: Post }> & { page: ReplyPage }>
      if (!repo.people.isVisible(author.id)) {
        return { kind: repo.people.hold({ authorId: author.id, content, title, replyToId: replyTo?.id ?? null, answers: answers?.id, answerThere, replyPage, pictures, now, once }) }
      }
      const post = await service.createLocalPostAs(author.handle, author.displayName, content, replyTo, { title, answersPage: answers?.page, replyPage, pictures, event, published: writtenAt, once })
      repo.people.stampApproved(author.id, now)
      return { kind: 'published', post }
    },
    // Who may not like, repost, bookmark, quote or make an event, and why.
    mayNotAct(userId: string): 'guest' | 'waiting' | null {
      return repo.people.isGuest(userId) ? 'guest' : repo.people.isVisible(userId) ? null : 'waiting'
    },
    aboutOf(id: string) { return logical.aboutOf(id) },
    bareAct(id: string) { return logical.bareAct(id) },
    // A post deleted between the route's lookup and this write refuses the edit, and so does a bare
    // like, repost or bookmark (editLocalPost's PostRemovedError). Returned as a typed result,
    // matching deletePost's error-union below, so the route picks the status
    // instead of a thrown error falling through to app.onError's generic 500.
    async editLocalPost(post: Post, content: string, author: User, pictures?: PictureRef[], title?: string, event?: EventDto): Promise<PostWithAuthor | { error: 'removed' }> {
      let result
      try {
        result = logical.editLocalPost({ postId: post.id, authorId: author.id, content, title, pictures, event, now: new Date().toISOString() })
      } catch (err) {
        if (err instanceof PostRemovedError) return { error: 'removed' }
        throw err
      }
      const entry: PostWithAuthor = { ...post, title: result.title, content: result.content as string, editedAt: result.updatedAt, author }
      if (!result.unchanged) bus.emitNewPost({ authorId: author.id, handle: author.handle })
      return entry
    },
    // False: it is no event, or was cancelled before.
    cancelEvent(post: Post, author: User): boolean {
      const done = logical.cancelEvent({ postId: post.id, now: new Date().toISOString() })
      if (done) bus.emitNewPost({ authorId: author.id, handle: author.handle })
      return done
    },
    // The reply-target resolver: a reply may target a remote item that exists
    // ONLY in logical_items_v2 (posts holds local content only), so the posts
    // lookup alone would 404 every reply to an RSS/instance item. The returned
    // minimal {id} is safe: createLocalPostAs reads ONLY replyTo.id.
    async resolveReplyTarget(id: string): Promise<Post | null> {
      if (!logical.replyTargetVisible(id)) return null
      const post = await repo.getPost(id)
      return post ?? ({ id } as Post)
    },
    getPost(id: string) {
      return repo.getPost(id)
    },
    getUser(id: string) {
      return repo.getUser(id)
    },
    getUserByHandle(handle: string) {
      return repo.getUserByHandle(handle)
    },

    // getUserByHandle for anything the public can reach. Admin routes and unfollow
    // keep the plain one.
    async getPublicUser(handle: string) {
      const user = await repo.getUserByHandle(handle)
      return user && repo.people.isVisible(user.id) ? user : undefined
    },
    async updateUserProfile(userId: string, patch: { handle?: string; displayName?: string }, opts: { isAdmin?: boolean } = {}) {
      const normalized = {
        ...patch,
        ...(patch.handle !== undefined ? { handle: normalizeHandle(patch.handle) } : {}),
        ...(patch.displayName !== undefined ? { displayName: (() => {
          const trimmed = patch.displayName.trim()
          if (!trimmed) throw new DomainError('displayName must not be blank')
          return trimmed
        })() } : {}),
      }
      if (!opts.isAdmin) {
        const cur = await repo.getUser(userId)
        for (const field of ['handle', 'displayName'] as const) {
          const v = normalized[field]
          // Only a value that changes: the settings form always sends both.
          if (v !== undefined && v !== cur?.[field] && hasReservedWord(v)) throw new DomainError('that name is reserved')
        }
      }
      // The update and its one Personal reset commit in one atomic write.
      return logical.updateUserProfile(userId, normalized)
    },
    countFollowers(userId: string) {
      return repo.countFollowers(userId)
    },
    countPostsByAuthor(authorId: string) {
      return repo.countPostsByAuthor(authorId)
    },
    async addFollow(follower: User, target: User): Promise<boolean> {
      if (follower.kind !== 'local') throw new DomainError('follower must be a local user')
      // Instance targets are global (Decision B) and self-follows are meaningless —
      // mint nothing for either.
      if (target.feedType === 'instance' || target.id === follower.id) return false
      // A real new edge commits with one Personal reset.
      logical.addLocalFollow({ followerId: follower.id, followedId: target.id, now: new Date().toISOString() })
      return true
    },
    async removeFollow(followerId: string, target: User): Promise<void> {
      logical.removeLocalFollow({ followerId, followedId: target.id, now: new Date().toISOString() })
      if (target.kind === 'remote' && (target.feedType === 'person' || target.feedType === 'webfeed')
          && (await repo.countFollowers(target.id)) === 0) {
        repo.deleteUserCascade(target.id) // orphaned self-serve feed → stop polling. Instances never auto-cleaned.
      }
    },
    instanceStats() { return repo.instanceStats() },
    listUsers(cursor: Cursor | undefined, limit: number, opts?: { people?: boolean; q?: string }) { return repo.listUsers(cursor, limit, opts) },
    // Everything the admin Users page shows about one person.
    personDetail(id: string) {
      const person = repo.listUsers(undefined, 1, { people: true, id }).items[0]
      if (!person) return undefined
      const feeds = repo.sources.accountFeeds(id)
      const { count, posts } = repo.people.recentPosts(id)
      return {
        person, email: repo.people.emailOfPerson(id), postCount: count, posts, held: repo.people.listHeld(id),
        profile: repo.profiles.forReview(id), feedsGone: feeds.gone.length, otherFeeds: feeds.others,
      }
    },
    // Empties what they say about themselves; the account stays.
    async removeProfile(id: string): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
      const user = await repo.getUser(id)
      if (!user) return { error: 'unknown' }
      if (user.kind !== 'local') return { error: 'remote' }
      repo.profiles.clear(id, new Date().toISOString())
      return { ok: true }
    },
    async deleteLocalAccount(handle: string, opts: { feeds?: boolean } = {}): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
      const user = await repo.getUserByHandle(normalizeHandle(handle))
      if (!user) return { error: 'unknown' }
      if (user.kind !== 'local') return { error: 'remote' }
      // Terminal deletion of every post under ONE reset barrier (spec §2.6).
      const wasPublic = repo.people.isVisible(user.id)
      destroyAccount(user, opts)
      // Peers drop the account's posts too. Never-public people: a ping would hand out their handle.
      if (wasPublic) bus.emitNewPost({ authorId: user.id, handle: user.handle })
      return { ok: true }
    },
    async deletePerson(userId: string, opts: { feeds?: boolean } = {}): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
      const user = await repo.getUser(userId)
      return user ? service.deleteLocalAccount(user.handle, opts) : { error: 'unknown' }
    },
    async approvePerson(input: Omit<ApproveInput, 'now' | 'publicUrl'>): Promise<ApproveResult> {
      const result = repo.people.approve({ ...input, now: new Date().toISOString(), publicUrl })
      if (result.kind === 'approved' && result.published > 0) bus.emitNewPost({ authorId: input.userId, handle: input.handle })
      return result
    },
    // Nothing of theirs is public, so peers need no notice.
    deleteWaitingGuests(): number {
      return repo.people.write(() => {
        const guests = repo.people.waitingGuests()
        for (const g of guests) destroyAccount(g)
        return guests.length
      })
    },
    // The bus event drives outbound WebSub/rssCloud (the feeds now announce the
    // deletion) and wakes open streams. The author is read before the delete.
    async deletePost(id: string, actor: RemovalActor): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
      const post = await repo.getPost(id)
      if (!post) return { error: 'unknown' }
      if (post.source !== 'local') return { error: 'remote' }
      const author = await repo.getUser(post.authorId)
      const does = logical.bareAct(id)
      logical.deleteLocalPost({ postId: id, actor, now: new Date().toISOString() })
      if (author) bus.emitNewPost({ authorId: post.authorId, handle: author.handle, bareLike: does !== null && does !== 'repost' })
      return { ok: true }
    },
    getSetting(key: string) { return repo.getSetting(key) },
    setSetting(key: string, value: string) { return repo.setSetting(key, value) },
  }
  return service
}

export type Service = ReturnType<typeof createService>
