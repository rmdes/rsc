import { setPictures, type PictureRef } from '../storage/pictures-sqlite.ts'
import { randomUUID } from 'node:crypto'
import type { WriteTx } from './database.ts'
import type { Does, LogicalItemDto } from './types.ts'
import type { EventDto, Rsvp } from '../domain/event.ts'
import { DomainError, type User, type AuditCategory } from '../domain/types.ts'
import { appendJournal } from './journal.ts'
import { wouldCycle, sweepStructuralTombstones, scheduleOrphanWork } from './threading.ts'
import { reapSourceIfOrphaned } from '../domain/source-repository.ts'
import { deriveRoot } from './roots.ts'
// parentReplyRef must mirror what projectRemote emits, so it lives there; local.ts
// already reaches projector.ts through threading.ts, so this adds no cycle.
import { forgetTags, settleTags } from './tags.ts'
import { ownEvent, parentReplyRef, postAt } from './projector.ts'
import { aboutKey, forgetAbout, isBare, saveAct, storedAct } from './acts.ts'
import { queueExpand } from '../webmentions/store.ts'
import { siteOf } from '../webmentions/rules.ts'
import { firstLink } from '../link-cards/pick.ts'
import { dropCard, queueCard } from '../link-cards/store.ts'
import { editableText, linkNames, recordMentions, safely } from './mentions.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import type { ReplyPage } from '../storage/page-cards-sqlite.ts'
import { keepNumber } from './once.ts'

// Local-origin bridge (spec §2.6). `posts`/`post_revisions` stay the SOLE
// authority for local content, revisions, and authorship; logical metadata never
// duplicates mutable content. A local logical item has id === post.id and exactly
// one restrictive local-origin reference. Create/edit/delete and account deletion
// commit local storage + logical metadata + journal effects in the caller's ONE
// write transaction (the passed `tx`) — a fault before commit rolls back all of it.
//
// ponytail: reply counts, the reply address and Local/Public classification in the returned DTO are
// read-time projection authority (spec §3.1); the commands return them as 0/null/false
// placeholders — the projector (Task 8) derives the real values. Only the fields a
// mutation actually owns (id, origin, content, ancestry edge, permalink, timing)
// are authoritative here.

// A local post's canonical permalink. Deployment-independent path form: the
// commands take no public base URL, and this value only has to be locally unique
// and stable (it keys the identity row and the terminal deletion marker).
// ponytail: path-form permalink; if remote-echo matching needs the absolute URL,
// pass a base through the command signature then — see the Task 3 report.
const permalinkFor = (id: string): string => `/post/${id}`

type PostRow = {
  id: string; author_id: string; title: string | null; content: string; content_markdown: string | null
  url: string | null; published_at: string; edited_at: string | null; local_only: number
  in_reply_to: string | null; in_reply_to_post_id: string | null; thread_root_id: string | null
}

function loadPost(tx: WriteTx, id: string): PostRow | undefined {
  return tx.prepare(
    `SELECT id, author_id, title, content, content_markdown, url, published_at, edited_at, local_only, in_reply_to, in_reply_to_post_id, thread_root_id
     FROM posts WHERE id = ?`,
  ).get(id) as PostRow | undefined
}

// Race-safe materialization: INSERT OR IGNORE so two concurrent writers (or an
// edit re-running it) never double-insert. Ordinary reads synthesize WITHOUT
// calling this (read-without-write, spec §2.6).
function materializeLocalItem(
  tx: WriteTx,
  input: { id: string; permalink: string; timelineSortAt: string; parentLogicalItemId: string | null; arrivedAt?: string }, // arrivedAt: if not then
): void {
  const arrivedAt = input.arrivedAt ?? input.timelineSortAt
  const parentState = input.parentLogicalItemId ? 'resolved' : 'none'
  tx.prepare(
    `INSERT OR IGNORE INTO logical_items_v2 (id, origin, timeline_sort_at, parent_state, parent_logical_item_id, selected_delivery_id, selected_publisher_id, created_at)
     VALUES (?, 'local', ?, ?, ?, NULL, NULL, ?)`,
  ).run(input.id, input.timelineSortAt, parentState, input.parentLogicalItemId, arrivedAt)
  tx.prepare(`INSERT OR IGNORE INTO logical_local_origins_v2 (logical_item_id, post_id) VALUES (?, ?)`).run(input.id, input.id)
  const claimed = tx.prepare(`INSERT OR IGNORE INTO logical_identity_keys_v2 (kind, key, logical_item_id) VALUES ('permalink', ?, ?)`).run(input.permalink, input.id).changes > 0
  // A newly-materialized local permalink is a new resolvable alias: any remote
  // reply already sitting at parent_state 'missing' on this URL adopts via the
  // orphan worker (spec §4.2) — same producer wiring as reconcile's claims.
  if (claimed) scheduleOrphanWork(tx, { aliasKind: 'permalink', aliasKey: input.permalink, candidateHighWater: arrivedAt, createdAt: arrivedAt })
}

// Materialize a local post's bridge row on demand (spec §2.6), reusing the same
// race-safe INSERT OR IGNORE path as create/edit/delete. Reconciliation calls
// this before recording a conflict against a local post whose bridge row is not
// yet materialized, so the conflict's FK to logical_items_v2 holds. Idempotent:
// a no-op when the post is already materialized or gone (a deleted marker).
export function materializeLocalPost(tx: WriteTx, postId: string): void {
  const cur = loadPost(tx, postId)
  if (!cur) return
  const permalink = cur.url ?? permalinkFor(postId)
  materializeLocalItem(tx, { id: postId, permalink, timelineSortAt: cur.published_at, parentLogicalItemId: cur.in_reply_to_post_id })
}

function buildDto(
  post: { id: string; title: string | null; content: string; contentMarkdown: string | null; permalink: string | null; inReplyToRef: string | null; publishedAt: string; editedAt: string | null },
  author: Pick<User, 'id' | 'handle' | 'displayName'>,
  edge: { state: LogicalItemDto['parentResolutionState']; parentLogicalItemId: string | null; threadRootId: string | null },
): LogicalItemDto {
  return {
    kind: 'logical_item',
    id: post.id,
    origin: 'local',
    parentResolutionState: edge.state,
    parentLogicalItemId: edge.parentLogicalItemId,
    threadRootId: edge.threadRootId,
    selectedAuthor: { kind: 'local', id: author.id, handle: author.handle, displayName: author.displayName, avatar: null }, // callers read only the id
    title: post.title,
    content: post.content,
    contentMarkdown: post.contentMarkdown,
    permalink: post.permalink,
    originGuid: null, // local items derive their guid from permalink/id (localGuid)
    inReplyToRef: post.inReplyToRef,
    replyAddress: null,
    pageCard: null,
    linkCard: null,
    postKind: 'note',
    tags: [],
    titleIsText: false,
    act: null,
    sourceLink: null,
    replyContext: null,
    enclosures: [],
    event: null,
    publishedAt: post.publishedAt,
    updatedAt: post.editedAt,
    updatedAtProvenance: post.editedAt ? 'explicit' : null,
    directReplyCount: 0,
    conversationReplyCount: 0,
    classification: { personal: false, federated: false },
  }
}

// answersPage: the page of the webmention response this post answers.
// replyPage: the web page a post with no parent here answers.
// published: when it was written, if that was before now. Its place in timelines is there; For you goes by when it came.
// act: what the post does with another page. Through createAct only, which looks at that page first.
export function createLocalPost(input: { tx: WriteTx; author: User; title?: string; content: string; replyToId: string | null; now: string; published?: string; publicUrl?: string | null; answersPage?: string; replyPage?: ReplyPage; pictures?: PictureRef[]; act?: Act; event?: EventDto; once?: string }): LogicalItemDto {
  const { tx, author, replyToId, now } = input, published = input.published ?? now
  // Guest posts never federate (migration 24). Stamped HERE and not derived
  // from the author on read, because onLinkAccount (auth.ts) re-points the same
  // core row at a registered auth user — a derived rule would publish the whole
  // back-catalogue the moment a guest signs up.
  const isGuest = !!tx.prepare(
    `SELECT 1 FROM users u JOIN user au ON au.id = u.auth_user_id WHERE u.id = ? AND au.isAnonymous = 1`,
  ).get(author.id)
  const content = linkNames(tx, input.content, { publicUrl: input.publicUrl ?? null, now, peers: !isGuest })

  const id = randomUUID(), title = input.title || null
  // v1-parity storage (service.ts): the stored url is the ABSOLUTE permalink under a
  // public URL (or null without one); that same value is the item's rss.chat guid.
  // The identity/marker key needs a non-null local-unique string, so it falls back
  // to the relative path form (matching materializeLocalPost's `cur.url ?? …`).
  const url = input.publicUrl ? `${input.publicUrl}/post/${id}` : null
  const permalink = url ?? permalinkFor(id)

  // Local replies resolve their parent by construction (spec §4.2). Guard the
  // degenerate cycle; a brand-new item cannot deepen an existing chain past the
  // bound by a single edge unless the parent is itself already at the limit —
  // that is threading's concern (Task 7), not the local create.
  const parentLogicalItemId = replyToId && !wouldCycle(tx, replyToId, id) ? replyToId : null
  const threadRootId = parentLogicalItemId ? deriveRoot(tx, parentLogicalItemId) : null
  // Store the parent's absolute wire reference (v1 parity) so the outbound feed
  // emits <source:inReplyTo> and cross-instance conversations reassemble.
  const inReplyToRef = parentLogicalItemId ? parentReplyRef(tx, parentLogicalItemId) : null
  const page = parentLogicalItemId ? undefined : input.replyPage

  tx.prepare(
    `INSERT INTO posts (id, author_id, source, guid, title, content, url, published_at, created_at, in_reply_to, in_reply_to_post_id, thread_root_id, source_name, source_feed_url, content_markdown, edited_at, reply_context_author, reply_context_snippet, local_only)
     VALUES (?, ?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?)`,
  ).run(id, author.id, randomUUID(), title, content, url, published, now, parentLogicalItemId ? input.answersPage ?? inReplyToRef : page?.url ?? null, parentLogicalItemId, threadRootId, isGuest ? 1 : 0)
  keepNumber(tx, author.id, input.once, id, now)
  if (input.pictures?.length) setPictures(tx, author.id, { post: id }, input.pictures)
  if (input.event) tx.prepare(`INSERT INTO post_events (post_id, event) VALUES (?, ?)`).run(id, JSON.stringify(input.event))
  if (page?.cardId) tx.prepare('INSERT INTO post_page_cards (post_id, card_id) VALUES (?, ?)').run(id, page.cardId)

  materializeLocalItem(tx, { id, permalink, timelineSortAt: published, parentLogicalItemId, arrivedAt: now })
  // As said by the entry: no page is asked what this post does.
  if (input.act) saveAct(tx, id, { ...input.act, words: content !== '' }, true)
  settleTags(tx, id, { content, source: 'local' })
  if (!isGuest && !page) safely(tx, `queueing a card for ${id}`, undefined, () => queueCard(tx, id, now))
  safely(tx, `recording mentions of ${id}`, undefined, () => recordMentions(tx, { itemId: id, html: renderPostHtml({ content, source: 'local' }), authorId: author.id, mayAdd: true, publicUrl: input.publicUrl ?? null, now }))
  appendJournal(tx, { kind: 'upsert', logicalItemId: id, changeMask: 'presentation' }, now)
  // Only posts that other sites can read. Outside this module nothing is sent.
  if (url && !isGuest) queueExpand(tx, id, now)

  return buildDto(
    { id, title, content, contentMarkdown: null, permalink: url, inReplyToRef: inReplyToRef ?? page?.url ?? null, publishedAt: published, editedAt: null },
    author,
    { state: parentLogicalItemId ? 'resolved' : 'none', parentLogicalItemId, threadRootId },
  )
}

// answer: only of an RSVP, and always there.
export interface Act { does: Exclude<Does, 'reply'>; about: string; answer?: Rsvp }

// A like, repost, bookmark, RSVP or quote. Only a quote needs words. Of the others a member has one of each
// for an address: the second one gives the first one's id. Null: what it is about may not be seen (any more).
export function createAct(input: { tx: WriteTx; author: User; act: Act; content: string; pictures?: PictureRef[]; now: string; published?: string; publicUrl: string | null; once?: string }): { id: string; isNew: boolean; gotWords?: true; changed?: true } | null {
  const { tx, author, act: { does, about, answer } } = input
  const at = postAt(tx, about, '', input.publicUrl)
  if (at.gone) return null
  if (does === 'rsvp' && at.id && ownEvent(tx, at.id)?.cancelled) throw new DomainError('This event is cancelled.')
  if (does === 'quote') {
    if (!input.content.trim()) throw new DomainError(NEEDS_WORDS)
  } else {
    if (input.pictures?.length) throw new DomainError('a like, repost or bookmark has no pictures')
    const had = tx.prepare(
      `SELECT p.id FROM item_acts a JOIN posts p ON p.id = a.logical_item_id WHERE a.about_key = ? AND a.does = ? AND p.author_id = ? AND p.source = 'local'`,
    ).pluck().get(aboutKey(about), does, author.id) as string | undefined
    const was = had ? storedAct(tx, had)! : null, other = was !== null && answer !== undefined && was.answer !== answer
    if (had && was) {
      if (other) {
        // Another answer, in the same post. With words, those are told below.
        saveAct(tx, had, { ...was, answer }, true)
        if (!input.content) {
          noteChange(tx, had, input.now)
          return { id: had, isNew: false, changed: true }
        }
      }
    }
    if (had && input.content && (answer || isBare(storedAct(tx, had)!))) {
      // Pressed first, then said: the words belong to the one there is.
      saveAct(tx, had, { does, about, words: true, answer }, true)
      const { unchanged } = editLocalPost({ tx, postId: had, authorId: author.id, content: input.content, now: input.now, publicUrl: input.publicUrl })
      if (unchanged && other) noteChange(tx, had, input.now)
      keepNumber(tx, author.id, input.once, had, input.now)
      return { id: had, isNew: false, gotWords: true }
    }
    if (had) return { id: had, isNew: false }
  }
  return { id: createLocalPost({ ...input, replyToId: null }).id, isNew: true }
}
// A post that says something else now, without a change of its text: no version is kept of that.
function noteChange(tx: WriteTx, postId: string, now: string): void {
  tx.prepare(`UPDATE posts SET edited_at = ? WHERE id = ?`).run(now, postId)
  appendJournal(tx, { kind: 'upsert', logicalItemId: postId, changeMask: 'presentation' }, now)
  queueExpand(tx, postId, now)
}
const NEEDS_WORDS = 'words are needed'

// Thrown by editLocalPost when the post is gone, or is a bare like, repost or bookmark: a delete can
// land between the route's lookup and this write. A distinct class so service.ts can answer it.
export class PostRemovedError extends Error {}

// Its page stays, for whoever wants to go there. For good: who has read it stays at home.
export function cancelEvent(input: { tx: WriteTx; postId: string; now: string }): boolean {
  const { tx, postId, now } = input, event = ownEvent(tx, postId)
  if (!event || event.cancelled) return false
  saveEvent(tx, postId, { ...event, cancelled: true }, now)
  noteChange(tx, postId, now)
  return true
}
function saveEvent(tx: WriteTx, postId: string, event: EventDto, now: string): void {
  tx.prepare(`UPDATE post_events SET event = ?, changed_at = ? WHERE post_id = ?`).run(JSON.stringify(event), now, postId)
}

// title: only for a post that has one; an article stays an article. event: only for an event.
export function editLocalPost(input: { tx: WriteTx; postId: string; authorId: string; title?: string; content: string; now: string; publicUrl?: string | null; pictures?: PictureRef[]; event?: EventDto }): LogicalItemDto & { unchanged?: true } {
  const { tx, postId, authorId, now } = input
  const cur = loadPost(tx, postId)
  if (!cur) throw new PostRemovedError(`editLocalPost: unknown post ${postId}`)
  const act = storedAct(tx, postId)
  if (act && isBare(act)) throw new PostRemovedError(`editLocalPost: ${postId} has no words`)
  if (act && !input.content.trim()) throw new DomainError(NEEDS_WORDS)
  const publicUrl = input.publicUrl ?? null, title = cur.title === null ? null : input.title || cur.title
  // Sent back as the form showed it: nothing changes, also when a plain name in it has got
  // a meaning since.
  const untouched = input.content === cur.content || (input.content.includes('@') && input.content === editableText(tx, { postId, authorId, publicUrl, now }))
  const content = untouched ? cur.content : linkNames(tx, input.content, { publicUrl, now, peers: !cur.local_only, stored: cur.content })
  const dto = (editedAt: string | null): LogicalItemDto => buildDto(
    { id: postId, title, content, contentMarkdown: cur.content_markdown, permalink: cur.url ?? permalinkFor(postId), inReplyToRef: cur.in_reply_to, publishedAt: cur.published_at, editedAt },
    { id: authorId, handle: '', displayName: '' },
    { state: cur.in_reply_to_post_id ? 'resolved' : 'none', parentLogicalItemId: cur.in_reply_to_post_id, threadRootId: cur.thread_root_id },
  )
  // The history of a post keeps its texts only, so a change of pictures leaves no version.
  const newPictures = input.pictures !== undefined && setPictures(tx, authorId, { post: postId }, input.pictures)
  const had = ownEvent(tx, postId), event = had && input.event ? { ...input.event, ...(had.cancelled && { cancelled: true as const }) } : had
  const isMoved = JSON.stringify(event) !== JSON.stringify(had)
  if (isMoved) saveEvent(tx, postId, event!, now)
  // Words may only be missing beside a picture, or in an event.
  if (!content.trim() && !had && (title || !tx.prepare(`SELECT 1 FROM post_pictures WHERE post_id = ?`).get(postId))) throw new DomainError(NEEDS_WORDS)
  if (content === cur.content && title === cur.title && !newPictures && !isMoved) return { ...dto(cur.edited_at), unchanged: true }

  // Snapshot the superseded version, then overwrite (posts is the sole content
  // authority; post_revisions is the sole history authority — spec §2.6).
  if (content !== cur.content || title !== cur.title) tx.prepare(
    `INSERT INTO post_revisions (id, post_id, title, content, content_markdown, seen_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), postId, cur.title, cur.content, cur.content_markdown, now)
  tx.prepare(`UPDATE posts SET title = ?, content = ?, edited_at = ? WHERE id = ?`).run(title, content, now, postId)

  // Edit is also a materialization point: an untouched local post read-synthesized
  // until now gets its logical row here, idempotently.
  const permalink = cur.url ?? permalinkFor(postId)
  materializeLocalItem(tx, { id: postId, permalink, timelineSortAt: cur.published_at, parentLogicalItemId: cur.in_reply_to_post_id })
  settleTags(tx, postId, { content, source: 'local' })
  // A guest's post gets no card, and one that answers or quotes a page has the card of that page.
  if (!act && !cur.local_only && !(cur.in_reply_to && !cur.in_reply_to_post_id)) safely(tx, `queueing a card for ${postId}`, undefined, () => {
    const pointsTo = (text: string): string | null => firstLink(renderPostHtml({ content: text, source: 'local' }), [publicUrl && siteOf(publicUrl)])
    if (pointsTo(cur.content) !== pointsTo(content)) queueCard(tx, postId, now)
  })
  safely(tx, `recording mentions of ${postId}`, undefined, () => recordMentions(tx, { itemId: postId, html: renderPostHtml({ content, source: 'local' }), authorId, mayAdd: true, publicUrl, now }))
  appendJournal(tx, { kind: 'upsert', logicalItemId: postId, changeMask: 'presentation' }, now)
  if (cur.url && !cur.local_only) queueExpand(tx, postId, now)

  return dto(now)
}

// Who deleted a post, and why. An author needs no reason; a moderator picks from
// the audit vocabulary already used by hide/restore (domain/types.ts AuditCategory)
// and may add a note, which is PUBLIC: it goes out in the feeds.
export type RemovalActor =
  | { kind: 'author' }
  | { kind: 'account' }
  | { kind: 'administrator'; category: AuditCategory; note: string | null }

// What the outbound feeds say in place of a deleted post (projector.ts
// localRemovals). Never shown on this instance. Categories are snake_case in the
// schema ('illegal_content'); the underscore swap is the whole "label" mapping.
export function removalNotice(actor: RemovalActor): string {
  if (actor.kind === 'author') return 'This post was removed by its author.'
  if (actor.kind === 'account') return 'This post was removed along with the account that wrote it.'
  const head = `This post was removed by a moderator (${actor.category.replace(/_/g, ' ')}).`
  return actor.note ? `${head}\n\n${actor.note}` : head
}

// The receiving half: does an ingested item's content announce its deletion?
// RSS has no delete and feedsmith drops elements it has no schema for, so the
// notice text IS the signal. It must OPEN the content — quoting it is not enough.
// Keep in step with removalNotice above; migration 27 carries the SQL twin.
const REMOVAL_NOTICE = /^\s*(?:<p>)?This post was removed (?:by its author|by a moderator \([a-z ]+\)|along with the account that wrote it)\./
export function isRemovalNotice(content: string | null): boolean {
  return content !== null && REMOVAL_NOTICE.test(content)
}

// Terminal deletion (spec §2.6), the ONE way a local post goes away: content and
// revisions are destroyed and the logical item stays only so descendants can
// reference it. The marker stops a remote echo from resurrecting the post and
// carries what the feeds need to tell peers: the notice and the author's opaque
// id (no FK — it outlives the account; it only selects which per-user feed
// announces). notice is NULL for a guest post: it never federated, so announcing
// it would introduce peers to a post they never had.
function terminallyDelete(tx: WriteTx, postId: string, actor: RemovalActor, now: string): void {
  const cur = loadPost(tx, postId)
  if (!cur) return
  const permalink = cur.url ?? permalinkFor(postId)
  // Ensure the logical row exists before releasing the post (a never-touched post
  // has no logical row yet) so the marker's FK holds.
  materializeLocalItem(tx, { id: postId, permalink, timelineSortAt: cur.published_at, parentLogicalItemId: cur.in_reply_to_post_id })
  // Release the RESTRICT references to posts, then drop content + revisions. The
  // permalink identity key is retained (a necessary alias, spec §2.6).
  tx.prepare(`DELETE FROM logical_local_origins_v2 WHERE post_id = ?`).run(postId)
  tx.prepare(`DELETE FROM post_revisions WHERE post_id = ?`).run(postId)
  tx.prepare(`DELETE FROM posts WHERE id = ?`).run(postId)
  tx.prepare(`DELETE FROM mentions WHERE logical_item_id = ?`).run(postId)
  dropCard(tx, postId)
  forgetTags(tx, postId)
  forgetAbout(tx, postId)
  tx.prepare(
    `INSERT OR IGNORE INTO logical_deleted_local_v2 (logical_item_id, canonical_permalink, deleted_at, author_id, notice) VALUES (?, ?, ?, ?, ?)`,
  ).run(postId, permalink, now, cur.author_id, cur.local_only ? null : removalNotice(actor))
  if (cur.url && !cur.local_only) queueExpand(tx, postId, now)
}

export function deleteLocalPost(input: { tx: WriteTx; postId: string; actor: RemovalActor; now: string }): void {
  const { tx, postId, actor, now } = input
  // The deleted post's parent edge, captured before the delete. terminallyDelete
  // keeps the logical row (as a deleted_local marker), so this is a no-op for the
  // ordinary no-tombstone case; it only fires if the post ever edged directly to a
  // remote structural tombstone (spec §5.3 descendant-deletion sweep hook).
  const parent = (loadPost(tx, postId)?.in_reply_to_post_id) ?? null
  terminallyDelete(tx, postId, actor, now)
  sweepStructuralTombstones(tx, [parent])
  appendJournal(tx, { kind: 'remove', logicalItemId: postId, changeMask: 'presentation' }, now)
}

export function deleteLocalAccount(input: { tx: WriteTx; accountId: string; actorId: string; now: string }): void {
  const { tx, accountId, now } = input
  const posts = tx.prepare(`SELECT id FROM posts WHERE author_id = ?`).all(accountId) as { id: string }[]
  for (const p of posts) terminallyDelete(tx, p.id, { kind: 'account' }, now)

  // The account's v2 source subscriptions go with it via source_subscriptions_v2's
  // own ON DELETE CASCADE on owner_id — read the subscribed source ids first, so
  // they can be re-evaluated for retention after the user row is gone (the cascade
  // removes the subscription row but can't tell whether the source itself is still
  // wanted by anyone else). Empty when the account has no source subscriptions.
  const sourceIds = (tx.prepare(`SELECT source_id FROM source_subscriptions_v2 WHERE owner_id = ?`).all(accountId) as { source_id: string }[]).map((r) => r.source_id)

  // Clear the account's edges before removing the user row (posts/follows/push all
  // hold RESTRICT references). The logical markers carry no FK on the account, so
  // they survive its removal (spec §2.6).
  tx.prepare(`DELETE FROM follows WHERE follower_id = ? OR followed_id = ?`).run(accountId, accountId)
  tx.prepare(`DELETE FROM push_subscriptions WHERE user_id = ?`).run(accountId)
  tx.prepare(`DELETE FROM users WHERE id = ?`).run(accountId)
  for (const sourceId of sourceIds) reapSourceIfOrphaned(tx, sourceId, now)

  // ONE reset barrier for the whole account, not one journal effect per post.
  appendJournal(tx, { kind: 'reset', changeMask: 'barrier' }, now)
}
