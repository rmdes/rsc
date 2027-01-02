// Connections to other networks, and the copies of posts there (spec 2026-12-30-other-networks
// §2, §4, §5), and what comes back to them (§6). A connection's keys enter and leave this file open, and the database sealed.
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { keptQuery } from '../logical/database.ts'
import { webUrl } from '../webmentions/rules.ts'
import { ALSO_THERE } from '../webmentions/seen-by-feed.ts'
import { MAX_ANSWERS, MAX_READ, type CopyThere, type NetworkAnswer, type Person } from './answers.ts'
import { Devices } from './devices.ts'
import { browserOf, isUnlock, open, seal } from './keys.ts'
import { seenBefore } from './own-site.ts'
import { member, noteAnswer, shownSql, takesAnswers } from './shown.ts'
import type { FromNetworks, Link, Network, Outcome, Sealed, Sent, Session, ThereAnswer } from './types.ts'

// refused: surely not there. unclear: it may be there.
export type CopyState = 'waiting' | 'sending' | 'sent' | 'refused' | 'unclear'
export interface Copy {
  postId: string; network: Network; memberId: string; accountId: string; server: string
  state: CopyState; why: string | null
  remoteId: string | null; url: string | null; sentAt: string | null
  edited: boolean
  replyTo: string | null; answers: string | null // as in Outgoing
  pictures: string | null // which it has there, as in Version
}
export interface NewCopies { postId: string; memberId: string; browser: string; form: string; networks: Network[]; replyTo: string | null; answers: string | null }

// A copy to ask about now. likes and shares: the numbers as the network told them last.
export interface ReadJob extends CopyThere { postId: string; likes: number; shares: number }
export interface Counted { count: number; people: Person[] }
// likes, shares: only if they were read. gone: ids of answers that are to go.
export interface Found { answers: NetworkAnswer[]; gone: string[]; likes?: Counted; shares?: Counted }
// key: ours; id and parentId: the network's. A like or share has no text, url or parent, and its id is the person.
// An answer without text was removed here and is gone there.
export interface CameBack extends Person {
  key: string; network: Network; kind: 'answer' | 'like' | 'share'; id: string; parentId: string | null
  text: string | null; url: string | null; publishedAt: string
  state: 'shown' | 'waiting' | 'removed'; changedAt: string // changedAt: of the state
}

// For the lists of a member and of the admins. No words and no address: a like or a share.
export interface Listed extends Omit<ThereAnswer, 'parentKey' | 'text' | 'url'> {
  kind: CameBack['kind']; text: string | null; url: string | null
  postId: string; content: string; contentMarkdown: string | null; byAdmin: boolean
}
export interface Blocked { id: number; network: Network; person: string; name: string; createdAt: string }
export type Mode = 'show' | 'hold' | 'off'
export type Act = 'show' | 'remove' | 'block'
export type Acted = 'ok' | 'unknown' | 'blocked' | 'by-admin' | 'by-member'

const FIRST_READ_MS = 5 * 60_000, DAY_MS = 86_400_000

const LINK = `member_id AS memberId, network, browser, account_id AS accountId, address, server, char_limit AS "limit", ticked`
const COPY = `post_id AS postId, network, member_id AS memberId, account_id AS accountId, server, state, why, remote_id AS remoteId, url, sent_at AS sentAt, edited, reply_to AS replyTo, answers, pictures`
const STATE = `CASE by_admin WHEN 1 THEN 'removed' ELSE state END`
// Removed here and gone there: only kept so that it does not come back.
const HAS_WORDS = `(a.kind <> 'answer' OR a.text IS NOT NULL)`
const MAX_LISTED = 100
const ADMIN_PAGE = 50
// The start of the post is enough for one line of text.
const LISTED = `a.id AS key, a.network, a.kind, a.name, a.handle, a.profile, (SELECT picture FROM network_pictures WHERE answer_id = a.id) AS picture, a.text, a.url, a.published_at AS publishedAt, a.by_admin AS byAdmin,
  p.id AS postId, substr(p.content, 1, 1000) AS content, substr(p.content_markdown, 1, 1000) AS contentMarkdown`
const toListed = <T extends Listed>(r: unknown): T => ({ ...(r as T), byAdmin: (r as { byAdmin: number }).byAdmin === 1 })
const toLink = (r: unknown): Link => ({ ...(r as Link), ticked: (r as { ticked: number }).ticked === 1 })
const toCopy = <T extends Copy>(r: unknown): T => ({ ...(r as T), edited: (r as { edited: number }).edited === 1 })

// Mastodon servers number their accounts, so two of them have the same number. On Bluesky an
// account keeps its id when it moves to another server.
const sameAccount = (a: string, b: string): string => `(${a}.account_id = ${b}.account_id AND (${a}.network <> 'mastodon' OR ${a}.server = ${b}.server))`

export class NetworkStore {
  private raw: Database.Database
  // `unlock` below is the key they share, not the cookie: devices.key gives it.
  readonly devices: Devices

  constructor(raw: Database.Database) {
    this.raw = raw
    this.devices = new Devices(raw)
  }

  // False: another account is connected, or this is nobody who may connect one.
  put(unlock: string, link: Omit<Link, 'browser' | 'ticked'>, keys: Sealed): boolean {
    const row = { ...link, browser: browserOf(unlock, link.memberId), sealed: seal(unlock, link, keys) }
    return this.raw.transaction(() => {
      const other = this.raw.prepare(
        `SELECT 1 FROM network_links l, (SELECT @network AS network, @accountId AS account_id, @server AS server) n
         WHERE l.member_id = @memberId AND l.network = n.network AND NOT ${sameAccount('l', 'n')}`,
      ).get(row)
      if (other) return false
      return this.raw.prepare(
        `INSERT INTO network_links (member_id, network, browser, account_id, address, server, char_limit, sealed)
         SELECT @memberId, @network, @browser, @accountId, @address, @server, @limit, @sealed WHERE ${member('@memberId')}
         ON CONFLICT (member_id, network, browser) DO UPDATE SET address = excluded.address, server = excluded.server,
           char_limit = excluded.char_limit, sealed = excluded.sealed`,
      ).run(row).changes === 1
    }).immediate()
  }

  // The connections of this browser.
  mine(memberId: string, browser: string): Link[] {
    return this.raw.prepare(`SELECT ${LINK} FROM network_links WHERE member_id = @memberId AND browser = @browser AND ${member('@memberId')} ORDER BY network DESC`)
      .all({ memberId, browser }).map(toLink)
  }

  // What the member's other browsers are connected to, once for each network.
  elsewhere(memberId: string, browser: string): Pick<Link, 'network' | 'address'>[] {
    return this.raw.prepare(`SELECT network, address FROM network_links WHERE member_id = ? AND browser <> ? GROUP BY network ORDER BY network DESC`)
      .all(memberId, browser) as Pick<Link, 'network' | 'address'>[]
  }

  // Null: not connected in this browser, or the cookie does not open it.
  openSession(memberId: string, network: Network, unlock: string): Session | null {
    if (!isUnlock(unlock)) return null
    const id = { memberId, network, browser: browserOf(unlock, memberId) }
    const where = `WHERE member_id = @memberId AND network = @network AND browser = @browser`
    const row = this.raw.prepare(`SELECT ${LINK} FROM network_links ${where} AND ${member('@memberId')}`).get(id)
    if (!row) return null
    let sealed: Buffer | null = null
    let keys: Sealed | null = null
    const link = toLink(row), was = row as Link
    const seen = () => this.raw.prepare(`SELECT account_id AS accountId, server, sealed FROM network_links ${where}`).get(id) as (Link & { sealed: Buffer }) | undefined
    // This device joined others meanwhile (devices.ts), so this session goes on with their connection to the same
    // account. That may be another access than before: what a request with the old one brings is not for its row.
    let access = 0, used = 0
    const follow = (): void => {
      for (let key; (key = this.devices.movedTo(id.browser));) {
        unlock = key
        id.browser = link.browser = browserOf(key, memberId)
        const now = seen(), opened = now && open(unlock, id, now.sealed)
        if (!opened || JSON.stringify(opened) !== JSON.stringify(keys)) access++
        if (now && opened) [sealed, keys] = [now.sealed, opened]
      }
    }
    const itsOwn = (): boolean => { follow(); return used === access }
    // Bluesky's keys work once, so another open session may have new ones by now. Once the row
    // is gone the last ones stay, for giving the access back. Never those of another account
    // connected since: a request on its way would carry them to the old one's server.
    const read = (): Sealed | null => {
      follow()
      const now = seen()
      if (now && (now.accountId !== was.accountId || (network === 'mastodon' && now.server !== was.server))) return keys
      if (now && !(sealed && now.sealed.equals(sealed))) {
        const opened = open(unlock, id, now.sealed)
        if (opened) [sealed, keys] = [now.sealed, opened]
      }
      return keys
    }
    if (!read()) return null
    // Both act on the row as this session last knew it: after connecting again it is another's.
    return {
      get link() { follow(); return link },
      get keys() { const now = read()!; used = access; return now },
      save: (fresh) => {
        if (!itsOwn()) return
        const next = seal(unlock, id, fresh)
        this.raw.prepare(`UPDATE network_links SET sealed = @next ${where} AND sealed = @sealed`).run({ ...id, next, sealed })
        ;[sealed, keys] = [next, fresh]
      },
      over: () => { if (itsOwn()) this.raw.prepare(`DELETE FROM network_links ${where} AND sealed = @sealed`).run({ ...id, sealed }) },
    }
  }

  // Disconnects all browsers. What waits to be sent again ends with it.
  drop(memberId: string, network: Network): void {
    this.raw.transaction(() => {
      this.raw.prepare(`DELETE FROM network_links WHERE member_id = ? AND network = ?`).run(memberId, network)
      this.devices.emptied(memberId)
      if (network === 'site') this.raw.prepare(`DELETE FROM site_choices WHERE member_id = ?`).run(memberId) // asked again
      this.raw.prepare(`UPDATE post_copies SET state = 'refused', why = 'disconnected' WHERE member_id = ? AND network = ? AND state = 'waiting'`).run(memberId, network)
    }).immediate()
  }

  // The choice made in this browser, for the next time.
  tick(memberId: string, browser: string, networks: Network[]): void {
    this.raw.prepare(`UPDATE network_links SET ticked = network IN (SELECT value FROM json_each(?)) WHERE member_id = ? AND browser = ?`)
      .run(JSON.stringify(networks), memberId, browser)
  }

  // Whether a like, repost or bookmark also goes to the member's website. Null: not asked yet.
  actsToSite(memberId: string): boolean | null {
    const v = this.raw.prepare(`SELECT acts FROM site_choices WHERE member_id = ?`).pluck().get(memberId) as number | undefined
    return v === undefined ? null : v === 1
  }
  // The website a member logs in with, or whose front page is verified on the profile: offered, no more.
  knownSite(memberId: string): string | null {
    return (this.raw.prepare(
      `SELECT url FROM (SELECT a.accountId AS url, 0 AS nth FROM account a JOIN users u ON u.auth_user_id = a.userId WHERE u.id = @memberId AND a.providerId = 'website'
       UNION ALL SELECT url, 1 + position FROM profile_links WHERE user_id = @memberId AND verified_at IS NOT NULL AND url LIKE 'https://%' AND length(url) - length(replace(url, '/', '')) = 3 AND url LIKE '%/') ORDER BY nth LIMIT 1`,
    ).pluck().get({ memberId }) as string | undefined) ?? null
  }
  // A like, repost, bookmark or RSVP: what the choice is about.
  isAct(postId: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM item_acts WHERE logical_item_id = ? AND does IN ('like', 'repost', 'bookmark', 'rsvp')`).get(postId) !== undefined
  }
  setActsToSite(memberId: string, on: boolean): void {
    this.raw.prepare(`INSERT INTO site_choices (member_id, acts) VALUES (?, ?) ON CONFLICT DO UPDATE SET acts = excluded.acts`).run(memberId, Number(on))
  }

  // The networks a copy now waits for. Left out: what this browser is not connected to, and
  // what this form or this post already has a copy for.
  begin(input: NewCopies): Network[] {
    const { networks, ...rest } = input
    return this.raw.prepare(
      `INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, reply_to, answers)
       SELECT p.id, l.network, l.member_id, @form, l.account_id, l.server, 'waiting', @replyTo, @answers
       FROM network_links l JOIN posts p ON p.id = @postId AND p.author_id = l.member_id AND p.source = 'local' AND p.local_only = 0
       WHERE l.member_id = @memberId AND l.browser = @browser AND l.network IN (SELECT value FROM json_each(@networks)) AND ${member('l.member_id')}
       ON CONFLICT DO NOTHING RETURNING network`,
    ).pluck().all({ ...rest, networks: JSON.stringify(networks) }) as Network[]
  }

  // Before each request. One statement, so of two callers only one gets the copy; the other
  // gets undefined. again: the member asks for it, after an end that was not good.
  claim(postId: string, link: Link, again = false): Copy | undefined {
    const row = this.raw.prepare(
      `UPDATE post_copies AS c SET state = 'sending', why = NULL
       WHERE post_id = @postId AND network = @network AND member_id = @memberId AND state IN (${again ? `'refused', 'unclear'` : `'waiting'`})
         AND EXISTS (SELECT 1 FROM posts WHERE id = c.post_id) AND ${member('c.member_id')}
         AND EXISTS (SELECT 1 FROM network_links l WHERE l.member_id = c.member_id AND l.network = c.network AND l.browser = @browser AND ${sameAccount('l', 'c')})
       RETURNING ${COPY}`,
    ).get({ postId, network: link.network, memberId: link.memberId, browser: link.browser })
    return row === undefined ? undefined : toCopy(row)
  }

  // How the request ended. False: the copy was not being sent, or its row is gone.
  settle(postId: string, network: Network, outcome: Outcome<Sent>, now = new Date().toISOString()): boolean {
    const end = { state: 'sent' as CopyState, why: null as string | null, remoteId: null as string | null, url: null as string | null, sentAt: null as string | null }
    if ('ok' in outcome) {
      // Everybody will see this link, and somebody else's server wrote it.
      Object.assign(end, { remoteId: outcome.ok.remoteId, url: webUrl(outcome.ok.url)?.href ?? null, sentAt: now })
    } else if ('refused' in outcome) Object.assign(end, { state: 'refused', why: outcome.refused })
    else if ('later' in outcome) Object.assign(end, { state: 'waiting', why: outcome.later })
    else Object.assign(end, { state: 'unclear', why: outcome.unclear })
    const settled = this.raw.prepare(
      `UPDATE post_copies SET state = @state, why = @why, remote_id = @remoteId, url = @url, sent_at = @sentAt
       WHERE post_id = @postId AND network = @network AND state = 'sending'`,
    ).run({ ...end, postId, network }).changes === 1
    if (settled && network === 'site' && end.url) this.addAddress(postId, end.url)
    return settled
  }

  // What the site says is the address of the post decides which entries of feeds are left out, for everybody. So it
  // counts only below the member's own address there, as one server can have the sites of many, and only if nobody
  // knew that page before. The post links to it in any case.
  private addAddress(postId: string, url: string): void {
    const account = this.raw.prepare(`SELECT account_id FROM post_copies WHERE post_id = ? AND network = 'site'`).pluck().get(postId) as string | undefined
    if (!account || !new URL(url).pathname.startsWith(`${new URL(account).pathname.replace(/\/+$/, '')}/`)) return
    this.raw.prepare(`INSERT INTO site_addresses (url, post_id) SELECT @url, @postId WHERE NOT ${seenBefore('@url')} ON CONFLICT DO NOTHING`).run({ url, postId })
  }

  // An edit gave it another address there.
  moved(postId: string, network: Network, { remoteId, url }: Sent): void {
    const to = webUrl(url)?.href
    if (!to || this.raw.prepare(`UPDATE post_copies SET remote_id = ?, url = ? WHERE post_id = ? AND network = ? AND state = 'sent' AND url <> ?`).run(remoteId, to, postId, network, to).changes === 0) return
    if (network === 'site') this.addAddress(postId, to)
  }

  // No further attempt by itself.
  giveUp(postId: string, network: Network, why: string): void {
    this.raw.prepare(`UPDATE post_copies SET state = 'refused', why = ? WHERE post_id = ? AND network = ? AND state = 'waiting'`).run(why, postId, network)
  }

  notePictures(postId: string, network: Network, pictures: string | null): void {
    this.raw.prepare(`UPDATE post_copies SET pictures = ? WHERE post_id = ? AND network = ?`).run(pictures, postId, network)
  }

  // Whether the last change arrived. For the author.
  noteEdit(postId: string, network: Network, why: string | null): void {
    this.raw.prepare(`UPDATE post_copies SET why = ? WHERE post_id = ? AND network = ? AND state = 'sent'`).run(why, postId, network)
  }

  // Bluesky takes one edit. True for the first caller only.
  claimEdit(postId: string, network: Network): boolean {
    return this.raw.prepare(`UPDATE post_copies SET edited = 1 WHERE post_id = ? AND network = ? AND state = 'sent' AND edited = 0`).run(postId, network).changes === 1
  }

  // For everybody: only what was sent.
  of(postIds: string[]): Map<string, { network: Network; url: string }[]> {
    const rows = this.raw.prepare(
      `SELECT post_id AS postId, network, url FROM post_copies
       WHERE post_id IN (SELECT value FROM json_each(?)) AND state = 'sent' AND url IS NOT NULL AND ${member('member_id')} ORDER BY network DESC`,
    ).all(JSON.stringify(postIds)) as { postId: string; network: Network; url: string }[]
    const copies = new Map<string, { network: Network; url: string }[]>()
    for (const { postId, ...copy } of rows) copies.set(postId, [...(copies.get(postId) ?? []), copy])
    return copies
  }

  // In every state: for the worker and the post's author.
  copiesOf(postId: string): Copy[] {
    return this.raw.prepare(`SELECT ${COPY} FROM post_copies WHERE post_id = ? ORDER BY network DESC`).all(postId).map((r) => toCopy(r))
  }

  // What the member can still do something about: copies that failed, and those that are or may
  // be there although the post is deleted.
  openOnes(memberId: string): (Copy & { postGone: boolean })[] {
    return this.raw.prepare(
      `SELECT * FROM (SELECT ${COPY}, NOT EXISTS (SELECT 1 FROM posts WHERE id = post_id) AS postGone, rowid AS nth FROM post_copies WHERE member_id = ?)
       WHERE state = 'unclear' OR state = CASE postGone WHEN 1 THEN 'sent' ELSE 'refused' END ORDER BY nth DESC`,
    ).all(memberId).map((r) => {
      const { nth: _, ...copy } = toCopy<Copy & { postGone: unknown; nth: number }>(r)
      return { ...copy, postGone: copy.postGone === 1 }
    })
  }

  // The copy is gone there, or the member does not want to hear of it. Not while it is being
  // sent: nobody would know of it then.
  forget(postId: string, network: Network, memberId: string): boolean {
    return this.raw.prepare(`DELETE FROM post_copies WHERE post_id = ? AND network = ? AND member_id = ? AND state <> 'sending'`).run(postId, network, memberId).changes === 1
  }

  // At the start: the keys for what waited were only in memory.
  restart(): void {
    this.raw.prepare(
      `UPDATE post_copies SET state = CASE state WHEN 'sending' THEN 'unclear' ELSE 'refused' END, why = 'this site was restarted' WHERE state IN ('sending', 'waiting')`,
    ).run()
  }

  // --- what comes back ---

  // The copy that has waited longest to be asked about. Its next turn is written now, so that
  // whatever happens on the way, it is not asked again at once.
  takeDue(now: Date): ReadJob | undefined {
    const at = now.toISOString()
    const row = this.raw.prepare(
      `SELECT c.post_id AS postId, c.network, c.account_id AS accountId, c.server, c.remote_id AS remoteId, c.sent_at AS sentAt, ifnull(r.likes, 0) AS likes, ifnull(r.shares, 0) AS shares
       FROM post_copies c JOIN posts p ON p.id = c.post_id
         LEFT JOIN network_reads r ON r.post_id = c.post_id AND r.network = c.network LEFT JOIN network_modes m ON m.member_id = c.member_id
       WHERE c.network <> 'site' AND c.state = 'sent' AND c.sent_at > @oldest AND c.sent_at <= @first AND ifnull(r.due_at, c.sent_at) <= @at AND ifnull(m.mode, 'show') <> 'off' AND ${member('c.member_id')}
       ORDER BY ifnull(r.due_at, c.sent_at), c.rowid LIMIT 1`,
    ).get({ at, oldest: new Date(now.getTime() - 30 * DAY_MS).toISOString(), first: new Date(now.getTime() - FIRST_READ_MS).toISOString() }) as (ReadJob & { sentAt: string }) | undefined
    if (!row) return undefined
    const { sentAt, ...job } = row
    const wait = Math.min(Math.max((now.getTime() - Date.parse(sentAt)) / 10, FIRST_READ_MS), DAY_MS)
    this.raw.prepare(
      `INSERT INTO network_reads (post_id, network, due_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET due_at = excluded.due_at`,
    ).run(job.postId, job.network, new Date(now.getTime() + wait).toISOString())
    return job
  }

  // The answers stored for a copy that may still be there: the ids there.
  answerIds({ postId, network }: ReadJob): string[] {
    return this.raw.prepare(`SELECT remote_id FROM network_answers WHERE post_id = ? AND network = ? AND kind = 'answer' AND text IS NOT NULL ORDER BY state = 'removed' OR by_admin, rowid`).pluck().all(postId, network) as string[]
  }

  // False: the copy or its post is gone meanwhile, or the member has turned this off.
  saveRead(job: ReadJob, found: Found, now: string): boolean {
    const { postId, network } = job
    return this.raw.transaction(() => {
      const owner = this.raw.prepare(
        `SELECT c.member_id AS id, ifnull(m.mode, 'show') AS mode FROM post_copies c JOIN posts p ON p.id = c.post_id LEFT JOIN network_modes m ON m.member_id = c.member_id
         WHERE c.post_id = ? AND c.network = ? AND c.state = 'sent' AND c.remote_id = ?`,
      ).get(postId, network, job.remoteId) as { id: string; mode: string } | undefined
      if (!owner || owner.mode === 'off') return false

      // By address: the server the answers are read from has numbers of its own for them.
      const copies = new Set(this.raw.prepare(`SELECT url FROM post_copies WHERE network = ? AND url IN (SELECT value FROM json_each(?))`)
        .pluck().all(network, JSON.stringify(found.answers.map((a) => a.url))))
      const answers = found.answers.filter((a) => !copies.has(a.url))
      const gone = [...found.gone, ...found.answers.filter((a) => copies.has(a.url)).map((a) => a.id)]
      // What was removed keeps its row, without the words: a person can switch their account off
      // and on again, and it must not come back as shown.
      const theirs = `post_id = ? AND network = ? AND kind = 'answer' AND remote_id IN (SELECT value FROM json_each(?))`
      this.raw.prepare(`DELETE FROM network_answers WHERE state <> 'removed' AND by_admin = 0 AND ${theirs}`).run(postId, network, JSON.stringify(gone))
      this.raw.prepare(`UPDATE network_answers SET text = NULL WHERE ${theirs}`).run(postId, network, JSON.stringify(gone))

      const blocks = (memberId: string) => new Set(this.raw.prepare(`SELECT person FROM network_blocks WHERE network = ? AND ifnull(member_id, '') = ?`).pluck().all(network, memberId))
      const byMember = blocks(owner.id), byAdmin = blocks('')
      // What is there keeps its state, so what was removed stays removed. A blocked person's
      // things are kept as removed: lifting the block shows nothing by itself.
      const put = this.raw.prepare(
        `INSERT INTO network_answers (id, post_id, network, kind, remote_id, parent_id, person, name, handle, profile, text, url, published_at, state, by_admin, changed_at)
         VALUES (@key, @postId, @network, @kind, @id, @parentId, @person, @name, @handle, @profile, @text, @url, @publishedAt, @state, @byAdmin, @now)
         ON CONFLICT (post_id, network, kind, remote_id) DO UPDATE SET parent_id = excluded.parent_id, person = excluded.person, name = excluded.name, handle = excluded.handle,
           profile = excluded.profile, text = excluded.text, url = excluded.url,
           state = CASE excluded.state WHEN 'removed' THEN 'removed' ELSE state END, by_admin = max(by_admin, excluded.by_admin),
           changed_at = CASE WHEN (excluded.state = 'removed' AND state <> 'removed') OR excluded.by_admin > by_admin THEN excluded.changed_at ELSE changed_at END`,
      )
      const ITS = `SELECT id FROM network_answers WHERE post_id = @postId AND network = @network AND kind = @kind AND remote_id = @id`
      const picture = this.raw.prepare(`INSERT INTO network_pictures (answer_id, picture) SELECT id, @picture FROM (${ITS}) WHERE true ON CONFLICT DO UPDATE SET picture = excluded.picture`)
      const noPicture = this.raw.prepare(`DELETE FROM network_pictures WHERE answer_id = (${ITS})`)
      const store = (kind: CameBack['kind'], a: Omit<CameBack, 'key' | 'network' | 'kind' | 'state' | 'changedAt'>): void => {
        put.run({ ...a, key: randomUUID(), postId, network, kind, now, byAdmin: byAdmin.has(a.person) ? 1 : 0, state: byMember.has(a.person) ? 'removed' : owner.mode === 'hold' ? 'waiting' : 'shown' })
        const row = { postId, network, kind, id: a.id }
        if (a.picture) picture.run({ ...row, picture: a.picture })
        else noPicture.run(row)
      }

      // What is removed or blocked takes nobody's place, but there is an end to it too.
      const had = new Map(this.raw.prepare(`SELECT remote_id, state <> 'removed' AND by_admin = 0 FROM network_answers WHERE post_id = ? AND network = ? AND kind = 'answer'`).raw().all(postId, network) as [string, number][])
      let counted = [...had.values()].filter(Boolean).length
      for (const a of answers) {
        const counts = !byMember.has(a.person) && !byAdmin.has(a.person)
        if (!had.has(a.id)) {
          if (counts ? counted >= MAX_ANSWERS : had.size >= MAX_READ) continue
          had.set(a.id, Number(counts))
          counted += Number(counts)
        }
        store('answer', a)
      }
      const drop = this.raw.prepare(
        `DELETE FROM network_answers WHERE post_id = ? AND network = ? AND kind = ? AND state <> 'removed' AND by_admin = 0 AND remote_id NOT IN (SELECT value FROM json_each(?))`,
      )
      for (const [kind, of] of [['like', found.likes], ['share', found.shares]] as const) {
        if (!of) continue
        drop.run(postId, network, kind, JSON.stringify(of.people.map((p) => p.person)))
        // The networks do not say when.
        for (const p of of.people) store(kind, { ...p, id: p.person, parentId: null, text: null, url: null, publishedAt: now })
      }
      this.raw.prepare(`UPDATE network_reads SET likes = ifnull(?, likes), shares = ifnull(?, shares) WHERE post_id = ? AND network = ?`)
        .run(found.likes?.count ?? null, found.shares?.count ?? null, postId, network)
      return true
    }).immediate()
  }

  // Everything stored for a post, in every state.
  cameBack(postId: string): { items: CameBack[]; counts: { network: Network; likes: number; shares: number }[] } {
    return {
      items: keptQuery(this.raw,
        `SELECT id AS key, network, kind, remote_id AS id, parent_id AS parentId, person, name, handle, profile, (SELECT picture FROM network_pictures WHERE answer_id = network_answers.id) AS picture, text, url, published_at AS publishedAt, ${STATE} AS state, changed_at AS changedAt
         FROM network_answers WHERE post_id = ? ORDER BY kind, published_at, rowid`,
      ).all(postId) as CameBack[],
      counts: keptQuery(this.raw, `SELECT network, likes, shares FROM network_reads WHERE post_id = ? ORDER BY network DESC`).all(postId) as { network: Network; likes: number; shares: number }[],
    }
  }

  // Below a post, for everybody. Null: nothing to show.
  fromNetworks(postId: string): FromNetworks | null {
    const mode = (keptQuery(this.raw,
      `SELECT ifnull((SELECT mode FROM network_modes WHERE member_id = p.author_id), 'show') AS mode FROM posts p WHERE p.id = ? AND ${takesAnswers('p.author_id')}`,
    ).get(postId) as { mode: Mode } | undefined)?.mode
    if (!mode) return null
    const { items, counts } = this.cameBack(postId)
    const lines: FromNetworks['lines'] = []
    // Whom a bridge named and RSC did not: the network counts them too.
    const named = keptQuery(this.raw,
      `SELECT count(*) AS n FROM webmentions w JOIN webmention_bridged b ON b.webmention_id = w.id
       WHERE w.post_id = ? AND w.state = 'shown' AND w.published_at <> '' AND b.network = ? AND w.kind = ? AND NOT ${ALSO_THERE}`,
    )
    for (const { network, likes, shares } of counts) {
      for (const [kind, told] of [['like', likes], ['share', shares]] as const) {
        const known = items.filter((a) => a.network === network && a.kind === kind)
        const shown = known.filter((a) => a.state === 'shown')
        // The network may know of more than it names. On hold those wait too.
        const count = mode === 'hold' ? shown.length : Math.max(shown.length, told - (known.length - shown.length) - (named.get(postId, network, kind === 'like' ? 'like' : 'repost') as { n: number }).n)
        if (count) lines.push({ network, kind, count, people: shown.map(({ key, name, handle, profile, picture }) => ({ key, name, handle, profile, picture: picture ?? null })) })
      }
    }
    // Of a reply made here: the post whose copy it answers, on the same server or in its member's account.
    const answered = keptQuery(this.raw,
      `SELECT c.post_id AS id FROM post_copies c JOIN post_copies mine ON mine.post_id = @postId AND mine.network = c.network AND mine.remote_id <> @id
       WHERE c.network = @network AND c.remote_id = @id AND c.post_id <> @postId
         AND CASE c.network WHEN 'bluesky' THEN instr(c.remote_id, 'at://' || c.account_id || '/') = 1 ELSE c.server = mine.server END`,
    )
    const answers = inOrder(items.filter((a) => a.kind === 'answer' && a.state === 'shown')).map(({ a, parentKey }): ThereAnswer => {
      const { key, network, name, handle, profile, picture, text, url, publishedAt } = a
      return { key, network, parentKey: parentKey ?? (answered.get({ postId, network, id: a.parentId }) as { id: string } | undefined)?.id ?? null, name, handle, profile, picture: picture ?? null, text: text!, url: url!, publishedAt, postId }
    })
    return lines.length || answers.length ? { lines, answers } : null
  }

  // The answers to copies of any of these posts, for one page. One can be read twice, below the copy of the first post and below that of the reply it
  // answers: then it stands once, as below the first of `postIds` that has it, and not at all if it was removed
  // from either, also when the other post is not among these.
  answersIn(postIds: string[]): ThereAnswer[] {
    const copied = (keptQuery(this.raw, `SELECT DISTINCT post_id AS id FROM network_reads WHERE post_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(postIds)) as { id: string }[]).map((r) => r.id)
    const all = new Map<string, ThereAnswer>(), keyOf = new Map<string, string>() // of each, the key of the one that stands
    for (const id of postIds.filter((i) => copied.includes(i))) for (const a of this.fromNetworks(id)?.answers ?? []) {
      if (!all.has(a.url)) all.set(a.url, a)
      keyOf.set(a.key, all.get(a.url)!.key)
    }
    const removed = keptQuery(this.raw, `SELECT url FROM network_answers WHERE url IN (SELECT value FROM json_each(?)) AND kind = 'answer' AND (state = 'removed' OR by_admin = 1)`).all(JSON.stringify([...all.keys()])) as { url: string }[]
    for (const { url } of removed) all.delete(url)
    const keys = new Set([...all.values()].map((a) => a.key))
    // The answer it answers may have gone; a key that is none of an answer is a post here.
    const parentOf = ({ parentKey: p }: ThereAnswer): string | null => (p === null || !keyOf.has(p) ? p : keys.has(keyOf.get(p)!) ? keyOf.get(p)! : null)
    return [...all.values()].map((a) => ({ ...a, parentKey: parentOf(a) })).sort((a, b) => (a.publishedAt < b.publishedAt ? -1 : 1))
  }

  // The numbers that fromNetworks says below these posts, added up.
  totals(postIds: string[]): Map<string, { likes: number; shares: number }> {
    const read = this.raw.prepare(`SELECT DISTINCT post_id FROM network_reads WHERE post_id IN (SELECT value FROM json_each(?))`)
      .pluck().all(JSON.stringify(postIds)) as string[]
    return new Map(read.map((id) => {
      const lines = this.fromNetworks(id)?.lines ?? []
      const sum = (kind: 'like' | 'share'): number => lines.filter((l) => l.kind === kind).reduce((n, l) => n + l.count, 0)
      return [id, { likes: sum('like'), shares: sum('share') }]
    }))
  }

  // Which of these posts may have any: answersIn says which are shown.
  withAnswers(postIds: string[]): string[] {
    return (keptQuery(this.raw, `SELECT DISTINCT post_id AS id FROM network_answers WHERE post_id IN (SELECT value FROM json_each(?)) AND kind = 'answer' AND state = 'shown' AND by_admin = 0`).all(JSON.stringify(postIds)) as { id: string }[]).map((r) => r.id)
  }

  // The posts here that reply to what came back to the copy of this one, with the address of that.
  repliedTo(postId: string): { id: string; url: string }[] {
    return keptQuery(this.raw, `SELECT r.post_id AS id, a.url FROM network_answers a JOIN network_replies r ON r.answer = a.id JOIN posts p ON p.id = a.post_id WHERE a.post_id = ? AND ${shownSql('a', 'p.author_id')} ORDER BY r.post_id`).all(postId) as { id: string; url: string }[]
  }

  // Which of these posts reply to an answer from there, while it is shown.
  answersThere(postIds: string[]): Map<string, { network: Network; name: string; url: string }> {
    const rows = this.raw.prepare(
      `SELECT r.post_id AS postId, a.network, a.name, a.url FROM network_replies r JOIN network_answers a ON a.id = r.answer JOIN posts p ON p.id = a.post_id
       WHERE r.post_id IN (SELECT value FROM json_each(?)) AND ${shownSql('a', 'p.author_id')}`,
    ).all(JSON.stringify(postIds)) as { postId: string; network: Network; name: string; url: string }[]
    return new Map(rows.map(({ postId, ...a }) => [postId, a]))
  }

  noteAnswer(postId: string, key: string): void {
    noteAnswer(this.raw, postId, key)
  }

  // --- moderating: a member on their own posts, an admin (owner: null) on all ---

  mode(memberId: string): Mode {
    return (this.raw.prepare(`SELECT mode FROM network_modes WHERE member_id = ?`).pluck().get(memberId) as Mode | undefined) ?? 'show'
  }

  setMode(memberId: string, mode: Mode): void {
    this.raw.prepare(`INSERT INTO network_modes (member_id, mode) VALUES (?, ?) ON CONFLICT DO UPDATE SET mode = excluded.mode`).run(memberId, mode)
  }

  // Of the member's own posts, what changed last first.
  listOwn(memberId: string, state: CameBack['state']): Listed[] {
    return this.raw.prepare(
      `SELECT ${LISTED} FROM posts p CROSS JOIN network_answers a ON a.post_id = p.id
       WHERE p.author_id = ? AND ${STATE} = ? AND ${HAS_WORDS} ORDER BY a.changed_at DESC, a.rowid DESC LIMIT ${MAX_LISTED}`,
    ).all(memberId, state).map((r) => toListed(r))
  }

  // How many of listOwn wait. With every page; none while the member has the networks off.
  countWaiting(memberId: string): number {
    return keptQuery(this.raw,
      `SELECT count(*) FROM posts p CROSS JOIN network_answers a ON a.post_id = p.id WHERE p.author_id = @memberId AND ${STATE} = 'waiting' AND ${HAS_WORDS} AND ${takesAnswers('@memberId')}`,
    ).pluck().get({ memberId }) as number
  }

  // In the order they arrived, so that acting on one does not move it to another page.
  listAll(before: number | null): { answers: (Listed & { state: CameBack['state']; owner: string })[]; nextCursor: string | null } {
    const rows = this.raw.prepare(
      `SELECT ${LISTED}, ${STATE} AS state, u.handle AS owner, a.rowid AS nth FROM network_answers a CROSS JOIN posts p ON p.id = a.post_id JOIN users u ON u.id = p.author_id
       WHERE a.rowid < ? AND ${HAS_WORDS} ORDER BY a.rowid DESC LIMIT ${ADMIN_PAGE + 1}`,
    ).all(before ?? Number.MAX_SAFE_INTEGER).map((r) => toListed<Listed & { state: CameBack['state']; owner: string; nth: number }>(r))
    const page = rows.slice(0, ADMIN_PAGE)
    return { answers: page.map(({ nth: _, ...a }) => a), nextCursor: rows.length > ADMIN_PAGE ? String(page[ADMIN_PAGE - 1].nth) : null }
  }

  blocked(owner: string | null): Blocked[] {
    return this.raw.prepare(
      `SELECT id, network, person, name, created_at AS createdAt FROM network_blocks WHERE ifnull(member_id, '') = ifnull(@owner, '') ORDER BY id DESC LIMIT iif(@owner IS NULL, -1, ${MAX_LISTED})`,
    ).all({ owner }) as Blocked[]
  }

  // Shows nothing by itself.
  liftBlock(owner: string | null, id: number): boolean {
    return this.raw.prepare(`DELETE FROM network_blocks WHERE id = ? AND ifnull(member_id, '') = ifnull(?, '')`).run(id, owner).changes === 1
  }

  act(owner: string | null, key: string, what: Act, now: string): Acted {
    return this.raw.transaction(() => {
      const row = this.raw.prepare(
        `SELECT a.network, a.person, a.name, a.state, a.by_admin AS byAdmin FROM network_answers a JOIN posts p ON p.id = a.post_id
         WHERE a.id = @key AND ${HAS_WORDS} AND (@owner IS NULL OR p.author_id = @owner)`,
      ).get({ key, owner }) as { network: Network; person: string; name: string; state: CameBack['state']; byAdmin: number } | undefined
      if (!row) return 'unknown'
      const at = { owner, key, now, network: row.network, person: row.person, name: row.name }
      if (what === 'show') {
        if (owner !== null && row.byAdmin) return 'by-admin'
        if (this.raw.prepare(`SELECT 1 FROM network_blocks WHERE ifnull(member_id, '') = ifnull(@owner, '') AND network = @network AND person = @person`).get(at)) return 'blocked'
        // An admin takes back what an admin did. What the member removed or has not approved is the member's.
        if (owner === null && !row.byAdmin && row.state !== 'shown') return 'by-member'
        const shown = owner === null ? 'by_admin = 0' : `state = 'shown'`
        this.raw.prepare(`UPDATE network_answers SET ${shown}, changed_at = @now WHERE NOT ${shown} AND id = @key`).run(at)
        return 'ok'
      }
      if (what === 'block') {
        this.raw.prepare(`INSERT INTO network_blocks (member_id, network, person, name, created_at) VALUES (@owner, @network, @person, @name, @now) ON CONFLICT DO NOTHING`).run(at)
      }
      const removed = owner === null ? 'by_admin = 1' : `state = 'removed'`
      const which = what === 'remove' ? 'id = @key' : `network = @network AND person = @person AND (@owner IS NULL OR post_id IN (SELECT id FROM posts WHERE author_id = @owner))`
      this.raw.prepare(`UPDATE network_answers SET ${removed}, changed_at = @now WHERE NOT ${removed} AND ${which}`).run(at)
      return 'ok'
    }).immediate()
  }
}

// Oldest first, but none before what it answers. Two that say they answer each other: one of
// them then answers nothing, or both would hang in the air.
function inOrder(shown: CameBack[]): { a: CameBack; parentKey: string | null }[] {
  const idOf = (network: Network, id: string | null): string => `${network} ${id}`
  const byId = new Map(shown.map((a) => [idOf(a.network, a.id), a]))
  const begun = new Set<CameBack>(), done = new Set<CameBack>(), list: ReturnType<typeof inOrder> = []
  const add = (a: CameBack): void => {
    if (begun.has(a)) return
    begun.add(a)
    const parent = byId.get(idOf(a.network, a.parentId))
    if (parent) add(parent)
    list.push({ a, parentKey: parent && done.has(parent) ? parent.key : null })
    done.add(a)
  }
  shown.forEach(add)
  return list
}
