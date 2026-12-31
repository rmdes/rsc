// The devices of a member (plan 2026-12-31-own-site). Devices that belong together share one random
// key, which seals their connections; each holds it sealed with its own cookie, so the database
// opens nothing. `ring` is what the database knows that key by, and `network_links.browser` holds it.
import { createHash, randomBytes, randomInt } from 'node:crypto'
import type Database from 'better-sqlite3'
import { browserOf, open, seal } from './keys.ts'
import type { Link, Network, Sealed } from './types.ts'

// What a request tells of its device. name: "Firefox on Android". session: the login it uses.
export interface About { name: string; session: string }
// connected: it has a key at all. After a disconnect a device has none, and still can be removed.
export interface Device { id: string; name: string; here: boolean; together: boolean; connected: boolean; addedAt: string; usedAt: string }
type Row = { ring: string; sealed: Buffer; name: string; session: string; usedAt: string }
export interface Left { link: Pick<Link, 'memberId' | 'network' | 'accountId' | 'address' | 'server' | 'limit' | 'browser' | 'ticked'>; keys: Sealed }

const NOTE_EVERY_MS = 60 * 60_000
const MOVED_MS = 30 * 60_000 // longer than a copy waits for its last try (worker.ts)
const CODE_MS = 10 * 60_000 // as the logins on their way (routes.ts)
const TRIES = 5
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // none that look alike
const newKey = (): string => randomBytes(32).toString('base64url')
// A code as typed: the look of a key, which is what `seal` takes.
const fromCode = (code: string): string => createHash('sha256').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('base64url')

export class Devices {
  private raw: Database.Database
  // The key that waits for a new device, sealed with the code. Only in memory.
  private waiting = new Map<string, { sealed: Buffer; until: number; tries: number }>()

  // Where the connections of a ring went, for the sessions that are open: a copy may wait for its next try, and
  // Bluesky's keys change on the way. Only in memory, and not for long.
  private moved = new Map<string, string>()

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  // The key that a ring's connections are sealed with now, if they moved.
  movedTo(ring: string): string | undefined {
    return this.moved.get(ring)
  }

  private row(memberId: string, id: string): Row | undefined {
    return this.raw.prepare(`SELECT ring, sealed, name, session, used_at AS usedAt FROM network_devices WHERE member_id = ? AND browser = ?`).get(memberId, id) as Row | undefined
  }

  // The key that opens this device's connections. Null: it has none. make: give it one, as somebody connects here.
  key(memberId: string, cookie: string, about: About, make = false, now = new Date()): string | null {
    const id = browserOf(cookie, memberId), row = this.row(memberId, id)
    if (!row?.ring) return this.raw.transaction(() => this.first(memberId, cookie, about, make, now)).immediate()
    if (row.session !== about.session || (about.name && row.name !== about.name) || now.getTime() - Date.parse(row.usedAt) > NOTE_EVERY_MS) {
      this.raw.prepare(`UPDATE network_devices SET session = ?, name = ifnull(nullif(?, ''), name), used_at = ? WHERE member_id = ? AND browser = ?`).run(about.session, about.name, now.toISOString(), memberId, id)
    }
    const opened = open(cookie, { memberId, network: 'device' }, row.sealed)
    return typeof opened?.key === 'string' ? opened.key : null
  }

  // Until 31 December 2026 a connection was sealed with the cookie itself. Those get a key of their own here,
  // so that a device that is removed later holds nothing that opens them.
  private first(memberId: string, cookie: string, about: About, make: boolean, now: Date): string | null {
    const old = browserOf(cookie, memberId), key = newKey()
    const had = this.links(memberId, old, cookie)
    if (!had.length && !make) return null
    for (const { link, keys } of had) this.move(link, old, key, keys)
    this.write(memberId, cookie, key, about, now)
    return key
  }

  private links(memberId: string, ring: string, key: string): Left[] {
    const rows = this.raw.prepare(
      `SELECT member_id AS memberId, network, browser, account_id AS accountId, address, server, char_limit AS "limit", ticked, sealed FROM network_links WHERE member_id = ? AND browser = ?`,
    ).all(memberId, ring) as (Left['link'] & { sealed: Buffer })[]
    return rows.flatMap(({ sealed, ...link }) => {
      const keys = open(key, link, sealed)
      return keys ? [{ link: { ...link, ticked: Boolean(link.ticked) }, keys }] : []
    })
  }

  private move({ memberId, network }: { memberId: string; network: Network }, from: string, key: string, keys: Sealed): void {
    this.raw.prepare(`UPDATE network_links SET browser = ?, sealed = ? WHERE member_id = ? AND network = ? AND browser = ?`)
      .run(browserOf(key, memberId), seal(key, { memberId, network }, keys), memberId, network, from)
  }

  private write(memberId: string, cookie: string, key: string, { name, session }: About, now: Date): void {
    const at = now.toISOString()
    this.raw.prepare(
      `INSERT INTO network_devices (member_id, browser, ring, sealed, name, session, added_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (member_id, browser) DO UPDATE SET ring = excluded.ring, sealed = excluded.sealed, name = excluded.name, session = excluded.session, used_at = excluded.used_at`,
    ).run(memberId, browserOf(cookie, memberId), browserOf(key, memberId), seal(cookie, { memberId, network: 'device' }, { key }), name, session, at, at)
  }

  // together: it shares the connections of this one. Apps have a list of their own.
  list(memberId: string, cookie: string | null): Device[] {
    const here = cookie ? browserOf(cookie, memberId) : '', ring = this.row(memberId, here)?.ring
    const rows = this.raw.prepare(`SELECT browser AS id, ring, name, added_at AS addedAt, used_at AS usedAt FROM network_devices WHERE member_id = ? AND session NOT LIKE 'app:%' ORDER BY browser = ? DESC, used_at DESC`)
      .all(memberId, here) as (Omit<Device, 'here' | 'together' | 'connected'> & { ring: string })[]
    return rows.map(({ ring: its, ...d }) => ({ ...d, here: d.id === here, together: its !== '' && its === ring, connected: its !== '' }))
  }

  // For another device of the same member to join this one. Works once; a new code ends the one before.
  code(memberId: string, key: string, now = Date.now()): { code: string; until: string } {
    for (const [id, w] of this.waiting) if (w.until <= now) this.waiting.delete(id)
    const code = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('')
    this.waiting.set(memberId, { sealed: seal(fromCode(code), { memberId, network: 'code' }, { key }), until: now + CODE_MS, tries: 0 })
    return { code, until: new Date(now + CODE_MS).toISOString() }
  }

  // Null: not the code, or no longer. Else the connections this device had by itself and does not need any
  // more, to be given back to their networks.
  join(memberId: string, cookie: string, code: string, about: About, now = new Date()): Left[] | null {
    const waits = this.waiting.get(memberId)
    if (!waits || waits.until <= now.getTime()) return null
    const key = open(fromCode(code), { memberId, network: 'code' }, waits.sealed)?.key
    if (typeof key !== 'string') {
      if (++waits.tries >= TRIES) this.waiting.delete(memberId)
      return null
    }
    this.waiting.delete(memberId)
    return this.raw.transaction(() => {
      const mine = this.key(memberId, cookie, about, false, now), ring = browserOf(key, memberId)
      // The device that showed the code was removed meanwhile.
      if (!this.raw.prepare(`SELECT 1 FROM network_devices WHERE member_id = ? AND ring = ?`).get(memberId, ring)) return null
      const left: Left[] = []
      if (mine && mine !== key && this.alone(memberId, browserOf(mine, memberId))) {
        for (const had of this.links(memberId, browserOf(mine, memberId), mine)) {
          if (this.raw.prepare(`SELECT 1 FROM network_links WHERE member_id = ? AND network = ? AND browser = ?`).get(memberId, had.link.network, ring)) left.push(had)
          else this.move(had.link, had.link.browser, key, had.keys)
        }
        const from = browserOf(mine, memberId)
        this.raw.prepare(`DELETE FROM network_links WHERE member_id = ? AND browser = ?`).run(memberId, from)
        // Its apps cannot be given the new key: they have to be allowed again.
        this.raw.prepare(`UPDATE network_devices SET ring = '', sealed = zeroblob(0) WHERE member_id = ? AND ring = ? AND session LIKE 'app:%'`).run(memberId, from)
        this.moved.set(from, key)
        setTimeout(() => this.moved.delete(from), MOVED_MS).unref()
      }
      this.write(memberId, cookie, key, about, now)
      return left
    }).immediate()
  }

  // An app that may post on (apps/store.ts): `shared` is the key of the member's devices. False: they have it no more.
  add(memberId: string, cookie: string, shared: string, about: About, now: Date): boolean {
    if (!this.with(memberId, browserOf(shared, memberId))) return false
    this.write(memberId, cookie, shared, about, now)
    return true
  }

  // One device, whatever apps there are beside it.
  private alone(memberId: string, ring: string): boolean {
    return this.raw.prepare(`SELECT count(*) FROM network_devices WHERE member_id = ? AND ring = ? AND session NOT LIKE 'app:%'`).pluck().get(memberId, ring) === 1
  }

  private with(memberId: string, ring: string): number {
    return this.raw.prepare(`SELECT count(*) FROM network_devices WHERE member_id = ? AND ring = ?`).pluck().get(memberId, ring) as number
  }

  // The devices of rings that have nothing left keep their place in the list, without a key: one that is lost must
  // not get what is connected later, and can still be logged out.
  emptied(memberId: string): void {
    this.raw.prepare(`UPDATE network_devices SET ring = '', sealed = zeroblob(0) WHERE member_id = ? AND ring NOT IN (SELECT browser FROM network_links WHERE member_id = ?)`).run(memberId, memberId)
  }

  // Whether the login still is there: a device can be removed while it connects.
  loggedIn(session: string): boolean {
    return this.raw.prepare(`SELECT 1 FROM session WHERE id = ?`).get(session) !== undefined
  }

  // Takes the connections from a device and logs it out. Not the one that asks, nor its login. False: unknown. Connections that no
  // device can open any more go too.
  remove(memberId: string, id: string, cookie: string | null, session: string): boolean {
    if (cookie && browserOf(cookie, memberId) === id) return false
    return this.raw.transaction(() => {
      const row = this.row(memberId, id)
      if (!row) return false
      this.waiting.delete(memberId) // it may have asked for the code
      this.raw.prepare(`DELETE FROM network_devices WHERE member_id = ? AND browser = ?`).run(memberId, id)
      this.raw.prepare(`DELETE FROM session WHERE id = ? AND id <> ? AND userId = (SELECT auth_user_id FROM users WHERE id = ?)`).run(row.session, session, memberId)
      if (row.ring && !this.with(memberId, row.ring)) this.raw.prepare(`DELETE FROM network_links WHERE member_id = ? AND browser = ?`).run(memberId, row.ring)
      return true
    }).immediate()
  }
}
