// The webmention tables. Nothing here writes items, feeds or feed governance. They are read
// only so that a post is not shown twice or again (seenByFeed), and for our own posts' address.
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { personVisibleSql } from '../storage/person-visible.ts'
import { authorKey, countingHost, decide, siteOf, webUrl, type Kind, type Mode, type Rule } from './rules.ts'
import { bridged } from './bridged.ts'
import { CAME_BEFORE, HIDDEN_BY_ADMIN, ITS_PICTURE, ONLY_ANSWER, SEEN_BY_FEED, SPELLINGS, STANDS_ELSEWHERE, WAITS_ELSEWHERE, WAITS_THERE } from './seen-by-feed.ts'
import type { Cursor } from '../domain/source-repository.ts'
import { clampLimit, splitPage } from '../domain/source-repository.ts'
import type { Page } from '../domain/types.ts'
import type { Rsvp } from '../domain/event.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { readAgain } from '../link-cards/store.ts'
import { aboutKey, storedAct } from '../logical/acts.ts'
import { keptQuery, type WriteTx } from '../logical/database.ts'
import { projectItem } from '../logical/projector.ts'

export interface ReadResponse { kind: Kind; page: string; site: string; authorName: string; authorUrl: string; picture?: string | null; content: string; publishedAt: string; answer?: Rsvp; wordless?: boolean } // answer: of an RSVP; wordless: the page says nothing else
export interface StoredResponse extends ReadResponse { network: PublicResponse['network']; id: string; postId: string; state: 'waiting' | 'shown' | 'hidden'; decidedByAdmin: boolean; changedAt: string }
// claim: next_attempt_at when claimed. A re-queue changes it, and then the job stays.
// told: 1 once a notice left for this target.
export interface Job { id: number; kind: 'read' | 'expand' | 'send'; postId: string; url: string; attempts: number; claim: string; told: number }
export type Owner = string | null // a member's id, or null for the admin
export type Action = 'approve' | 'hide' | 'show' | 'block-person' | 'block-site'
export type Acted = 'ok' | 'unknown' | 'changed' | 'admin' | 'no-author' | 'blocked-by-you' | 'blocked-by-admin' | 'blocked-by-member' | 'full'
export type ListedResponse = StoredResponse & { postText: string; ownerHandle: string }
export interface PublicResponse { id: string; postId: string; page: string; site: string; authorName: string; authorUrl: string | null; content: string; publishedAt: string; picture: string | null; network: 'mastodon' | 'bluesky' | null; answer?: Rsvp; answers: string[] } // network: where it is from, if a bridge sent it. answers: ids of members' answers
export interface AnsweredResponse { authorName: string; site: string; page: string }
type StoredRule = Rule & { id: number; createdAt: string }
interface Sender { site: string; authorUrl: string }
type NewRule = Omit<Rule, 'byAdmin'>

// What an RSVP says without a word of its own, besides the address of the event.
const ONLY_SAYS = /^(?:rsvp(?:s|’d|'d)?:? ?)?(?:(?:(?:not |might )?go(?:ing)?|interested|attending|yes|no|maybe)(?: (?:to|in|for|at))?)?[.!]?$/i
const HOUR = 3_600_000
const RETRY_AFTER = [HOUR / 4, HOUR, 4 * HOUR, 12 * HOUR, 24 * HOUR]
const MAX_READS = 1000
const MAX_WAITING = 200
const MAX_WAITING_PER_SITE = 10
const MAX_REPLIES = 200
const KEEP_WAITING_MS = 30 * 24 * HOUR
const EXPAND_AFTER = 30_000
const MAX_RULES = 1000

// The items whose permalink this page is, under the usual spellings.
export function itemsAt(raw: Database.Database, page: string): string[] {
  const rows = keptQuery(raw,
    `SELECT DISTINCT k.logical_item_id AS id FROM (SELECT ? AS page) w JOIN logical_identity_keys_v2 k ON k.kind = 'permalink' AND k.key IN (${SPELLINGS})`,
  ).all(page) as { id: string }[]
  return rows.map((r) => r.id)
}

// Due at that time, from the first attempt on. The job may be running, so its next_attempt_at,
// its claim, always changes, even within the same millisecond.
function queue(tx: WriteTx, kind: 'expand' | 'send', postId: string, url: string, at: number): void {
  const [due, orElse] = [at, at + 1].map((ms) => new Date(ms).toISOString())
  tx.prepare(
    `INSERT INTO webmention_jobs (kind, post_id, url, next_attempt_at) VALUES (@kind, @postId, @url, @due)
     ON CONFLICT (kind, post_id, url) DO UPDATE SET state = 'pending', attempts = 0, error = NULL,
       next_attempt_at = CASE next_attempt_at WHEN @due THEN @orElse ELSE @due END`,
  ).run({ kind, postId, url, due, orElse })
}

// In the write that creates, changes or deletes the post. Again moves it back, so quick
// edits go out once.
export function queueExpand(tx: WriteTx, postId: string, now: string): void {
  queue(tx, 'expand', postId, '', Date.parse(now) + EXPAND_AFTER)
}

// What a rule is about, for the audit.
const subject = (r: NewRule): string =>
  r.covers === 'site' ? `the site ${r.site}`
    : r.authorUrl ? `the author ${r.authorUrl}${r.site ? ` on ${r.site}` : ''}`
      : `pages without an author on ${r.site}`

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

  defaultMode(): Mode {
    return (this.setting('webmentions_default') as Mode | undefined) ?? 'accept'
  }

  // What the member chose, whether or not the site is on.
  choiceFor(userId: string): Mode {
    const own = this.raw.prepare(`SELECT mode FROM webmention_modes WHERE user_id = ?`).pluck().get(userId) as Mode | undefined
    return own ?? this.defaultMode()
  }

  modeFor(userId: string): Mode {
    return this.siteOn() ? this.choiceFor(userId) : 'off'
  }

  // Accept also decides again on what waits: an allowed sender's was held until now.
  setMode(userId: string, mode: Mode, now = new Date().toISOString()): void {
    this.raw.transaction(() => {
      this.raw.prepare(`INSERT INTO webmention_modes (user_id, mode) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET mode = excluded.mode`)
        .run(userId, mode)
      if (mode !== 'accept') return
      const rules = this.rulesFor(userId)
      const waiting = this.raw.prepare(
        `SELECT w.id, w.site, w.author_url AS authorUrl FROM webmentions w JOIN posts p ON p.id = w.post_id
         WHERE w.state = 'waiting' AND p.author_id = ? AND NOT ${STANDS_ELSEWHERE} AND NOT ${WAITS_THERE}`,
      ).all(userId) as (Sender & { id: string })[]
      for (const w of waiting) {
        // modeFor, not `mode`: while the site is off nothing new is shown.
        if (decide({ site: w.site, authorUrl: authorKey(w.authorUrl) }, this.modeFor(userId), rules) === 'shown') this.show(w.id, now)
      }
    }).immediate()
  }

  private show(id: string, now: string): void {
    this.raw.prepare(`UPDATE webmentions SET state = 'shown', changed_at = ? WHERE id = ?`).run(now, id)
  }

  // A post that federates, by a person others may see.
  acceptingPost(postId: string): { ownerId: string; mode: Mode; url: string | null } | undefined {
    const post = this.raw.prepare(
      `SELECT p.author_id AS ownerId, p.url FROM posts p JOIN users u ON u.id = p.author_id
       WHERE p.id = ? AND p.source = 'local' AND p.local_only = 0 AND ${personVisibleSql('u')}`,
    ).get(postId) as { ownerId: string; url: string | null } | undefined
    return post && { ...post, mode: this.modeFor(post.ownerId) }
  }

  hasResponse(postId: string, address: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM webmentions WHERE post_id = ? AND (source = ? OR page = ?)`).get(postId, address, address) !== undefined
  }

  rulesFor(ownerId: string): Rule[] {
    const rows = this.raw.prepare(
      `SELECT owner_id IS NULL AS byAdmin, action, covers, site, author_url AS authorUrl
       FROM webmention_rules WHERE owner_id IS NULL OR owner_id = ? ORDER BY id`,
    ).all(ownerId) as (Omit<Rule, 'byAdmin'> & { byAdmin: number })[]
    return [...rows.map((r) => ({ ...r, byAdmin: r.byAdmin === 1 })), ...this.ownSites(ownerId)]
  }

  // A member's own site is allowed while its front page carries the verified mark. Only the
  // front page: a verified github.com/ann says nothing about the others on github.com.
  private ownSites(ownerId: string): Rule[] {
    const links = this.raw.prepare(`SELECT url FROM profile_links WHERE user_id = ? AND verified_at IS NOT NULL`).pluck().all(ownerId) as string[]
    return links.map((l) => new URL(l)).filter((u) => u.pathname === '/' && !u.search)
      .map((u) => ({ byAdmin: false, action: 'allow', covers: 'site', site: siteOf(u.href), authorUrl: '' }))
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
        const waiting = this.raw.prepare(`SELECT id, attempts FROM webmention_jobs WHERE kind = 'read' AND state = 'pending' ORDER BY id`)
          .all() as { id: number; attempts: number }[]
        if (waiting.length >= MAX_READS) {
          const retry = waiting.find((j) => j.attempts > 0)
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

  // except: the jobs being worked on now. One query for each kind, so that each walks the
  // index from its first due job, however many others wait or are put off.
  dueJobs(now: string, limit: number, except: ReadonlySet<number>, kinds: Job['kind'][] = ['read', 'expand', 'send']): Job[] {
    const due = this.raw.prepare(
      `SELECT id, kind, post_id AS postId, url, attempts, next_attempt_at AS claim, told FROM webmention_jobs
       WHERE state = 'pending' AND kind = ? AND next_attempt_at <= ? AND id NOT IN (SELECT value FROM json_each(?))
       ORDER BY next_attempt_at, id LIMIT ?`,
    )
    const jobs: Job[] = []
    for (const kind of kinds) jobs.push(...due.all(kind, now, JSON.stringify([...except]), limit - jobs.length) as Job[])
    return jobs
  }

  // The first due notice of every author: who is first among them, the worker decides, so that one
  // member's many hold up nobody's.
  // ponytail: reads all that are due for each notice that leaves. A column for the author, with an
  // index, if tens of thousands ever wait.
  firstSends(now: string, except: ReadonlySet<number>): (Job & { author: string })[] {
    return this.raw.prepare(
      `SELECT j.id, j.kind, j.post_id AS postId, j.url, j.attempts, j.next_attempt_at AS claim, j.told, coalesce(p.author_id, d.author_id, '') AS author,
         MIN(j.next_attempt_at || printf(' %020d', j.id)) AS nth
       FROM webmention_jobs j LEFT JOIN posts p ON p.id = j.post_id LEFT JOIN logical_deleted_local_v2 d ON d.logical_item_id = j.post_id
       WHERE j.state = 'pending' AND j.kind = 'send' AND j.next_attempt_at <= ? AND j.id NOT IN (SELECT value FROM json_each(?))
       GROUP BY author ORDER BY nth`,
    ).all(now, JSON.stringify([...except])) as (Job & { author: string })[]
  }

  // A send job stays: those with told = 1 are the list of those told.
  finishJob(job: Job): void {
    const sql = job.kind === 'send' ? `UPDATE webmention_jobs SET state = 'done', error = NULL` : `DELETE FROM webmention_jobs`
    this.raw.prepare(`${sql} WHERE id = ? AND next_attempt_at = ?`).run(job.id, job.claim)
  }

  retryJob(job: Job, error: string, now: string): void {
    const wait = RETRY_AFTER[job.attempts]
    if (wait === undefined) return this.failJob(job, error)
    this.raw.prepare(`UPDATE webmention_jobs SET attempts = attempts + 1, next_attempt_at = ?, error = ? WHERE id = ? AND next_attempt_at = ?`)
      .run(new Date(Date.parse(now) + wait).toISOString(), error, job.id, job.claim)
  }

  // A read or expand job is deleted.
  failJob(job: Job, error: string): void {
    if (job.kind !== 'send') return this.finishJob(job)
    this.raw.prepare(`UPDATE webmention_jobs SET state = 'failed', error = ? WHERE id = ? AND next_attempt_at = ?`).run(error, job.id, job.claim)
  }

  postpone(job: Job, until: string): void {
    this.raw.prepare(`UPDATE webmention_jobs SET next_attempt_at = ? WHERE id = ? AND next_attempt_at = ?`).run(until, job.id, job.claim)
  }

  // --- sending ---

  // The post as others see it now; content null once deleted. Undefined: nothing of it goes out.
  // about: the page it likes, reposts, bookmarks, quotes or answers. answer: of an RSVP.
  outgoing(postId: string): { source: string; authorId: string | null; replyAddress: string | null; about: string | null; answer: Rsvp | null; content: string | null } | undefined {
    const deleted = this.raw.prepare(
      `SELECT canonical_permalink AS source, author_id AS authorId FROM logical_deleted_local_v2 WHERE logical_item_id = ?`,
    ).get(postId) as { source: string; authorId: string | null } | undefined
    if (deleted) return webUrl(deleted.source) ? { ...deleted, replyAddress: null, about: null, answer: null, content: null } : undefined
    const post = this.acceptingPost(postId)
    // The projected item, so that the address told is the one the page shows.
    const item = post && projectItem(this.raw, postId, { localAccountId: null })
    return item?.permalink ? { source: item.permalink, authorId: post!.ownerId, replyAddress: item.replyAddress, about: item.act?.url ?? null, answer: item.act?.answer ?? null, content: item.content } : undefined
  }

  // Whether the author or the admin blocks this address: its site, the person whose page it
  // is, or the one who sent a response from there.
  // ponytail: looks through all responses for the page; an index on it if they grow to many thousands.
  blocksTarget(ownerId: string | null, target: string): boolean {
    const rules = this.rulesFor(ownerId ?? '')
    if (!rules.some((r) => r.action === 'block')) return false
    const authors = this.raw.prepare(`SELECT author_url FROM webmentions WHERE page = ?`).pluck().all(webUrl(target)?.href) as string[]
    return [target, ...authors].some((a) => decide({ site: siteOf(target), authorUrl: authorKey(a) }, 'accept', rules) === 'drop')
  }

  // The post on its author's own website, which tells the others itself. waiting: nobody knows yet.
  onOwnSite(postId: string): { state: 'waiting' | 'sent'; page: string | null } | null {
    const copy = this.raw.prepare(`SELECT state, url FROM post_copies WHERE post_id = ? AND network = 'site'`).get(postId) as { state: string; url: string | null } | undefined
    return copy?.state === 'sent' ? { state: 'sent', page: copy.url } : copy?.state === 'waiting' || copy?.state === 'sending' ? { state: 'waiting', page: null } : null
  }

  // Before the notice leaves: a crash in between costs one needless notice, not a missed
  // one. False: an edit has dropped this target meanwhile.
  markTold(job: Job): boolean {
    return this.raw.prepare(`UPDATE webmention_jobs SET told = 1 WHERE id = ? AND kind = 'send' AND post_id = ? AND url = ?`)
      .run(job.id, job.postId, job.url).changes > 0
  }

  // One notice for each target and each of those told before: they have the text. Others
  // were never told; they go.
  expand(postId: string, targets: string[], now: string): void {
    this.raw.transaction(() => {
      const told = this.raw.prepare(`SELECT url FROM webmention_jobs WHERE kind = 'send' AND post_id = ? AND told = 1 ORDER BY id`).pluck().all(postId) as string[]
      const urls = [...new Set([...told, ...targets])]
      this.raw.prepare(`DELETE FROM webmention_jobs WHERE kind = 'send' AND post_id = ? AND told = 0 AND url NOT IN (SELECT value FROM json_each(?))`)
        .run(postId, JSON.stringify(urls))
      for (const url of urls) queue(this.raw, 'send', postId, url, Date.parse(now))
    }).immediate()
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
      // Only an event has people who go. Elsewhere it is a reply as it stands there.
      const answer = (read.answer && this.isEvent(postId) && read.answer) || null
      const content = answer && (read.wordless || ONLY_SAYS.test(plaintext(read.content).replaceAll(post.url ?? '\0', '').trim())) ? '' : read.content
      const decision = decide({ site: read.site, authorUrl: authorKey(read.authorUrl) }, post.mode, this.rulesFor(post.ownerId))
      // The address of a response now leads to another page: nothing moves with it.
      if (source !== read.page) this.drop(postId, source)
      const had = this.raw.prepare(
        `SELECT id, kind, author_name AS authorName, author_url AS authorUrl, content, published_at AS publishedAt, state, decided_by_admin AS byAdmin,
           (SELECT answer FROM webmention_answers WHERE webmention_id = webmentions.id) AS answer
         FROM webmentions WHERE post_id = ? AND page = ?`,
      ).get(postId, read.page) as (Pick<StoredResponse, 'id' | 'kind' | 'authorName' | 'authorUrl' | 'content' | 'publishedAt' | 'state'> & { byAdmin: number; answer: Rsvp | null }) | undefined
      if (!had) {
        if (post.mode === 'off' || decision === 'drop') return
        // What a feed already brought takes no place, so it needs none.
        const seen = this.raw.prepare(`SELECT ${SEEN_BY_FEED} OR ${CAME_BEFORE} FROM (SELECT ? AS post_id, ? AS page, ? AS kind, ? AS content) w`).pluck().get(postId, read.page, read.kind, content)
        if (decision === 'waiting' && !seen && !this.roomToWait(post.ownerId, read.site)) return
        const id = randomUUID(), there = bridged(read.page)
        this.raw.prepare(
          `INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, postId, source, read.page, read.site, read.kind, read.authorName, read.authorUrl, content, read.publishedAt, now, decision)
        this.savePicture(id, read.picture)
        if (there) this.raw.prepare(`INSERT INTO webmention_bridged (webmention_id, network, there_id) VALUES (?, ?, ?)`).run(id, there.network, there.id)
        this.saveAnswer(id, answer, read.publishedAt)
        return
      }
      // Another picture is no other word: nobody has to approve it again.
      this.savePicture(had.id, read.picture)
      // Not the date: a page without one gets the time it was read.
      const changed = had.kind !== read.kind || had.answer !== answer || had.content !== content || had.authorName !== read.authorName || had.authorUrl !== read.authorUrl
      const state = had.state === 'hidden' || decision === 'drop' ? 'hidden' : changed ? decision : had.state
      if (!changed && state === had.state && had.publishedAt !== '') return // '': emptied, and back
      this.raw.prepare(
        `UPDATE webmentions SET kind = ?, author_name = ?, author_url = ?, content = ?, published_at = ?, changed_at = ?, state = ?, decided_by_admin = ?
         WHERE id = ?`,
      ).run(read.kind, read.authorName, read.authorUrl, content, read.publishedAt, now, state, had.state === 'hidden' ? had.byAdmin : 0, had.id)
      if (had.answer !== answer) this.saveAnswer(had.id, answer, now)
    }).immediate()
  }

  private isEvent(postId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM post_events WHERE post_id = ?`).get(postId) !== undefined
  }

  private savePicture(id: string, picture: string | null | undefined): void {
    this.raw.prepare(`DELETE FROM webmention_pictures WHERE webmention_id = ?`).run(id)
    if (picture) this.raw.prepare(`INSERT INTO webmention_pictures (webmention_id, picture) VALUES (?, ?)`).run(id, picture)
  }

  private saveAnswer(id: string, answer: Rsvp | null, at: string): void {
    this.raw.prepare(`DELETE FROM webmention_answers WHERE webmention_id = ?`).run(id)
    if (answer) this.raw.prepare(`INSERT INTO webmention_answers (webmention_id, answer, said_at) VALUES (?, ?, ?)`).run(id, answer, at)
  }

  // The event that this post answers tells of another date, or that it is cancelled. That is no word about the
  // post: what is shown of the event is read again.
  tellsOfItself(postId: string, page: string, now: string): boolean {
    const act = storedAct(this.raw, postId)
    if (act?.does !== 'rsvp' || aboutKey(act.about) !== aboutKey(page)) return false
    this.raw.transaction(() => readAgain(this.raw, webUrl(act.about)!.href, now)).immediate()
    return true
  }

  // Whom a new date or place of this event concerns: the pages that answered it. Its own page links to them.
  // Empty for what is no event, or has not changed.
  answersTo(postId: string): string[] {
    return this.raw.prepare(
      `SELECT w.page FROM post_events e JOIN webmentions w ON w.post_id = e.post_id JOIN webmention_answers n ON n.webmention_id = w.id
       WHERE e.post_id = ? AND e.changed_at IS NOT NULL AND w.state = 'shown' AND w.published_at <> '' AND NOT ${HIDDEN_BY_ADMIN} ORDER BY n.said_at`,
    ).pluck().all(postId) as string[]
  }

  // A hidden response stays without its text, so sending again cannot bring it back. It is
  // then "emptied", marked by an empty date: the lists and actions leave it out.
  private drop(postId: string, page: string): void {
    this.raw.prepare(`DELETE FROM webmentions WHERE post_id = ? AND page = ? AND state <> 'hidden'`).run(postId, page)
    // A new changed_at: an action on the text that was there is stale now.
    this.raw.prepare(`UPDATE webmentions SET content = '', published_at = '', changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE post_id = ? AND page = ? AND published_at <> ''`)
      .run(postId, page)
  }

  // false: this site has its share. A full list loses the oldest of whoever has the most.
  private roomToWait(ownerId: string, site: string): boolean {
    const waiting = this.raw.prepare(
      `SELECT w.id, w.site FROM webmentions w JOIN posts p ON p.id = w.post_id
       WHERE w.state = 'waiting' AND p.author_id = ? AND NOT ${WAITS_ELSEWHERE} ORDER BY w.changed_at, w.rowid`,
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
           AND published_at <> '' ORDER BY changed_at DESC`)
        .pluck().get(postId, source) as string | undefined
      return led ?? null
    }).immediate()
  }

  // --- shown on the post page ---

  // Replies, for the conversation. Who else it was is in the rows below the post (logical/numbers.ts).
  forThread(postIds: string[]): { replies: PublicResponse[] } {
    const ids = JSON.stringify((keptQuery(this.raw,
      `SELECT w.id FROM webmentions w
       WHERE w.post_id IN (SELECT value FROM json_each(?)) AND w.kind = 'reply' AND w.state = 'shown' AND w.published_at <> '' AND NOT ${ONLY_ANSWER} AND NOT ${STANDS_ELSEWHERE}
       ORDER BY w.published_at, w.rowid LIMIT ${MAX_REPLIES}`,
    ).all(JSON.stringify(postIds)) as { id: string }[]).map((w) => w.id))
    const replies = keptQuery(this.raw, 
      `SELECT id, post_id AS postId, page, site, author_name AS authorName, nullif(author_url, '') AS authorUrl, content, published_at AS publishedAt, ${ITS_PICTURE},
         (SELECT answer FROM webmention_answers WHERE webmention_id = w.id) AS answer
       FROM webmentions w WHERE id IN (SELECT value FROM json_each(?)) ORDER BY published_at, rowid`,
    ).all(ids) as (Omit<PublicResponse, 'answers' | 'answer'> & { answer: Rsvp | null })[]
    const answers = keptQuery(this.raw, 
      `SELECT w.id, p.id AS answer FROM webmentions w JOIN posts p ON p.in_reply_to_post_id = w.post_id AND p.in_reply_to = w.page
       WHERE w.id IN (SELECT value FROM json_each(?)) AND p.source = 'local' ORDER BY p.published_at, p.id`,
    ).all(ids) as { id: string; answer: string }[]
    return { replies: replies.map(({ answer, ...r }) => ({ ...r, ...(answer && { answer }), answers: answers.filter((a) => a.id === r.id).map((a) => a.answer) })) }
  }

  // Which of these posts have any that forThread shows.
  withReplies(postIds: string[]): string[] {
    return (keptQuery(this.raw,
      `SELECT DISTINCT w.post_id AS id FROM webmentions w WHERE w.post_id IN (SELECT value FROM json_each(?)) AND w.kind = 'reply' AND w.state = 'shown' AND w.published_at <> '' AND NOT ${ONLY_ANSWER} AND NOT ${STANDS_ELSEWHERE}`,
    ).all(JSON.stringify(postIds)) as { id: string }[]).map((w) => w.id)
  }

  // The response a member's post answers, only while it is shown.
  answeredBy(postId: string): AnsweredResponse | null {
    const found = this.raw.prepare(
      `SELECT w.author_name AS authorName, w.site, w.page FROM posts p JOIN webmentions w ON w.post_id = p.in_reply_to_post_id AND w.page = p.in_reply_to
       WHERE p.id = ? AND p.source = 'local' AND w.state = 'shown' AND w.published_at <> '' AND NOT ${HIDDEN_BY_ADMIN}`,
    ).get(postId) as AnsweredResponse | undefined
    return found ?? null
  }

  // The response's page, only while it is shown and about that post.
  shownPage(id: string, postId: string): string | undefined {
    return this.raw.prepare(`SELECT w.page FROM webmentions w WHERE w.id = ? AND w.post_id = ? AND w.state = 'shown' AND w.published_at <> '' AND NOT ${HIDDEN_BY_ADMIN}`)
      .pluck().get(id, postId) as string | undefined
  }

  // --- moderating: a member on their own posts, the admin on all ---

  list(owner: Owner, input: { state: StoredResponse['state']; q?: string; cursor?: Cursor; limit: number }): Page<ListedResponse> {
    const { state, q, cursor: after } = input
    const lim = clampLimit(input.limit)
    const like = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null
    const rows = this.raw.prepare(
      `SELECT w.id, w.post_id AS postId, w.page, w.site, w.kind, w.author_name AS authorName, w.author_url AS authorUrl, ${ITS_PICTURE},
         w.content, w.published_at AS publishedAt, w.changed_at AS created_at, w.state, w.decided_by_admin AS byAdmin,
         (SELECT answer FROM webmention_answers WHERE webmention_id = w.id) AS answer,
         substr(coalesce(nullif(p.title, ''), p.content), 1, 200) AS postText, u.handle AS ownerHandle
       FROM webmentions w JOIN posts p ON p.id = w.post_id JOIN users u ON u.id = p.author_id
       WHERE w.state = @state AND w.published_at <> '' AND NOT ${state === 'waiting' ? WAITS_ELSEWHERE : STANDS_ELSEWHERE}
         AND (@owner IS NULL OR p.author_id = @owner)
         AND (@like IS NULL OR u.handle LIKE @like ESCAPE '\\' OR w.site LIKE @like ESCAPE '\\')
         ${after ? 'AND (w.changed_at, w.id) < (@at, @id)' : ''}
       ORDER BY w.changed_at DESC, w.id DESC LIMIT @take`,
    ).all({ state, owner, like, take: lim + 1, ...(after ? { at: after.createdAt, id: after.id } : {}) }) as
      (Omit<ListedResponse, 'changedAt' | 'decidedByAdmin' | 'answer'> & { created_at: string; byAdmin: number; answer: Rsvp | null })[]
    const { page, nextCursor } = splitPage(rows, lim)
    return { items: page.map(({ created_at, byAdmin, answer, ...r }) => ({ ...r, ...(answer && { answer }), changedAt: created_at, decidedByAdmin: byAdmin === 1 })), nextCursor }
  }

  countWaiting(ownerId: string): number {
    return this.raw.prepare(`SELECT count(*) FROM webmentions w JOIN posts p ON p.id = w.post_id WHERE w.state = 'waiting' AND p.author_id = ? AND NOT ${WAITS_ELSEWHERE}`)
      .pluck().get(ownerId) as number
  }

  // The row is read with the owner condition, inside the transaction that writes.
  act(owner: Owner, actorId: string, input: { id: string; action: Action; changedAt: string; now: string }): Acted {
    const { id, action, now } = input
    return this.raw.transaction(() => {
      const row = this.raw.prepare(
        `SELECT w.page, w.site, w.author_url AS authorUrl, w.changed_at AS changedAt, w.decided_by_admin AS byAdmin, p.author_id AS ownerId
         FROM webmentions w JOIN posts p ON p.id = w.post_id
         WHERE w.id = @id AND w.published_at <> '' AND (@owner IS NULL OR p.author_id = @owner)`,
      ).get({ id, owner }) as (Sender & { page: string; changedAt: string; byAdmin: number; ownerId: string }) | undefined
      if (!row) return 'unknown'
      if (row.changedAt !== input.changedAt) return 'changed'
      const sender = { site: row.site, authorUrl: authorKey(row.authorUrl) }
      if (action === 'block-person' || action === 'block-site') {
        if (action === 'block-person' && !sender.authorUrl) return 'no-author'
        const added = this.addRule(owner, action === 'block-person'
          ? { action: 'block', covers: 'person', site: '', authorUrl: sender.authorUrl }
          : { action: 'block', covers: 'site', site: row.site, authorUrl: '' }, now)
        if (!added) return 'full'
      } else {
        if (owner !== null && row.byAdmin) return 'admin'
        // Blocked means not shown: the block is lifted first.
        if (action !== 'hide') {
          const blocks = this.rulesFor(row.ownerId).filter((r) => decide(sender, 'accept', [r]) === 'drop')
          if (blocks.some((r) => r.byAdmin === (owner === null))) return 'blocked-by-you'
          if (blocks.length) return owner === null ? 'blocked-by-member' : 'blocked-by-admin'
        }
        if (action === 'approve' && !this.addRule(owner, { action: 'allow', covers: 'person', ...sender }, now)) return 'full'
        // After the rule: the row itself is shown even if its owner holds everything.
        this.raw.prepare(`UPDATE webmentions SET state = ?, decided_by_admin = ?, changed_at = ? WHERE id = ?`)
          .run(action === 'hide' ? 'hidden' : 'shown', owner === null ? 1 : 0, now, id)
      }
      this.audit(owner, actorId, action, `Interaction from ${row.page}, on ${row.site}, by ${row.authorUrl || 'no author address'}`, now)
      return 'ok'
    }).immediate()
  }

  listRules(owner: Owner): StoredRule[] {
    const rows = this.raw.prepare(
      `SELECT id, action, covers, site, author_url AS authorUrl, created_at AS createdAt FROM webmention_rules WHERE owner_id IS ? ORDER BY id`,
    ).all(owner) as Omit<StoredRule, 'byAdmin'>[]
    return rows.map((r) => ({ ...r, byAdmin: owner === null }))
  }

  addSiteRule(owner: Owner, actorId: string, input: { action: 'allow' | 'block'; site: string; now: string }): 'ok' | 'full' {
    const { action, site, now } = input
    return this.raw.transaction(() => {
      if (!this.addRule(owner, { action, covers: 'site', site, authorUrl: '' }, now)) return 'full'
      this.audit(owner, actorId, `${action}-site`, `Added ${action === 'allow' ? 'an allow' : 'a block'} rule for the site ${site}`, now)
      return 'ok'
    }).immediate()
  }

  removeRule(owner: Owner, actorId: string, id: number, now: string): boolean {
    return this.raw.transaction(() => {
      const rule = this.listRules(owner).find((r) => r.id === id)
      if (!rule) return false
      this.raw.prepare(`DELETE FROM webmention_rules WHERE id = ?`).run(id)
      this.audit(owner, actorId, 'remove-rule', `Removed the ${rule.action} rule for ${subject(rule)}`, now)
      return true
    }).immediate()
  }

  // The new rule replaces the old one for the same subject, and applies to what is there.
  // False: this owner has as many as there can be, and nothing was done.
  private addRule(owner: Owner, rule: NewRule, now: string): boolean {
    const others = this.raw.prepare(`SELECT count(*) FROM webmention_rules WHERE owner_id IS ? AND NOT (covers = ? AND site = ? AND author_url = ?)`)
      .pluck().get(owner, rule.covers, rule.site, rule.authorUrl) as number
    if (others >= MAX_RULES) return false
    const full = { ...rule, byAdmin: owner === null }
    const covered = (s: Sender): boolean => decide(s, 'accept', [full]) === (rule.action === 'block' ? 'drop' : 'shown')
    this.raw.prepare(`INSERT OR REPLACE INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(owner, rule.action, rule.covers, rule.site, rule.authorUrl, now)
    if (rule.action === 'block') {
      // Else lifting the block would let them straight back in.
      for (const old of this.listRules(owner)) {
        if (old.action === 'allow' && covered(old)) this.raw.prepare(`DELETE FROM webmention_rules WHERE id = ?`).run(old.id)
      }
    }
    // What the rule can change: an allow what waits on its site, a block what is not hidden.
    // ponytail: the author and the hosts under a site are matched here, not in SQL.
    const rows = this.raw.prepare(
      `SELECT w.id, w.site, w.author_url AS authorUrl, p.author_id AS ownerId
       FROM webmentions w JOIN posts p ON p.id = w.post_id
       WHERE (@owner IS NULL OR p.author_id = @owner)
         AND ${rule.action === 'allow' ? `w.state = 'waiting' AND w.site = @site AND NOT ${STANDS_ELSEWHERE} AND NOT ${WAITS_THERE}` : `w.state <> 'hidden'`}`,
    ).all({ owner, site: rule.site }) as (Sender & { id: string; ownerId: string })[]
    for (const w of rows) {
      if (!covered({ site: w.site, authorUrl: authorKey(w.authorUrl) })) continue
      if (rule.action === 'block') {
        // No longer anyone's decision on this one response: lifting the block frees it.
        this.raw.prepare(`UPDATE webmentions SET state = 'hidden', decided_by_admin = 0, changed_at = ? WHERE id = ?`).run(now, w.id)
      // The admin publishes only for members who accept. A member's own approve shows the
      // rest unless they hold everything.
      } else if (owner === null ? this.modeFor(w.ownerId) === 'accept' : this.choiceFor(w.ownerId) !== 'hold') {
        this.show(w.id, now)
      }
    }
    return true
  }

  // A member's own actions are not recorded.
  private audit(owner: Owner, actorId: string, action: string, about: string, now: string): void {
    if (owner !== null) return
    this.raw.prepare(`INSERT INTO webmention_audit (actor_id, action, about, created_at) VALUES (?, ?, ?, ?)`).run(actorId, action, about, now)
  }

  setSiteSettings(actorId: string, input: { on?: boolean; defaultMode?: Mode; now: string }): void {
    const { on, defaultMode, now } = input
    const set = (key: string, value: string) => this.raw.prepare(
      `INSERT INTO instance_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run(key, value)
    this.raw.transaction(() => {
      const said: string[] = []
      if (on !== undefined) { set('webmentions', on ? 'on' : 'off'); said.push(`Webmentions ${on ? 'on' : 'off'} for the site.`) }
      if (defaultMode) { set('webmentions_default', defaultMode); said.push(`Members who have not chosen: ${defaultMode}.`) }
      this.audit(null, actorId, 'settings', said.join(' '), now)
    }).immediate()
  }

  recentAudit(limit: number): { actorHandle: string | null; action: string; about: string; createdAt: string }[] {
    return this.raw.prepare(
      `SELECT u.handle AS actorHandle, a.action, a.about, a.created_at AS createdAt
       FROM webmention_audit a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT ?`,
    ).all(limit) as { actorHandle: string | null; action: string; about: string; createdAt: string }[]
  }

  failures(limit: number): { postId: string; target: string; error: string }[] {
    return this.raw.prepare(
      `SELECT post_id AS postId, url AS target, ifnull(error, '') AS error FROM webmention_jobs
       WHERE kind = 'send' AND state = 'failed' ORDER BY next_attempt_at DESC, id DESC LIMIT ?`,
    ).all(limit) as { postId: string; target: string; error: string }[]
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
