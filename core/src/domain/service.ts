import type { PictureRef } from '../storage/pictures-sqlite.ts'
import type { Repository } from './repository.ts'
import type { EventBus } from './bus.ts'
import { DomainError, HandleTakenError } from './types.ts'
import type { NewLocalUser, PostWithAuthor, User, Post } from './types.ts'
import type { LogicalStore } from '../logical/store.ts'
import { PostRemovedError, type RemovalActor } from '../logical/local.ts'
import type { Cursor } from './source-repository.ts'
import type { ReplyPage } from '../storage/page-cards-sqlite.ts'
import { hasReservedWord } from './reserved-names.ts'
import type { ApproveInput, ApproveResult } from '../storage/people-sqlite.ts'
import { bannableDomain, normalizeEmail, type BanKind } from './bans.ts'

// The local-write commands the service drives — all it calls on the store.
export type LocalWriteStore = Pick<LogicalStore,
  'createLocalPost' | 'replyTargetVisible' | 'editLocalPost' | 'deleteLocalPost'
  | 'deleteLocalAccount' | 'addLocalFollow' | 'removeLocalFollow' | 'updateUserProfile'>

export const HANDLE_RE = /^[a-z0-9-]{1,64}$/

function normalizeHandle(handle: string): string {
  const normalized = handle.toLowerCase()
  if (!HANDLE_RE.test(normalized)) throw new DomainError('invalid handle')
  return normalized
}

export type SubmitResult = { kind: 'published'; post: PostWithAuthor } | { kind: 'held' } | { kind: 'full' } | { kind: 'too_long' }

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

    async createLocalPostAs(handle: string, displayName: string, content: string, replyTo?: Post, answersPage?: string, replyPage?: ReplyPage, pictures?: PictureRef[]): Promise<PostWithAuthor> {
      const author = await ensureLocalUser(handle, displayName)
      // v2-on: the command atomically commits the post + logical metadata +
      // journal upsert in one write. Read the stored post back (the write API's response shape)
      // (posts stays the content authority), then emit only the after-commit
      // local-feed push hint. Logical threading owns adoption (Task 7), so the v1
      // adoptOrphans sweep is not run here.
      const dto = logical.createLocalPost({ author, content, replyToId: replyTo?.id ?? null, now: new Date().toISOString(), publicUrl: publicUrl ?? null, answersPage, replyPage, pictures })
      const stored = await repo.getPost(dto.id)
      const entry: PostWithAuthor = { ...(stored as Post), author }
      bus.emitNewPost({ authorId: author.id, handle: author.handle })
      return entry
    },
    people: repo.people,
    profiles: repo.profiles,
    pageCards: repo.pageCards,
    linkCards: repo.linkCards,
    pictures: repo.pictures,
    // What the create routes call. A person who is not approved writes into the
    // waiting list instead; publishing (approval off) approves them, so whoever has a
    // public post is always approved. `answers`: the shown response to replyTo it answers.
    async submitPost(author: User, content: string, replyTo?: Post, answers?: { id: string; page: string }, replyPage?: ReplyPage, pictures?: PictureRef[]): Promise<SubmitResult> {
      const now = new Date().toISOString()
      if (!repo.people.isVisible(author.id)) {
        return { kind: repo.people.hold({ authorId: author.id, content, replyToId: replyTo?.id ?? null, answers: answers?.id, replyPage, pictures, now }) }
      }
      const post = await service.createLocalPostAs(author.handle, author.displayName, content, replyTo, answers?.page, replyPage, pictures)
      repo.people.stampApproved(author.id, now)
      return { kind: 'published', post }
    },
    // A post deleted between the route's lookup and this write refuses the edit
    // (editLocalPost's PostRemovedError). Returned as a typed result,
    // matching deletePost's error-union below, so the route picks the status
    // instead of a thrown error falling through to app.onError's generic 500.
    async editLocalPost(post: Post, content: string, author: User, pictures?: PictureRef[]): Promise<PostWithAuthor | { error: 'removed' }> {
      let result
      try {
        result = logical.editLocalPost({ postId: post.id, authorId: author.id, content, pictures, now: new Date().toISOString() })
      } catch (err) {
        if (err instanceof PostRemovedError) return { error: 'removed' }
        throw err
      }
      const entry: PostWithAuthor = { ...post, content: result.content as string, editedAt: result.updatedAt, author }
      if (!result.unchanged) bus.emitNewPost({ authorId: author.id, handle: author.handle })
      return entry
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
    getUserByHandle(handle: string) {
      return repo.getUserByHandle(handle)
    },

    // getUserByHandle for anything the public can reach. Admin routes and unfollow
    // keep the plain one.
    async getPublicUser(handle: string) {
      const user = await repo.getUserByHandle(handle)
      return user && repo.people.isVisible(user.id) ? user : undefined
    },
    getUserByAuthUserId(authUserId: string) {
      return repo.getUserByAuthUserId(authUserId)
    },
    setAuthUserId(userId: string, authUserId: string) {
      return repo.setAuthUserId(userId, authUserId)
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
      // v2-on: the update and its one Personal reset commit in one atomic write.
      return logical.updateUserProfile(userId, normalized)
    },
    createLocalUser(u: NewLocalUser) {
      return repo.createLocalUser(u)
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
      // v2-on: a real new edge commits with one Personal reset.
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
    listFollowing(userId: string) {
      return repo.listFollowing(userId)
    },
    instanceStats(v2: boolean) { return repo.instanceStats(v2) },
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
    async removeRemoteFeed(handle: string): Promise<{ ok: true } | { error: 'unknown' | 'local' }> {
      const user = await repo.getUserByHandle(normalizeHandle(handle))
      if (!user) return { error: 'unknown' }
      if (user.kind !== 'remote') return { error: 'local' }
      repo.deleteUserCascade(user.id)
      return { ok: true }
    },
    async deleteLocalAccount(handle: string, opts: { feeds?: boolean } = {}): Promise<{ ok: true } | { error: 'unknown' | 'remote' }> {
      const user = await repo.getUserByHandle(normalizeHandle(handle))
      if (!user) return { error: 'unknown' }
      if (user.kind !== 'local') return { error: 'remote' }
      // v2-on: terminal deletion of every post under ONE reset barrier (spec §2.6).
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
      logical.deleteLocalPost({ postId: id, actor, now: new Date().toISOString() })
      if (author) bus.emitNewPost({ authorId: post.authorId, handle: author.handle })
      return { ok: true }
    },
    getSetting(key: string) { return repo.getSetting(key) },
    setSetting(key: string, value: string) { return repo.setSetting(key, value) },
  }
  return service
}

export type Service = ReturnType<typeof createService>
