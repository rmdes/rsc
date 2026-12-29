// The webmention tables. Nothing here touches items, feeds or feed governance.
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { personVisibleSql } from '../storage/person-visible.ts'
import { authorKey, countingHost, decide, siteOf, type Kind, type Mode, type Rule } from './rules.ts'

export interface ReadResponse { kind: Kind; page: string; site: string; authorName: string; authorUrl: string; content: string; publishedAt: string }
export interface StoredResponse extends ReadResponse { id: string; postId: string; source: string; state: 'waiting' | 'shown' | 'hidden'; decidedByAdmin: boolean; changedAt: string }
// claim: next_attempt_at when claimed. A re-queue changes it, and then the job stays.
export interface Job { id: number; kind: 'read' | 'expand' | 'send'; postId: string; url: string; attempts: number; claim: string }
export type Owner = string | null // a member's id, or null for the admin

const HOUR = 3_600_000
const RETRY_AFTER = [HOUR / 4, HOUR, 4 * HOUR, 12 * HOUR, 24 * HOUR]
const MAX_READS = 1000
const MAX_READS_PER_SITE = 50
const MAX_WAITING = 200
const MAX_WAITING_PER_SITE = 10
const KEEP_WAITING_MS = 30 * 24 * HOUR

export class WebmentionStore {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  private setting(key: string): string | undefined {
    return this.raw.prepare(`SELECT value FROM instance_settings WHERE key = ?`).pluck().get(key) as string | undefined
  }

  siteOn(): boolean {
    return this.setting('webmentions') !== 'off'
  }

  modeFor(userId: string): Mode {
    if (!this.siteOn()) return 'off'
    const own = this.raw.prepare(`SELECT mode FROM webmention_modes WHERE user_id = ?`).pluck().get(userId) as Mode | undefined
    return own ?? (this.setting('webmentions_default') as Mode | undefined) ?? 'accept'
  }

  // A post that federates, by a person others may see.
  acceptingPost(postId: string): { ownerId: string; mode: Mode } | undefined {
    const ownerId = this.raw.prepare(
      `SELECT p.author_id FROM posts p JOIN users u ON u.id = p.author_id
       WHERE p.id = ? AND p.source = 'local' AND p.local_only = 0 AND ${personVisibleSql('u')}`,
    ).pluck().get(postId) as string | undefined
    return ownerId === undefined ? undefined : { ownerId, mode: this.modeFor(ownerId) }
  }

  hasResponse(postId: string, address: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM webmentions WHERE post_id = ? AND (source = ? OR page = ?)`).get(postId, address, address) !== undefined
  }

  rulesFor(ownerId: string): Rule[] {
    const rows = this.raw.prepare(
      `SELECT owner_id IS NULL AS byAdmin, action, covers, site, author_url AS authorUrl
       FROM webmention_rules WHERE owner_id IS NULL OR owner_id = ? ORDER BY id`,
    ).all(ownerId) as (Omit<Rule, 'byAdmin'> & { byAdmin: number })[]
    return rows.map((r) => ({ ...r, byAdmin: r.byAdmin === 1 }))
  }

  // Arrival and redirects know a page only by its site.
  blocksSite(ownerId: string, site: string): boolean {
    return decide({ site, authorUrl: '' }, 'accept', this.rulesFor(ownerId)) === 'drop'
  }

  // The same pair again replaces its job. When too many wait, the oldest retry goes.
  queueRead(input: { postId: string; source: string; now: string }): 'queued' | 'full' {
    const { postId, source, now } = input
    return this.raw.transaction(() => {
      const had = this.raw.prepare(
        `SELECT attempts, next_attempt_at AS next FROM webmention_jobs WHERE kind = 'read' AND post_id = ? AND url = ?`,
      ).get(postId, source) as { attempts: number; next: string } | undefined
      if (!had) {
        // ponytail: counts the hosts here, over at most 1,000 rows; a site column if the limit grows.
        const waiting = this.raw.prepare(`SELECT id, url, attempts FROM webmention_jobs WHERE kind = 'read' AND state = 'pending' ORDER BY id`)
          .all() as { id: number; url: string; attempts: number }[]
        const host = countingHost(siteOf(source))
        const same = waiting.filter((j) => countingHost(siteOf(j.url)) === host)
        const crowd = same.length >= MAX_READS_PER_SITE ? same : waiting.length >= MAX_READS ? waiting : null
        if (crowd) {
          const retry = crowd.find((j) => j.attempts > 0)
          if (!retry) return 'full'
          this.raw.prepare(`DELETE FROM webmention_jobs WHERE id = ?`).run(retry.id)
        }
      }
      // The job may be running, so a re-queue always changes next_attempt_at, its claim,
      // even within the same millisecond. A retry waiting for later is simply due now.
      const at = had && had.next >= now && (had.attempts === 0 || had.next === now) ? new Date(Date.parse(had.next) + 1).toISOString() : now
      this.raw.prepare(
        `INSERT INTO webmention_jobs (kind, post_id, url, next_attempt_at) VALUES ('read', ?, ?, ?)
         ON CONFLICT (kind, post_id, url) DO UPDATE SET state = 'pending', attempts = 0,
           next_attempt_at = excluded.next_attempt_at, error = NULL`,
      ).run(postId, source, at)
      return 'queued'
    }).immediate()
  }

  // except: the jobs being worked on now.
  dueJobs(now: string, limit: number, except: ReadonlySet<number>): Job[] {
    return this.raw.prepare(
      `SELECT id, kind, post_id AS postId, url, attempts, next_attempt_at AS claim FROM webmention_jobs
       WHERE state = 'pending' AND next_attempt_at <= ? AND id NOT IN (SELECT value FROM json_each(?))
       ORDER BY next_attempt_at, id LIMIT ?`,
    ).all(now, JSON.stringify([...except]), limit) as Job[]
  }

  // A sent notice stays: it is the list of those told.
  finishJob(job: Job): void {
    const sql = job.kind === 'send' ? `UPDATE webmention_jobs SET state = 'done', error = NULL` : `DELETE FROM webmention_jobs`
    this.raw.prepare(`${sql} WHERE id = ? AND next_attempt_at = ?`).run(job.id, job.claim)
  }

  retryJob(job: Job, error: string, now: string): boolean {
    const wait = RETRY_AFTER[job.attempts]
    if (wait !== undefined) {
      this.raw.prepare(`UPDATE webmention_jobs SET attempts = attempts + 1, next_attempt_at = ?, error = ? WHERE id = ? AND next_attempt_at = ?`)
        .run(new Date(Date.parse(now) + wait).toISOString(), error, job.id, job.claim)
      return true
    }
    const given = job.kind === 'send'
      ? this.raw.prepare(`UPDATE webmention_jobs SET state = 'failed', error = ? WHERE id = ? AND next_attempt_at = ?`).run(error, job.id, job.claim)
      : this.raw.prepare(`DELETE FROM webmention_jobs WHERE id = ? AND next_attempt_at = ?`).run(job.id, job.claim)
    return given.changes === 0 // re-queued meanwhile: nothing was given up
  }

  postpone(job: Job, until: string): void {
    this.raw.prepare(`UPDATE webmention_jobs SET next_attempt_at = ? WHERE id = ? AND next_attempt_at = ?`).run(until, job.id, job.claim)
  }

  // What a page said. One page is one response to a post; the first address that led to
  // it stays. Mode and rules are read inside, so a block made during the fetch counts.
  apply(input: { postId: string; source: string; read: ReadResponse; now: string }): void {
    const { postId, source, read, now } = input
    this.raw.transaction(() => {
      const post = this.acceptingPost(postId)
      // Changed text is lost while the owner is not visible. Acceptable: the post and its
      // responses are not shown then, and the sender's next webmention reads the page again.
      if (!post) return
      const decision = decide({ site: read.site, authorUrl: authorKey(read.authorUrl) }, post.mode, this.rulesFor(post.ownerId))
      // The address of a response now leads to another page that links here.
      const hidden = source === read.page ? undefined : this.move(postId, source, read)
      const had = this.raw.prepare(
        `SELECT id, kind, author_name AS authorName, author_url AS authorUrl, content, state, decided_by_admin AS byAdmin
         FROM webmentions WHERE post_id = ? AND page = ?`,
      ).get(postId, read.page) as (Pick<StoredResponse, 'id' | 'kind' | 'authorName' | 'authorUrl' | 'content' | 'state'> & { byAdmin: number }) | undefined
      if (!had) {
        // A hidden response's new page goes on record whatever the mode and rules say.
        if (!hidden && (post.mode === 'off' || decision === 'drop')) return
        const state = hidden ? 'hidden' : decision
        if (state === 'waiting' && !this.roomToWait(post.ownerId, read.site)) return
        this.raw.prepare(
          `INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state, decided_by_admin)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(randomUUID(), postId, source, read.page, read.site, read.kind, read.authorName, read.authorUrl, read.content, read.publishedAt, now, state, hidden?.byAdmin ?? 0)
        return
      }
      // Not the date: a page without one gets the time it was read.
      const changed = had.kind !== read.kind || had.content !== read.content || had.authorName !== read.authorName || had.authorUrl !== read.authorUrl
      const state = had.state === 'hidden' || decision === 'drop' ? 'hidden' : changed ? decision : had.state
      if (!changed && state === had.state) return
      this.raw.prepare(
        `UPDATE webmentions SET kind = ?, author_name = ?, author_url = ?, content = ?, published_at = ?, changed_at = ?, state = ?, decided_by_admin = ?
         WHERE id = ?`,
      ).run(read.kind, read.authorName, read.authorUrl, read.content, read.publishedAt, now, state, had.state === 'hidden' ? had.byAdmin : 0, had.id)
    }).immediate()
  }

  // Within its site and author the response moves along, so that it does not show twice.
  // Otherwise it counts as removed: a stranger could else redirect a hidden response to
  // someone's reply and have that arrive hidden. A hidden one never leaves its address,
  // or undoing the redirect would bring it back; returned is how its new page starts.
  private move(postId: string, from: string, to: ReadResponse): { byAdmin: number } | undefined {
    const old = this.raw.prepare(`SELECT id, site, author_url AS authorUrl, state, decided_by_admin AS byAdmin FROM webmentions WHERE post_id = ? AND page = ?`)
      .get(postId, from) as { id: string; site: string; authorUrl: string; state: string; byAdmin: number } | undefined
    if (!old) return
    const bare = (site: string): string => site.replace(/^www\./, '')
    const same = bare(old.site) === bare(to.site) && authorKey(old.authorUrl) === authorKey(to.authorUrl)
    if (!same || old.state === 'hidden') {
      this.drop(postId, from)
      return same ? { byAdmin: old.byAdmin } : undefined
    }
    if (this.raw.prepare(`SELECT 1 FROM webmentions WHERE post_id = ? AND page = ?`).get(postId, to.page)) {
      this.raw.prepare(`DELETE FROM webmentions WHERE id = ?`).run(old.id)
    } else this.raw.prepare(`UPDATE webmentions SET page = ?, site = ? WHERE id = ?`).run(to.page, to.site, old.id)
  }

  // A hidden response stays without its text, so sending again cannot bring it back.
  private drop(postId: string, page: string): void {
    this.raw.prepare(`DELETE FROM webmentions WHERE post_id = ? AND page = ? AND state <> 'hidden'`).run(postId, page)
    // A new changed_at: an action on the text that was there is stale now.
    this.raw.prepare(`UPDATE webmentions SET content = '', changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE post_id = ? AND page = ? AND content <> ''`)
      .run(postId, page)
  }

  // false: this site has its share. A full list loses the oldest of whoever has the most.
  private roomToWait(ownerId: string, site: string): boolean {
    const waiting = this.raw.prepare(
      `SELECT w.id, w.site FROM webmentions w JOIN posts p ON p.id = w.post_id
       WHERE w.state = 'waiting' AND p.author_id = ? ORDER BY w.changed_at, w.rowid`,
    ).all(ownerId) as { id: string; site: string }[]
    const counts = new Map<string, number>()
    for (const w of waiting) counts.set(countingHost(w.site), (counts.get(countingHost(w.site)) ?? 0) + 1)
    if ((counts.get(countingHost(site)) ?? 0) >= MAX_WAITING_PER_SITE) return false
    // More than one may have to go: rows that went back to waiting are not counted in.
    while (waiting.length >= MAX_WAITING) {
      const most = Math.max(...counts.values())
      const [oldest] = waiting.splice(waiting.findIndex((w) => counts.get(countingHost(w.site)) === most), 1)
      counts.set(countingHost(oldest.site), most - 1)
      this.raw.prepare(`DELETE FROM webmentions WHERE id = ?`).run(oldest.id)
    }
    return true
  }

  // The page is gone or no longer links here. Only the page itself can take its response
  // away; if `source` only led to another one, that page is returned, to be read.
  removed(input: { postId: string; source: string }): string | null {
    const { postId, source } = input
    return this.raw.transaction(() => {
      this.drop(postId, source)
      // An emptied hidden row has nothing left to lose; returning it would let two rows
      // that lead to each other go round for ever.
      // ponytail: only the newest page, if one source led to several; return them all if
      // an old one left behind ever matters.
      const led = this.raw.prepare(
        `SELECT page FROM webmentions WHERE post_id = ? AND source = ? AND page <> source
           AND NOT (state = 'hidden' AND content = '') ORDER BY changed_at DESC`)
        .pluck().get(postId, source) as string | undefined
      return led ?? null
    }).immediate()
  }

  // Hourly: what waited too long, and the jobs of posts that are gone, once their last
  // notice is out.
  sweep(now: string): number {
    const { changes } = this.raw.prepare(`DELETE FROM webmentions WHERE state = 'waiting' AND changed_at < ?`)
      .run(new Date(Date.parse(now) - KEEP_WAITING_MS).toISOString())
    this.raw.prepare(
      `DELETE FROM webmention_jobs WHERE post_id NOT IN (SELECT id FROM posts)
         AND post_id NOT IN (SELECT post_id FROM webmention_jobs WHERE state = 'pending')`,
    ).run()
    return changes
  }
}
