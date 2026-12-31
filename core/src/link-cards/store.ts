// The cards of posts: what waits to be read, and what was read (spec 2026-12-30-link-cards
// §2, §3). Nothing here writes a journal entry.
import type Database from 'better-sqlite3'
import type { ReadTx, WriteTx } from '../logical/database.ts'
import { instancePrefix } from '../logical/membership.ts'
import { normalizeUtc } from '../logical/projector.ts'
import { dropAct, hasWords, saveAct, storedAct } from '../logical/acts.ts'
import { sameHost } from '../domain/same-page.ts'
import type { PageAct } from '../domain/page-card.ts'
import type { LinkCardDto, LogicalItemDto } from '../logical/types.ts'
import { readEvent, type EventDto } from '../domain/event.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { SPELLINGS } from '../webmentions/seen-by-feed.ts'
import type { LinkKind } from './pick.ts'

// queuedAt is the claim: whatever queues the post again changes it, and then the result of
// this job is not written.
export interface CardJob { itemId: string; queuedAt: string; attempts: number; local: boolean; sourceId: string | null }
export interface Result { kind: LinkKind; asked: string; url: string; title: string | null; summary: string | null; picture: string | null; whole: boolean; readAt: string; event?: EventDto | null }

const DAY_MS = 86_400_000
const DUE_AFTER_MS = 30_000 // for a post from a feed; what is written here is due at once
const RECENT_MS = 2 * DAY_MS
const plus = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString()

const siteOn = (tx: ReadTx): boolean => tx.prepare(`SELECT 1 FROM instance_settings WHERE key = 'link_cards' AND value = 'off'`).get() === undefined

// A member of an instance often shows through a feed of their own: the instance's switch covers
// it. From the few feeds that are off, never through all feeds of a host: every card asks.
function isOff(tx: ReadTx, sourceId: string): boolean {
  const off = tx.prepare(
    `SELECT o.source_id AS id, s.canonical_url AS url, EXISTS (SELECT 1 FROM federation_relationships_v2 f WHERE f.source_id = o.source_id AND f.status = 'approved') AS approved
     FROM link_cards_off o JOIN remote_sources_v2 s ON s.id = o.source_id`,
  ).all() as { id: string; url: string; approved: 0 | 1 }[]
  if (off.some((o) => o.id === sourceId)) return true
  const prefixes = off.flatMap((o) => (o.approved && instancePrefix(o.url)) || [])
  if (prefixes.length === 0) return false
  const url = tx.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(sourceId) as string | undefined
  return url !== undefined && prefixes.some((p) => url.startsWith(p))
}

// Without the card there was. One that was removed stays so.
export function forgetCard(tx: WriteTx, itemId: string): void {
  tx.prepare(`DELETE FROM link_cards WHERE logical_item_id = ? AND state <> 'removed'`).run(itemId)
}

// What was read before stays in the row, for the case that it is the same page again.
export function queueCard(tx: WriteTx, itemId: string, now: string, after = 0): void {
  if (!siteOn(tx)) {
    // Nothing waits, but the card of the text before must not come back later.
    forgetCard(tx, itemId)
    return
  }
  tx.prepare(
    `INSERT INTO link_cards (logical_item_id, state, queued_at, due_at) VALUES (@itemId, 'waiting', @now, @due)
     ON CONFLICT (logical_item_id) DO UPDATE SET state = 'waiting', attempts = 0, due_at = excluded.due_at,
       queued_at = CASE queued_at WHEN excluded.queued_at THEN @orElse ELSE excluded.queued_at END
     WHERE state <> 'removed'`,
  ).run({ itemId, now, due: plus(now, after), orElse: plus(now, 1) })
}

// The page says that it has changed: every card made of it is read again, and none is taken over from another post.
export function readAgain(tx: WriteTx, page: string, now: string): void {
  tx.prepare(
    `UPDATE link_cards SET state = 'waiting', attempts = 0, read_at = NULL, due_at = @now, queued_at = CASE queued_at WHEN @now THEN @orElse ELSE @now END
     WHERE asked = @page AND state = 'shown'`,
  ).run({ page, now, orElse: plus(now, 1) })
}

// A new feed brings its whole past: only what is dated within two days, and what has no
// date once the feed has been read before.
export function queueFeedCard(tx: WriteTx, itemId: string, versionId: string, now: string): void {
  const v = tx.prepare(
    `SELECT v.raw_evidence_json AS raw, li.timeline_sort_at AS sortAt, r.source_id AS sourceId, r.started_at AS startedAt, r.acquisition_committed_at AS readAt
     FROM observation_versions_v2 v JOIN acquisition_runs_v2 r ON r.id = v.run_id
     JOIN logical_items_v2 li ON li.id = ? AND li.origin = 'remote' WHERE v.id = ?`,
  ).get(itemId, versionId) as { raw: string; sortAt: string; sourceId: string; startedAt: string; readAt: string } | undefined
  if (!v || v.sortAt < plus(now, -RECENT_MS) || isOff(tx, v.sourceId)) return
  const date = normalizeUtc((JSON.parse(v.raw) as { published?: string | null }).published ?? null)
  const dated = date !== null && date < v.startedAt // an undated h-feed entry carries the time of the read
  // A refused or oversized answer brought nothing, so the one after it is still the first. Nor
  // does the run that verification writes for a single post count: it alone starts and ends at
  // the same moment, while a real one asks the network in between.
  const readBefore = (): boolean => tx.prepare(
    `SELECT 1 FROM acquisition_runs_v2 WHERE source_id = ? AND outcome IN ('parsed', 'completed_truncated', 'not_modified')
       AND started_at < acquisition_committed_at AND acquisition_committed_at < ? LIMIT 1`,
  ).get(v.sourceId, v.readAt) !== undefined
  if (dated || readBefore()) queueCard(tx, itemId, now, DUE_AFTER_MS)
}

export function dropCard(tx: WriteTx, itemId: string): void {
  tx.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(itemId)
}

// Before posts go for good: what was read of their pages for other posts, where their words would
// come back once nobody knows any more that they may not be shown. Of those an admin hid, or of
// `all`. Every spelling, as itemsAt.
export function forgetPagesOf(tx: WriteTx, itemIds: string[], all: boolean): void {
  const pages = tx.prepare(
    `SELECT ${SPELLINGS} FROM (SELECT k.key AS page FROM json_each(?) j JOIN logical_items_v2 li ON li.id = j.value AND (? OR li.hidden_at IS NOT NULL)
       JOIN logical_identity_keys_v2 k ON k.logical_item_id = li.id AND k.kind = 'permalink') w`,
  ).raw().all(JSON.stringify(itemIds), Number(all)).flat()
  if (pages.length === 0) return
  const at = JSON.stringify(pages)
  tx.prepare(`DELETE FROM link_cards WHERE state <> 'removed' AND (url IN (SELECT value FROM json_each(@at)) OR asked IN (SELECT value FROM json_each(@at)))`).run({ at })
  tx.prepare(`DELETE FROM post_page_cards WHERE card_id IN (SELECT id FROM page_cards WHERE url IN (SELECT value FROM json_each(@at)) OR asked IN (SELECT value FROM json_each(@at)))`).run({ at })
}

// sourceId: the feed whose copy is shown, null for a post written here. The card belongs to
// the copy it was made for. mayShow: asked for the address that was read and for the one that answered.
export function linkCardOf(tx: ReadTx, itemId: string, sourceId: string | null, mayShow = (_url: string): boolean => true): LinkCardDto | null {
  const r = tx.prepare(
    `SELECT kind, asked, url, title, summary, picture, has_picture AS form, (SELECT event FROM link_card_events e WHERE e.logical_item_id = link_cards.logical_item_id) AS event FROM link_cards WHERE logical_item_id = ? AND state = 'shown' AND source_id IS ?`,
  ).get(itemId, sourceId) as { kind: LinkKind; asked: string; url: string; title: string | null; summary: string | null; picture: string | Buffer | null; form: number; event: string | null } | undefined
  if (!r || !siteOn(tx) || (sourceId !== null && isOff(tx, sourceId))) return null
  const picture = typeof r.picture === 'string' ? r.picture : null // until version 37 it was the picture itself
  if ((!r.title && !r.summary && !picture && !r.event) || !mayShow(r.asked) || !mayShow(r.url)) return null
  return { kind: r.kind, url: r.url, site: siteOf(r.url), title: r.title, summary: r.summary, picture, whole: r.form === 2, event: readEvent(r.event) }
}

const STILL_WAITS = `logical_item_id = @itemId AND state = 'waiting' AND queued_at = @queuedAt`

export class LinkCardStore {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  siteOn(): boolean {
    return siteOn(this.raw)
  }

  // Posts written here first, then the newest.
  next(now: string): CardJob | undefined {
    const r = this.raw.prepare(
      `SELECT c.logical_item_id AS itemId, c.queued_at AS queuedAt, c.attempts, li.origin = 'local' AS local,
              CASE li.origin WHEN 'remote' THEN d.source_id END AS sourceId
       FROM link_cards c JOIN logical_items_v2 li ON li.id = c.logical_item_id
       LEFT JOIN deliveries_v2 d ON d.id = li.selected_delivery_id
       WHERE c.state = 'waiting' AND c.due_at <= ?
       ORDER BY local DESC, li.timeline_sort_at DESC, li.id LIMIT 1`,
    ).get(now) as (Omit<CardJob, 'local'> & { local: 0 | 1 }) | undefined
    return r && { ...r, local: r.local === 1 }
  }

  // What was read of this address within a day, for whichever post. act: what that page does
  // with another one; then the card is of that other one.
  recent(kind: LinkKind, asked: string, now: string): Omit<Result, 'kind'> & { act: PageAct | null } | undefined {
    const r = this.raw.prepare(
      `SELECT c.asked, c.url, c.title, c.summary, c.picture, c.has_picture AS form, c.read_at AS readAt, e.event, a.does, a.about, n.answer
       FROM link_cards c LEFT JOIN item_acts a ON a.logical_item_id = c.logical_item_id AND a.by_feed = 0
       LEFT JOIN item_answers n ON n.logical_item_id = a.logical_item_id AND a.does = 'rsvp' LEFT JOIN link_card_events e ON e.logical_item_id = c.logical_item_id
       WHERE c.kind = ? AND c.asked = ? AND c.read_at > ? ORDER BY c.read_at DESC LIMIT 1`,
    ).get(kind, asked, plus(now, -DAY_MS)) as Omit<Result, 'kind' | 'whole' | 'event'> & { form: number; event: string | null; does: PageAct['does'] | null; about: string; answer: PageAct['answer'] } | undefined
    if (!r) return undefined
    const { form, event, does, about, answer, ...card } = r
    // Asked for as the page that a post is about, it says nothing of what it does itself.
    return { ...card, event: readEvent(event), whole: form === 2, act: does && webUrl(about)?.href !== asked ? { does, url: about, answer } : null }
  }

  // Whether a page is on the site of the feed. Only then does it speak for the post: a
  // link blog's bare link to somebody's like is no like of the link blog.
  // By the feed and not by the post's key: of two feeds of a site only one has that (claimAddress).
  isOnItsSite(sourceId: string | null, page: string): boolean {
    const feed = this.raw.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(sourceId) as string | undefined
    return feed !== undefined && sameHost(feed, page)
  }

  // Whether only the post's page said what it does.
  isLearned(itemId: string): boolean {
    return storedAct(this.raw, itemId)?.byFeed === false
  }

  // What the page says now, null for nothing. Never against what the feed says.
  learnAct(item: LogicalItemDto, act: PageAct | null): void {
    if (act) saveAct(this.raw, item.id, { does: act.does, about: act.url, words: hasWords(item, act.url), answer: act.answer }, false)
    else if (this.isLearned(item.id)) dropAct(this.raw, item.id)
  }

  // null: no card. False: the post was edited, removed or queued again meanwhile.
  finish(job: CardJob, result: Result | null): boolean {
    const claim = { itemId: job.itemId, queuedAt: job.queuedAt }
    if (!result) return this.raw.prepare(`DELETE FROM link_cards WHERE ${STILL_WAITS}`).run(claim).changes > 0
    const done = this.raw.prepare(
      `UPDATE link_cards SET state = 'shown', source_id = @sourceId, kind = @kind, asked = @asked, url = @url, title = @title, summary = @summary,
         read_at = @readAt, has_picture = @form, picture = @picture WHERE ${STILL_WAITS}`,
    ).run({ ...result, ...claim, whole: undefined, event: undefined, form: result.picture === null ? 0 : result.whole ? 2 : 1, sourceId: job.sourceId }).changes > 0
    if (done) this.saveEvent(job.itemId, result.event ?? null)
    return done
  }

  private saveEvent(itemId: string, event: EventDto | null): void {
    this.raw.prepare(`DELETE FROM link_card_events WHERE logical_item_id = ?`).run(itemId)
    if (event) this.raw.prepare(`INSERT INTO link_card_events (logical_item_id, event) VALUES (?, ?)`).run(itemId, JSON.stringify(event))
  }

  putOff(job: CardJob, until: string, attempt: boolean): void {
    this.raw.prepare(`UPDATE link_cards SET due_at = @until, attempts = attempts + @more WHERE ${STILL_WAITS}`)
      .run({ itemId: job.itemId, queuedAt: job.queuedAt, until, more: attempt ? 1 : 0 })
  }

  // For good: the row stays, so that nothing queues the post again.
  remove(itemId: string): boolean {
    this.saveEvent(itemId, null)
    return this.raw.prepare(
      `UPDATE link_cards SET state = 'removed', title = NULL, summary = NULL, url = NULL, asked = NULL, read_at = NULL, has_picture = 0, picture = NULL WHERE logical_item_id = ?`,
    ).run(itemId).changes > 0
  }

  // Whether posts of this feed get cards: its own switch, and that of its instance.
  feedOn(sourceId: string): boolean {
    return !isOff(this.raw, sourceId)
  }

  // What the admin set on this very feed, for its page.
  ownSwitch(sourceId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM link_cards_off WHERE source_id = ?`).get(sourceId) === undefined
  }

  setFeed(sourceId: string, on: boolean): void {
    this.raw.prepare(on ? `DELETE FROM link_cards_off WHERE source_id = ?` : `INSERT INTO link_cards_off (source_id) VALUES (?) ON CONFLICT DO NOTHING`).run(sourceId)
  }

  shownTo(userId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM link_cards_hidden WHERE user_id = ?`).get(userId) === undefined
  }

  setShownTo(userId: string, on: boolean): void {
    this.raw.prepare(on ? `DELETE FROM link_cards_hidden WHERE user_id = ?` : `INSERT INTO link_cards_hidden (user_id) VALUES (?) ON CONFLICT DO NOTHING`).run(userId)
  }
}
