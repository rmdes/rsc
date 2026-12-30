// Connections to other networks, and the copies of posts there (spec 2026-12-30-other-networks
// §2, §4, §5). A connection's keys enter and leave this file open, and the database sealed.
import type Database from 'better-sqlite3'
import { personVisibleSql } from '../storage/person-visible.ts'
import { webUrl } from '../webmentions/rules.ts'
import { browserOf, isUnlock, open, seal } from './keys.ts'
import type { Link, Network, Outcome, Sealed, Sent, Session } from './types.ts'

// refused: surely not there. unclear: it may be there.
export type CopyState = 'waiting' | 'sending' | 'sent' | 'refused' | 'unclear'
export interface Copy {
  postId: string; network: Network; memberId: string; accountId: string; server: string
  state: CopyState; why: string | null
  remoteId: string | null; url: string | null; sentAt: string | null
  edited: boolean
  replyTo: string | null; answers: string | null // as in Outgoing
}
export interface NewCopies { postId: string; memberId: string; browser: string; form: string; networks: Network[]; replyTo: string | null; answers: string | null }

const LINK = `member_id AS memberId, network, browser, account_id AS accountId, address, server, char_limit AS "limit", ticked`
const COPY = `post_id AS postId, network, member_id AS memberId, account_id AS accountId, server, state, why, remote_id AS remoteId, url, sent_at AS sentAt, edited, reply_to AS replyTo, answers`
const toLink = (r: unknown): Link => ({ ...(r as Link), ticked: (r as { ticked: number }).ticked === 1 })
const toCopy = <T extends Copy>(r: unknown): T => ({ ...(r as T), edited: (r as { edited: number }).edited === 1 })

// A registered member others may see.
const member = (id: string): string =>
  `EXISTS (SELECT 1 FROM users u JOIN user a ON a.id = u.auth_user_id WHERE u.id = ${id} AND u.kind = 'local' AND a.isAnonymous IS NOT 1 AND ${personVisibleSql('u')})`
// Mastodon servers number their accounts, so two of them have the same number. On Bluesky an
// account keeps its id when it moves to another server.
const sameAccount = (a: string, b: string): string => `(${a}.account_id = ${b}.account_id AND (${a}.network = 'bluesky' OR ${a}.server = ${b}.server))`

export class NetworkStore {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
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
    // Bluesky's keys work once, so another open session may have new ones by now. Once the row
    // is gone the last ones stay, for giving the access back. Never those of another account
    // connected since: a request on its way would carry them to the old one's server.
    const was = row as Link
    const read = (): Sealed | null => {
      const now = this.raw.prepare(`SELECT account_id AS accountId, server, sealed FROM network_links ${where}`).get(id) as (Link & { sealed: Buffer }) | undefined
      if (now && (now.accountId !== was.accountId || (network !== 'bluesky' && now.server !== was.server))) return keys
      if (now && !(sealed && now.sealed.equals(sealed))) {
        const opened = open(unlock, id, now.sealed)
        if (opened) [sealed, keys] = [now.sealed, opened]
      }
      return keys
    }
    if (!read()) return null
    // Both act on the row as this session last knew it: after connecting again it is another's.
    return {
      link: toLink(row),
      get keys() { return read()! },
      save: (fresh) => {
        const next = seal(unlock, id, fresh)
        this.raw.prepare(`UPDATE network_links SET sealed = @next ${where} AND sealed = @sealed`).run({ ...id, next, sealed })
        ;[sealed, keys] = [next, fresh]
      },
      over: () => { this.raw.prepare(`DELETE FROM network_links ${where} AND sealed = @sealed`).run({ ...id, sealed }) },
    }
  }

  // Disconnects all browsers. What waits to be sent again ends with it.
  drop(memberId: string, network: Network): void {
    this.raw.transaction(() => {
      this.raw.prepare(`DELETE FROM network_links WHERE member_id = ? AND network = ?`).run(memberId, network)
      this.raw.prepare(`UPDATE post_copies SET state = 'refused', why = 'disconnected' WHERE member_id = ? AND network = ? AND state = 'waiting'`).run(memberId, network)
    }).immediate()
  }

  // The choice made in this browser, for the next time.
  tick(memberId: string, browser: string, networks: Network[]): void {
    this.raw.prepare(`UPDATE network_links SET ticked = network IN (SELECT value FROM json_each(?)) WHERE member_id = ? AND browser = ?`)
      .run(JSON.stringify(networks), memberId, browser)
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
    return this.raw.prepare(
      `UPDATE post_copies SET state = @state, why = @why, remote_id = @remoteId, url = @url, sent_at = @sentAt
       WHERE post_id = @postId AND network = @network AND state = 'sending'`,
    ).run({ ...end, postId, network }).changes === 1
  }

  // No further attempt by itself.
  giveUp(postId: string, network: Network, why: string): void {
    this.raw.prepare(`UPDATE post_copies SET state = 'refused', why = ? WHERE post_id = ? AND network = ? AND state = 'waiting'`).run(why, postId, network)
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
}
