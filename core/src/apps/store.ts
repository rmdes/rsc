// The apps a member allowed to post or to read (plans 2026-12-31-apps, 2027-01-02-microsub). An app holds a random key, of which only a hash is
// stored. If it may post on to the member's networks, it is one of their devices (networks/devices.ts): the key
// they share is sealed with the app's own, so only the app can open it.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Devices } from '../networks/devices.ts'
import { browserOf } from '../networks/keys.ts'

// The names of the standards: of Micropub, then of Microsub.
export const RIGHTS = ['create', 'update', 'delete', 'media', 'read', 'follow', 'channels'] as const
export type Right = (typeof RIGHTS)[number]
export interface App { id: string; memberId: string; clientId: string; name: string; rights: Right[]; networks: boolean; addedAt: string; usedAt: string }

const NOTE_EVERY_MS = 60 * 60_000
const hash = (use: string, key: string): string => createHash('sha256').update(`${use} ${key}`).digest('base64url')
// What takes the place of a device's cookie. Not what is stored.
export const deviceKey = (key: string): string => hash('rsc app device', key)
export const sessionOf = (id: string): string => `app:${id}`

type Row = Omit<App, 'rights' | 'networks'> & { rights: string; device: string | null; networks: number }
const COLUMNS = `id, member_id AS memberId, client_id AS clientId, name, rights, device, added_at AS addedAt, used_at AS usedAt,
  EXISTS (SELECT 1 FROM network_devices d WHERE d.member_id = apps.member_id AND d.browser = apps.device AND d.ring <> '') AS networks`
// networks: only while it can open the connections. If they moved to another key, the member has to allow the app again.
const toApp = ({ rights, device: _, networks, ...r }: Row): App => ({ ...r, rights: rights.split(' ').filter(Boolean) as Right[], networks: networks === 1 })

export class Apps {
  private raw: Database.Database
  private devices: Devices

  constructor(raw: Database.Database, devices: Devices) {
    this.raw = raw
    this.devices = devices
  }

  // shared: the key of the member's devices, if the app may post on. Gives the app's key, which nobody can read again.
  add(a: { memberId: string; clientId: string; name: string; rights: Right[]; shared: string | null }, now = new Date()): string {
    const key = `rsc_app_${randomBytes(32).toString('base64url')}`, id = randomUUID(), at = now.toISOString()
    return this.raw.transaction(() => {
      const cookie = deviceKey(key)
      const joined = a.shared !== null && this.devices.add(a.memberId, cookie, a.shared, { name: a.name, session: sessionOf(id) }, now)
      this.raw.prepare(`INSERT INTO apps (id, member_id, key_hash, client_id, name, rights, device, added_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, a.memberId, hash('rsc app', key), a.clientId, a.name, a.rights.join(' '), joined ? browserOf(cookie, a.memberId) : null, at, at)
      return key
    }).immediate()
  }

  loggedIn(session: string): boolean {
    return this.devices.loggedIn(session)
  }

  byKey(key: string, now = new Date()): App | null {
    if (!/^rsc_app_[\w-]{43}$/.test(key)) return null
    const row = this.raw.prepare(`SELECT ${COLUMNS} FROM apps WHERE key_hash = ?`).get(hash('rsc app', key)) as Row | undefined
    if (!row) return null
    if (now.getTime() - Date.parse(row.usedAt) > NOTE_EVERY_MS) this.raw.prepare(`UPDATE apps SET used_at = ? WHERE id = ?`).run(now.toISOString(), row.id)
    return toApp(row)
  }

  list(memberId: string): App[] {
    return (this.raw.prepare(`SELECT ${COLUMNS} FROM apps WHERE member_id = ? ORDER BY used_at DESC, rowid DESC`).all(memberId) as Row[]).map(toApp)
  }

  remove(memberId: string, id: string): boolean {
    return this.raw.transaction(() => {
      const row = this.raw.prepare(`DELETE FROM apps WHERE member_id = ? AND id = ? RETURNING device`).get(memberId, id) as { device: string | null } | undefined
      if (row?.device) this.devices.remove(memberId, row.device, null, '')
      return row !== undefined
    }).immediate()
  }
}
