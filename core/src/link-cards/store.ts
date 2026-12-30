// The cards of posts: what waits to be read, and what was read (spec 2026-12-30-link-cards
// §2, §3). Nothing here writes a journal entry.
import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ReadTx, WriteTx } from '../logical/database.ts'
import { instancePrefix } from '../logical/membership.ts'
import { normalizeUtc } from '../logical/projector.ts'
import type { LinkCardDto } from '../logical/types.ts'
import { siteOf } from '../webmentions/rules.ts'
import type { LinkKind } from './pick.ts'

// queuedAt is the claim: whatever queues the post again changes it, and then the result of
// this job is not written.
export interface CardJob { itemId: string; queuedAt: string; attempts: number; local: boolean; sourceId: string | null; authorId: string | null }
export interface Result { kind: LinkKind; asked: string; url: string; title: string | null; summary: string | null; picture: Buffer | null; readAt: string }

const DAY_MS = 86_400_000
const DUE_AFTER_MS = 30_000
const RECENT_MS = 2 * DAY_MS
const KEEP_PICTURE_MS = 90 * DAY_MS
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

// What was read before stays in the row, for the case that it is the same page again.
export function queueCard(tx: WriteTx, itemId: string, now: string): void {
  if (!siteOn(tx)) {
    // Nothing waits, but the card of the text before must not come back later.
    tx.prepare(`DELETE FROM link_cards WHERE logical_item_id = ? AND state <> 'removed'`).run(itemId)
    return
  }
  tx.prepare(
    `INSERT INTO link_cards (logical_item_id, state, queued_at, due_at) VALUES (@itemId, 'waiting', @now, @due)
     ON CONFLICT (logical_item_id) DO UPDATE SET state = 'waiting', attempts = 0, due_at = excluded.due_at,
       queued_at = CASE queued_at WHEN excluded.queued_at THEN @orElse ELSE excluded.queued_at END
     WHERE state <> 'removed'`,
  ).run({ itemId, now, due: plus(now, DUE_AFTER_MS), orElse: plus(now, 1) })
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
  if (dated || readBefore()) queueCard(tx, itemId, now)
}

export function dropCard(tx: WriteTx, itemId: string): void {
  tx.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(itemId)
}

// sourceId: the feed whose copy is shown, null for a post written here. The card belongs to
// the copy it was made for.
export function linkCardOf(tx: ReadTx, itemId: string, sourceId: string | null): LinkCardDto | null {
  const r = tx.prepare(
    `SELECT kind, url, title, summary, read_at AS readAt, has_picture AS picture FROM link_cards WHERE logical_item_id = ? AND state = 'shown' AND source_id IS ?`,
  ).get(itemId, sourceId) as { kind: LinkKind; url: string; title: string | null; summary: string | null; readAt: string; picture: number } | undefined
  if (!r || !siteOn(tx) || (sourceId !== null && isOff(tx, sourceId))) return null
  if (!r.summary && !r.picture && (r.kind === 'own' || !r.title)) return null // gone after 90 days, or the site's own
  return { kind: r.kind, url: r.url, site: siteOf(r.url), title: r.title, summary: r.summary, picture: r.picture ? r.readAt : null }
}

// One page under its usual addresses: another query, a slash at the end, index.html, AMP.
const pageOf = (url: string): string => new URL(url).pathname.replace(/\/index\.[a-z]+$/, '/').replace(/\/amp\/?$/, '/').replace(/\/$/, '')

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
              CASE li.origin WHEN 'remote' THEN d.source_id END AS sourceId, p.author_id AS authorId
       FROM link_cards c JOIN logical_items_v2 li ON li.id = c.logical_item_id
       LEFT JOIN posts p ON p.id = li.id AND p.source = 'local'
       LEFT JOIN deliveries_v2 d ON d.id = li.selected_delivery_id
       WHERE c.state = 'waiting' AND c.due_at <= ?
       ORDER BY local DESC, li.timeline_sort_at DESC, li.id LIMIT 1`,
    ).get(now) as (Omit<CardJob, 'local'> & { local: 0 | 1 }) | undefined
    return r && { ...r, local: r.local === 1 }
  }

  // What was read of this address within a day, for whichever post. Only a whole card: from
  // another it may be gone that its own post had said it, or that its feed had it often.
  recent(kind: LinkKind, asked: string, now: string): Omit<Result, 'kind'> | undefined {
    return this.raw.prepare(
      `SELECT asked, url, title, summary, picture, read_at AS readAt FROM link_cards WHERE kind = ? AND asked = ? AND read_at > ? AND summary IS NOT NULL AND has_picture = 1 ORDER BY read_at DESC LIMIT 1`,
    ).get(kind, asked, plus(now, -DAY_MS)) as Omit<Result, 'kind'> | undefined
  }

  // Whether these words, or this picture, are the site's and not the page's: another page of it,
  // from the same feed, had them too (for a picture two others: news sites share photos). Then
  // those pages' cards lose them as well. Per feed, or anyone could strip somebody else's card.
  isOfSite(sourceId: string, url: string, what: string | Buffer, now: string): boolean {
    const key = { sourceId, site: siteOf(url), said: createHash('sha256').update(what).digest('hex') }
    const known = this.raw.prepare(`SELECT pages FROM link_card_words WHERE source_id = @sourceId AND site = @site AND said = @said`).pluck().get(key) as string | undefined
    const save = (pages: string[]): void => void this.raw.prepare(
      `INSERT INTO link_card_words (source_id, site, said, pages, seen_at) VALUES (@sourceId, @site, @said, @pages, @now) ON CONFLICT DO UPDATE SET pages = excluded.pages, seen_at = excluded.seen_at`,
    ).run({ ...key, pages: pages.join('\n'), now })
    if (known === '') { // found out before
      save([])
      return true
    }
    const pages = known?.split('\n') ?? []
    if (!pages.some((page) => pageOf(page) === pageOf(url))) pages.push(url)
    if (pages.length < (typeof what === 'string' ? 2 : 3)) {
      save(pages)
      return false
    }
    save([])
    const rows = this.raw.prepare(`SELECT logical_item_id AS id, url FROM link_cards WHERE source_id = ? AND state = 'shown'`).all(sourceId) as { id: string; url: string }[]
    const strip = this.raw.prepare(typeof what === 'string'
      ? `UPDATE link_cards SET summary = NULL WHERE logical_item_id = ? AND summary = ?`
      : `UPDATE link_cards SET picture = NULL, has_picture = 0 WHERE logical_item_id = ? AND picture = ?`)
    const theirs = new Set(pages.map(pageOf))
    for (const row of rows) if (theirs.has(pageOf(row.url))) strip.run(row.id, what)
    return true
  }

  // null: no card. False: the post was edited, removed or queued again meanwhile.
  finish(job: CardJob, result: Result | null): boolean {
    const claim = { itemId: job.itemId, queuedAt: job.queuedAt }
    if (!result) return this.raw.prepare(`DELETE FROM link_cards WHERE ${STILL_WAITS}`).run(claim).changes > 0
    return this.raw.prepare(
      `UPDATE link_cards SET state = 'shown', source_id = @sourceId, kind = @kind, asked = @asked, url = @url, title = @title, summary = @summary,
         read_at = @readAt, has_picture = @picture IS NOT NULL, picture = @picture WHERE ${STILL_WAITS}`,
    ).run({ ...result, ...claim, sourceId: job.sourceId }).changes > 0
  }

  putOff(job: CardJob, until: string, attempt: boolean): void {
    this.raw.prepare(`UPDATE link_cards SET due_at = @until, attempts = attempts + @more WHERE ${STILL_WAITS}`)
      .run({ itemId: job.itemId, queuedAt: job.queuedAt, until, more: attempt ? 1 : 0 })
  }

  // For good: the row stays, so that nothing queues the post again.
  remove(itemId: string): boolean {
    return this.raw.prepare(
      `UPDATE link_cards SET state = 'removed', title = NULL, summary = NULL, url = NULL, asked = NULL, read_at = NULL, has_picture = 0, picture = NULL WHERE logical_item_id = ?`,
    ).run(itemId).changes > 0
  }

  picture(itemId: string): Buffer | null {
    return (this.raw.prepare(`SELECT picture FROM link_cards WHERE logical_item_id = ? AND state = 'shown'`).pluck().get(itemId) as Buffer | null | undefined) ?? null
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

  // The pictures only: title and summary stay with the post.
  sweep(now: string): number {
    this.raw.prepare(`DELETE FROM link_card_words WHERE seen_at < ?`).run(plus(now, -KEEP_PICTURE_MS))
    return this.raw.prepare(`UPDATE link_cards SET picture = NULL, has_picture = 0 WHERE has_picture = 1 AND read_at < ?`).run(plus(now, -KEEP_PICTURE_MS)).changes
  }
}
