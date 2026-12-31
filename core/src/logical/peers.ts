import { keptQuery, type ReadTx } from './database.ts'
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
const HOUR_MS = 3_600_000

// An answer counts for 24 hours. One from more than an hour ahead does not: the clock was
// wrong, and it would count for too long.
function counting(now: string): [from: string, to: string] {
  const t = Date.parse(now)
  return [new Date(t - 24 * HOUR_MS).toISOString(), new Date(t + HOUR_MS).toISOString()]
}

// Narrower than approvedInstancePrefixes' activeOnly, which lets quarantined sources and
// addresses other than a site-wide feed pass.
export function activePeers(tx: ReadTx, publicUrl: string | null): string[] {
  const urls = tx.prepare(
    `SELECT s.canonical_url FROM remote_sources_v2 s JOIN federation_relationships_v2 f ON f.source_id = s.id
     WHERE f.status = 'approved' AND s.governance = 'allowed' AND s.operation = 'enabled' ORDER BY s.canonical_url`,
  ).pluck().all() as string[]
  const own = publicUrl && pageKey(`${publicUrl}/users/rss.xml`)
  const origins = new Map<string, string>() // one a site, by https if it is connected twice
  for (const url of urls) {
    const key = pageKey(url)
    if (key === null || key === own) continue
    const { origin } = new URL(url)
    if (key !== pageKey(`${origin}/users/rss.xml`)) continue
    if (!origins.get(key)?.startsWith('https:')) origins.set(key, origin)
  }
  return [...origins.values()]
}

export function mutualPeers(tx: ReadTx, publicUrl: string | null, now: string): string[] {
  const confirmed = new Set(tx.prepare(`SELECT origin FROM peer_sites WHERE mutual_at BETWEEN ? AND ?`).pluck().all(...counting(now)))
  return activePeers(tx, publicUrl).filter((origin) => confirmed.has(origin))
}

// Up to 4 MB of JSON a site, so each list is parsed once per reading. Per database;
// mutualPeople drops those of sites that are no peers any more.
interface PeopleList { at: string; people: PeerPerson[]; byHandle: Map<string, PeerPerson> }
const parsed = new WeakMap<ReadTx, Map<string, PeopleList>>()

// The people of a connected site; undefined without a list that still counts.
export function peopleOf(tx: ReadTx, origin: string, now: string): PeopleList | undefined {
  const row = keptQuery(tx, `SELECT people_at AS at FROM peer_sites WHERE origin = ? AND people_at BETWEEN ? AND ?`).get(origin, ...counting(now)) as { at: string } | undefined
  if (!row) return undefined
  let lists = parsed.get(tx)
  if (!lists) parsed.set(tx, lists = new Map())
  const had = lists.get(origin)
  if (had?.at === row.at) return had
  const listed = JSON.parse(tx.prepare(`SELECT people FROM peer_sites WHERE origin = ?`).pluck().get(origin) as string) as ListedPerson[]
  const people = listed.map((p) => ({ ...p, origin }))
  const list = { at: row.at, people, byHandle: new Map(people.map((p) => [p.handle, p])) }
  lists.set(origin, list)
  return list
}

export function mutualPeople(tx: ReadTx, publicUrl: string | null, now: string): PeerPerson[] {
  const lists = new Map<string, PeopleList>()
  for (const origin of mutualPeers(tx, publicUrl, now)) {
    const list = peopleOf(tx, origin, now)
    if (list) lists.set(origin, list)
  }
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
