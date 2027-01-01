import { setPictures, SqlitePictures, type PictureRef } from './pictures-sqlite.ts'
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { personVisibleSql } from './person-visible.ts'
import { jpegUri, SqliteProfiles, type ReviewProfile } from './profiles-sqlite.ts'
import { cardDto, SqlitePageCards, type ReplyPage } from './page-cards-sqlite.ts'
import type { PageCardDto } from '../logical/types.ts'
import { bannableDomain, banMatches, type BanKind } from '../domain/bans.ts'
import type { Cursor } from '../domain/source-repository.ts'
import { clampLimit, splitPage } from '../domain/source-repository.ts'
import type { Page, User } from '../domain/types.ts'
import { createLocalPost } from '../logical/local.ts'
import { byNumber, keepNumber } from '../logical/once.ts'
import { bareLike } from '../logical/item-visible.ts'
import { itemOrdinaryVisible } from '../logical/projector.ts'
import { WebmentionStore } from '../webmentions/store.ts'
import { noteAnswer } from '../networks/shown.ts'

export const MAX_HELD = 10
// Lower than an approved person's 100,000: a waiting post is text nobody has vetted yet.
export const MAX_HELD_CHARS = 10_000

export interface HeldPost { id: string; title: string | null; content: string; inReplyToId: string | null; createdAt: string; answers: string | null; page: HeldPage | null } // answers: a response's id
export interface HeldPage { url: string; card: PageCardDto | null } // the web page a waiting post answers
// Pictures as data: URIs: before approval they have no address.
interface HeldPictures { authorPhoto: string | null; picture: string | null }
export interface ShownHeldPost extends HeldPost { page: (HeldPage & HeldPictures) | null; pictures: PictureRef[] }
export interface ReviewEntry { id: string; handle: string; displayName: string; email: string | null; isGuest: boolean; createdAt: string; banDomain: string | null; posts: ShownHeldPost[]; profile: ReviewProfile }
export interface ApproveInput { userId: string; handle: string; displayName: string; postIds: string[]; profileUpdatedAt: string | null; now: string; publicUrl: string | null }
export type ApproveResult = { kind: 'approved'; published: number; dropped: number } | { kind: 'changed' } | { kind: 'unknown' }

// Who belongs on the review page (spec §4). The inner join drops a guest left behind
// by a login: with no auth row its posts would no longer count as a guest's.
const REVIEW_FROM = `FROM users u JOIN user au ON au.id = u.auth_user_id
  WHERE u.kind = 'local' AND (EXISTS (SELECT 1 FROM held_posts h WHERE h.author_id = u.id)
    OR (au.isAnonymous IS NOT 1 AND NOT ${personVisibleSql('u')}))`

// People and their standing: approval, posts waiting for it, review, bans.
export class SqlitePeople {
  private raw: Database.Database
  private profiles: SqliteProfiles
  private webmentions: WebmentionStore
  private pageCards: SqlitePageCards
  private pictures: SqlitePictures

  constructor(raw: Database.Database) {
    this.raw = raw
    this.profiles = new SqliteProfiles(raw)
    this.webmentions = new WebmentionStore(raw)
    this.pageCards = new SqlitePageCards(raw)
    this.pictures = new SqlitePictures(raw)
  }

  // One transaction for work that spans stores; nested writes become savepoints.
  write<T>(fn: () => T): T {
    return this.raw.transaction(fn).immediate()
  }

  isVisible(userId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${personVisibleSql('u')}`).get(userId) !== undefined
  }

  byNumber(authorId: string, key: string) {
    return byNumber(this.raw, authorId, key)
  }

  isGuest(userId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM users u JOIN user au ON au.id = u.auth_user_id WHERE u.id = ? AND au.isAnonymous = 1`).get(userId) !== undefined
  }

  // Whoever gave this handle up, by the one they have now. Null while somebody has it.
  movedTo(handle: string): string | null {
    return (this.raw.prepare(
      `SELECT u.handle FROM retired_handles r JOIN users u ON u.id = r.user_id
       WHERE r.handle = @h AND NOT EXISTS (SELECT 1 FROM users WHERE handle = @h) AND ${personVisibleSql('u')}`,
    ).pluck().get({ h: handle }) as string | undefined) ?? null
  }

  // Keyed by login: a signed-in account may have no `users` row yet, which waits too.
  isWaitingAuthUser(authUserId: string): boolean {
    const off = this.raw.prepare(`SELECT 1 FROM instance_settings WHERE key = 'approval' AND value = 'off'`).get()
    if (off) return false
    return this.raw.prepare(`SELECT 1 FROM users WHERE auth_user_id = ? AND approved_at IS NOT NULL`).get(authUserId) === undefined
  }

  stampApproved(userId: string, now: string): void {
    // Read first: sessionAuth calls this on every admin request.
    if (!this.raw.prepare(`SELECT 1 FROM users WHERE id = ? AND approved_at IS NULL`).get(userId)) return
    this.raw.prepare(`UPDATE users SET approved_at = ? WHERE id = ? AND approved_at IS NULL`).run(now, userId)
  }

  hold(input: { authorId: string; title?: string; content: string; replyToId: string | null; answers?: string; answerThere?: string; replyPage?: ReplyPage; pictures?: PictureRef[]; now: string; once?: string }): 'held' | 'full' | 'too_long' {
    if (input.content.length > MAX_HELD_CHARS) return 'too_long'
    return this.write(() => {
      const n = this.raw.prepare(`SELECT count(*) FROM held_posts WHERE author_id = ?`).pluck().get(input.authorId) as number
      if (n >= MAX_HELD) return 'full'
      const id = randomUUID()
      this.raw.prepare(`INSERT INTO held_posts (id, author_id, content, in_reply_to_id, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(id, input.authorId, input.content, input.replyToId, input.now)
      if (input.title) this.raw.prepare(`INSERT INTO held_titles (held_post_id, title) VALUES (?, ?)`).run(id, input.title)
      if (input.answers) this.raw.prepare(`INSERT INTO held_answers (held_post_id, webmention_id) VALUES (?, ?)`).run(id, input.answers)
      if (input.answerThere) this.raw.prepare(`INSERT INTO held_network_replies (held_post_id, answer) VALUES (?, ?)`).run(id, input.answerThere)
      if (input.replyPage) this.raw.prepare(`INSERT INTO held_page_replies (held_post_id, url, card_id) VALUES (?, ?, ?)`).run(id, input.replyPage.url, input.replyPage.cardId)
      if (input.pictures?.length) setPictures(this.raw, input.authorId, { held: id }, input.pictures)
      keepNumber(this.raw, input.authorId, input.once, null, input.now)
      return 'held'
    })
  }

  // rowid breaks ties: two posts can share a millisecond.
  listHeld(authorId: string): HeldPost[] {
    const rows = this.raw.prepare(
      `SELECT h.id, t.title, h.content, h.in_reply_to_id AS inReplyToId, h.created_at AS createdAt, a.webmention_id AS answers, p.url AS pageUrl, p.card_id AS cardId
       FROM held_posts h LEFT JOIN held_answers a ON a.held_post_id = h.id LEFT JOIN held_page_replies p ON p.held_post_id = h.id LEFT JOIN held_titles t ON t.held_post_id = h.id
       WHERE h.author_id = ? ORDER BY h.created_at, h.rowid`,
    ).all(authorId) as (Omit<HeldPost, 'page'> & { pageUrl: string | null; cardId: string | null })[]
    return rows.map(({ pageUrl, cardId, ...h }) => ({ ...h, page: pageUrl === null ? null : { url: pageUrl, card: cardId ? cardDto(this.raw, cardId) : null } }))
  }

  // With the pictures, for a page that shows the posts. Several posts may answer with one card.
  showHeld(authorId: string): ShownHeldPost[] {
    const read = new Map<string, HeldPictures>()
    const picturesOf = (cardId: string): HeldPictures => {
      let found = read.get(cardId)
      if (!found) {
        const p = this.pageCards.pictures(cardId)
        found = { authorPhoto: p?.author ? jpegUri(p.author) : null, picture: p?.picture ? jpegUri(p.picture) : null }
        read.set(cardId, found)
      }
      return found
    }
    return this.listHeld(authorId).map((h) => ({ ...h, pictures: this.pictures.ofHeld(h.id), page: h.page && { ...h.page, ...(h.page.card ? picturesOf(h.page.card.id) : { authorPhoto: null, picture: null }) } }))
  }

  deleteHeld(authorId: string, id: string): boolean {
    return this.raw.prepare(`DELETE FROM held_posts WHERE id = ? AND author_id = ?`).run(id, authorId).changes > 0
  }

  countReview(): number {
    return this.raw.prepare(`SELECT count(*) ${REVIEW_FROM}`).pluck().get() as number
  }

  listReview(input: { cursor?: Cursor; limit: number; registeredOnly: boolean }): Page<ReviewEntry> {
    const lim = clampLimit(input.limit)
    const after = input.cursor
    const rows = this.raw.prepare(
      `SELECT u.id AS id, u.handle AS handle, u.display_name AS displayName, u.created_at AS created_at, au.email AS email, au.isAnonymous AS anon
       ${REVIEW_FROM} ${input.registeredOnly ? 'AND au.isAnonymous IS NOT 1' : ''}
       ${after ? 'AND (u.created_at > ? OR (u.created_at = ? AND u.id > ?))' : ''}
       ORDER BY u.created_at, u.id LIMIT ?`,
    ).all(...(after ? [after.createdAt, after.createdAt, after.id] : []), lim + 1) as { id: string; handle: string; displayName: string; created_at: string; email: string; anon: number | null }[]
    const { page, nextCursor } = splitPage(rows, lim)
    return {
      items: page.map((r) => ({
        id: r.id, handle: r.handle, displayName: r.displayName, createdAt: r.created_at,
        isGuest: r.anon === 1, email: r.anon === 1 ? null : r.email, posts: this.showHeld(r.id),
        banDomain: r.anon === 1 ? null : bannableDomain(r.email), profile: this.profiles.forReview(r.id),
      })),
      nextCursor,
    }
  }

  // Approves what the admin SAW: a post, a name or a profile that arrived after the page was
  // rendered refuses the whole thing. A post deleted meanwhile does not.
  approve(input: ApproveInput): ApproveResult {
    return this.write(() => {
      const u = this.raw.prepare(
        `SELECT u.id, u.handle, u.display_name AS displayName, u.created_at AS createdAt, u.auth_user_id AS authUserId
         FROM users u JOIN user au ON au.id = u.auth_user_id WHERE u.id = ? AND u.kind = 'local'`,
      ).get(input.userId) as Pick<User, 'id' | 'handle' | 'displayName' | 'createdAt' | 'authUserId'> | undefined
      if (!u) return { kind: 'unknown' }
      const held = this.listHeld(u.id)
      if (u.handle !== input.handle || u.displayName !== input.displayName || held.some((h) => !input.postIds.includes(h.id))
        || this.profiles.get(u.id).updatedAt !== input.profileUpdatedAt) return { kind: 'changed' }
      this.stampApproved(u.id, input.now)
      const author: User = { ...u, kind: 'local', feedUrl: null }
      const base = Date.parse(input.now)
      let published = 0, dropped = 0
      for (const h of held) {
        if (h.inReplyToId && !itemOrdinaryVisible(this.raw, h.inReplyToId)) { dropped++; continue }
        const answersPage = h.answers && h.inReplyToId ? this.webmentions.shownPage(h.answers, h.inReplyToId) : undefined
        if (h.answers && !answersPage) { dropped++; continue } // no longer shown
        // One millisecond apart: equal times would sort by random id.
        // Free for the post to take; what a dropped post had goes with the waiting list.
        const pictures = this.pictures.ofHeld(h.id)
        this.raw.prepare(`UPDATE post_pictures SET held_id = NULL WHERE held_id = ?`).run(h.id)
        const post = createLocalPost({ tx: this.raw, pictures, author, title: h.title ?? undefined, content: h.content, replyToId: h.inReplyToId, now: new Date(base + published).toISOString(), publicUrl: input.publicUrl, answersPage, replyPage: h.page ? { url: h.page.url, cardId: h.page.card?.id ?? null } : undefined })
        const there = this.raw.prepare(`SELECT answer FROM held_network_replies WHERE held_post_id = ?`).pluck().get(h.id) as string | undefined
        if (there) noteAnswer(this.raw, post.id, there) // no longer shown: an ordinary reply
        published++
      }
      this.raw.prepare(`DELETE FROM held_posts WHERE author_id = ?`).run(u.id)
      return { kind: 'approved', published, dropped }
    })
  }

  waitingGuests(): { id: string; authUserId: string }[] {
    return this.raw.prepare(
      `SELECT u.id AS id, au.id AS authUserId FROM users u JOIN user au ON au.id = u.auth_user_id
       WHERE au.isAnonymous = 1 AND u.approved_at IS NULL AND EXISTS (SELECT 1 FROM held_posts h WHERE h.author_id = u.id)`,
    ).all() as { id: string; authUserId: string }[]
  }

  listBans(): { kind: BanKind; value: string; createdAt: string }[] {
    return this.raw.prepare(`SELECT kind, value, created_at AS createdAt FROM bans ORDER BY created_at DESC, value`).all() as { kind: BanKind; value: string; createdAt: string }[]
  }

  // ponytail: scans the list; an index on the address and each parent domain if an
  // instance ever keeps thousands of bans.
  isBanned(email: string): boolean {
    return this.listBans().some((b) => banMatches(b.kind, b.value, email))
  }

  addBan(kind: BanKind, value: string, now: string): void {
    this.raw.prepare(`INSERT INTO bans (kind, value, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(kind, value, now)
  }

  liftBan(kind: BanKind, value: string): boolean {
    return this.raw.prepare(`DELETE FROM bans WHERE kind = ? AND value = ?`).run(kind, value).changes > 0
  }

  // Without bare likes and bookmarks, as the number on the member's page. A bare repost says what it
  // is about, or the admin would see an empty line.
  recentPosts(userId: string): { count: number; posts: { id: string; content: string; createdAt: string }[] } {
    const from = `FROM posts p WHERE p.author_id = ? AND p.source = 'local' AND NOT ${bareLike('p.id')}`
    return {
      count: this.raw.prepare(`SELECT count(*) ${from}`).pluck().get(userId) as number,
      posts: this.raw.prepare(
        `SELECT p.id, ifnull(nullif(substr(p.content, 1, 500), ''), 'Reposted ' || (SELECT about FROM item_acts WHERE logical_item_id = p.id)) AS content, p.published_at AS createdAt
         ${from} ORDER BY p.published_at DESC, p.id DESC LIMIT 20`,
      ).all(userId) as { id: string; content: string; createdAt: string }[],
    }
  }

  // null for a guest, who has only a placeholder address.
  emailOfPerson(userId: string): string | null {
    return (this.raw.prepare(`SELECT au.email FROM users u JOIN user au ON au.id = u.auth_user_id WHERE u.id = ? AND au.isAnonymous IS NOT 1`).pluck().get(userId) as string | undefined) ?? null
  }

  accountsMatching(kind: BanKind, value: string): { authUserId: string; userId: string | null; label: string; verified: boolean }[] {
    const rows = this.raw.prepare(
      `SELECT au.id AS authUserId, au.email AS email, au.emailVerified AS verified, u.id AS userId, u.handle AS handle
       FROM user au LEFT JOIN users u ON u.auth_user_id = au.id WHERE au.isAnonymous IS NOT 1`,
    ).all() as { authUserId: string; email: string; verified: number; userId: string | null; handle: string | null }[]
    return rows.filter((r) => banMatches(kind, value, r.email))
      .map((r) => ({ authUserId: r.authUserId, userId: r.userId, label: r.handle ? `@${r.handle}` : r.email, verified: r.verified === 1 }))
  }
}
