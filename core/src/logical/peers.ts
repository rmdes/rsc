import type { ReadTx } from './database.ts'
import { cardBio } from '../domain/profile.ts'
import { pageKey } from '../domain/same-page.ts'
import { personVisibleSql } from '../storage/person-visible.ts'

// People here, as this site tells other sites, and people on the RSC sites connected both
// ways (spec 2026-12-29-mentions, §3). domain/peer-people.ts fills peer_sites.

// The values of the hover card (web's u/[handle]/card.json).
export interface ListedPerson { handle: string; displayName: string; avatar: string | null; bio: string; link: string | null; verified: boolean; place: string }
export interface PeerPerson extends ListedPerson { origin: string } // 'https://rsc.example'

export const MAX_PEOPLE = 5000
const MAX_LIST_BYTES = 4_000_000
const DAY_MS = 86_400_000

// A site whose last good answer is older no longer counts.
export const mutualSince = (now: string): string => new Date(Date.parse(now) - DAY_MS).toISOString()

// Narrower than approvedInstancePrefixes' activeOnly, which lets quarantined sources and
// addresses other than a site-wide feed pass.
export function activePeers(tx: ReadTx, publicUrl: string | null): string[] {
  const urls = tx.prepare(
    `SELECT s.canonical_url FROM remote_sources_v2 s JOIN federation_relationships_v2 f ON f.source_id = s.id
     WHERE f.status = 'approved' AND s.governance = 'allowed' AND s.operation = 'enabled' ORDER BY s.canonical_url`,
  ).pluck().all() as string[]
  const own = publicUrl && pageKey(`${publicUrl}/users/rss.xml`)
  const origins = urls.flatMap((url) => {
    const key = pageKey(url)
    if (key === null || key === own) return []
    const { origin } = new URL(url)
    return key === pageKey(`${origin}/users/rss.xml`) ? [origin] : []
  })
  return [...new Set(origins)]
}

export function mutualPeers(tx: ReadTx, publicUrl: string | null, now: string): string[] {
  const confirmed = new Set(tx.prepare(`SELECT origin FROM peer_sites WHERE mutual_at >= ?`).pluck().all(mutualSince(now)))
  return activePeers(tx, publicUrl).filter((origin) => confirmed.has(origin))
}

// Up to 4 MB of JSON a site, so each list is parsed once per reading. Per database, and
// only for the peers of the last call.
const parsed = new WeakMap<ReadTx, Map<string, { at: string; people: PeerPerson[] }>>()

export function mutualPeople(tx: ReadTx, publicUrl: string | null, now: string): PeerPerson[] {
  const had = parsed.get(tx)
  const lists = new Map(mutualPeers(tx, publicUrl, now).map((origin) => {
    const at = tx.prepare(`SELECT mutual_at FROM peer_sites WHERE origin = ?`).pluck().get(origin) as string
    const known = had?.get(origin)
    if (known?.at === at) return [origin, known]
    const people = JSON.parse(tx.prepare(`SELECT people FROM peer_sites WHERE origin = ?`).pluck().get(origin) as string) as ListedPerson[]
    return [origin, { at, people: people.map((p) => ({ ...p, origin })) }]
  }))
  parsed.set(tx, lists)
  return [...lists.values()].flatMap((l) => l.people)
}

// Anyone may read this list. Only accounts someone registered (NULL is from before guests
// existed) and whom everyone may see; a row without a login is no member. Deleting or
// banning removes the row itself.
export function peoplePublic(tx: ReadTx): ListedPerson[] {
  const rows = tx.prepare(
    `SELECT u.handle, u.display_name AS displayName, p.picture_version AS avatar, coalesce(p.bio, '') AS bio,
       l.url AS link, l.verified_at IS NOT NULL AS verified, coalesce(p.place, '') AS place
     FROM users u JOIN user a ON a.id = u.auth_user_id
     LEFT JOIN profiles p ON p.user_id = u.id
     LEFT JOIN profile_links l ON l.rowid = (
       SELECT rowid FROM profile_links WHERE user_id = u.id ORDER BY verified_at IS NULL, position LIMIT 1)
     WHERE u.kind = 'local' AND a.isAnonymous IS NOT 1 AND ${personVisibleSql('u')}
     ORDER BY u.handle LIMIT ${MAX_PEOPLE}`,
  ).iterate() as IterableIterator<Omit<ListedPerson, 'verified'> & { verified: 0 | 1 }>
  const people: ListedPerson[] = []
  let bytes = '{"people":[]}'.length
  for (const row of rows) {
    const person = { ...row, bio: cardBio(row.bio), verified: row.verified === 1 }
    bytes += Buffer.byteLength(JSON.stringify(person)) + 1
    if (bytes > MAX_LIST_BYTES) break
    people.push(person)
  }
  return people
}
