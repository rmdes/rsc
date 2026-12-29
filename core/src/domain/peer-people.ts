import { fetchBounded, raceDeadline, readCappedBody, type FetchCtx } from '../logical/acquisition.ts'
import type { DatabaseContext } from '../logical/database.ts'
import { activePeers, MAX_PEOPLE, type ListedPerson } from '../logical/peers.ts'
import { cardBio, MAX_NAME, UNSEEN, validateProfile } from './profile.ts'
import type { LookupFn } from './push-guard.ts'
import { pageKey } from './same-page.ts'
import { HANDLE_RE } from './service.ts'

const HEADERS = { 'user-agent': 'RSC/0.1 (+https://github.com/rmdes/rsc)', accept: 'application/json' }
const DEADLINE_MS = 10_000
const UNSEEN_ALL = new RegExp(UNSEEN, 'g')
// Parsing a long host of other characters takes time that grows with its square and would
// block the process. RSC sends addresses in this form.
const SHORT_ASCII = /^[\x21-\x7e]{1,2048}$/
const parseable = (v: unknown): v is string => typeof v === 'string' && SHORT_ASCII.test(v)

// One person as another site describes them, or null. Their own site saved bio, place and
// link through validateProfile too, so an honest one passes.
function checked(raw: unknown): ListedPerson | null {
  if (typeof raw !== 'object' || raw === null) return null
  const p = raw as Record<string, unknown>
  if (typeof p.handle !== 'string' || !HANDLE_RE.test(p.handle) || typeof p.displayName !== 'string') return null
  const displayName = p.displayName.replace(UNSEEN_ALL, '').trim()
  // Something to see besides the two joiners UNSEEN leaves.
  if (displayName.length > MAX_NAME || !/[^\s\u200C\u200D]/.test(displayName)) return null
  if (p.avatar !== null && !(typeof p.avatar === 'string' && /^[0-9a-f]{16}$/.test(p.avatar))) return null
  if (p.link !== null && !parseable(p.link)) return null
  const v = validateProfile({ bio: p.bio, role: '', pronouns: '', place: p.place, links: p.link === null ? [] : [p.link] }, null)
  if ('error' in v) return null
  const link = v.ok.links[0] ?? null
  return { handle: p.handle, displayName, avatar: p.avatar, bio: cardBio(v.ok.bio), link, verified: link !== null && p.verified === true, place: v.ok.place }
}

// Null: not a list of people. One entry a handle, or a name could mean two people.
function peopleIn(json: unknown): ListedPerson[] | null {
  const list = (json as { people?: unknown } | null)?.people
  if (!Array.isArray(list)) return null
  const people = new Map<string, ListedPerson>()
  for (const raw of list.slice(0, MAX_PEOPLE)) {
    const p = checked(raw)
    if (p && !people.has(p.handle)) people.set(p.handle, p)
  }
  return [...people.values()]
}

// Reads who is on the RSC sites this one is connected with, if they list this one too.
export function createPeerReader({ db, publicUrl, isTombstoned, fetchFn = fetch, lookupFn, now = () => new Date().toISOString() }: {
  db: DatabaseContext
  publicUrl: string | null
  isTombstoned: (url: string) => boolean
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  now?: () => string
}): { readAll(): Promise<void> } {
  const own = pageKey(`${publicUrl}/users/rss.xml`)

  // Null: no usable answer, which says nothing about the site.
  async function ask(origin: string, path: string): Promise<{ json: unknown } | 'missing' | null> {
    const { host } = new URL(origin)
    // Aborted on every way out, so an unread response does not keep its connection open.
    const done = new AbortController()
    const ctx: FetchCtx = {
      fetchFn, lookupFn, isTombstoned, signal: AbortSignal.any([done.signal, AbortSignal.timeout(DEADLINE_MS)]), headers: HEADERS,
      sourceId: 'peer-people', ownedAliases: new Set(), validators: null, httpsOnly: origin.startsWith('https:'),
      // Asked before every request: a redirect to another host is not followed.
      aliasOwner: (url) => (new URL(url).host === host ? null : 'elsewhere'),
    }
    async function load() {
      const result = await fetchBounded(origin + path, ctx)
      if (result.kind !== 'response') return null
      if (result.res.status === 404) return 'missing'
      if (result.res.status !== 200) return null
      const { body } = await readCappedBody(result.res)
      return body === null ? null : { json: JSON.parse(body) as unknown }
    }
    // The signal stops the request; the race also covers a DNS lookup, which has no signal.
    return raceDeadline(load(), DEADLINE_MS).catch(() => null).finally(() => done.abort())
  }

  async function read(origin: string): Promise<void> {
    const peers = await ask(origin, '/api/v1/peers')
    if (peers === null) return
    const list = peers === 'missing' ? [] : (peers.json as { peers?: unknown } | null)?.peers
    if (!Array.isArray(list)) return
    if (!list.some((p) => parseable(p?.feedUrl) && pageKey(p.feedUrl) === own)) {
      db.write((tx) => tx.prepare(`DELETE FROM peer_sites WHERE origin = ?`).run(origin))
      return
    }
    db.write((tx) => tx.prepare(
      `INSERT INTO peer_sites (origin, mutual_at) VALUES (?, ?) ON CONFLICT (origin) DO UPDATE SET mutual_at = excluded.mutual_at`,
    ).run(origin, now()))
    const answer = await ask(origin, '/api/v1/people')
    const people = answer === 'missing' ? [] : answer && peopleIn(answer.json) // 404: an RSC from before the list
    if (people) db.write((tx) => tx.prepare(`UPDATE peer_sites SET people = ?, people_at = ? WHERE origin = ?`).run(JSON.stringify(people), now(), origin))
  }

  async function readOnce(): Promise<void> {
    const origins = db.read((tx) => activePeers(tx, publicUrl))
    db.write((tx) => tx.prepare(`DELETE FROM peer_sites WHERE origin NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(origins)))
    for (const origin of origins) {
      try {
        // It may have been blocked or disconnected since.
        if (!db.read((tx) => activePeers(tx, publicUrl)).includes(origin)) continue
        await read(origin)
      } catch (err) {
        console.error(`people of ${origin} failed:`, err instanceof Error ? err.message : err)
      }
    }
  }

  // Asked while reading, it reads once more after: a site may have been connected meanwhile.
  let running: Promise<void> | null = null
  let again = false
  async function untilDone(): Promise<void> {
    do {
      again = false
      await readOnce()
    } while (again)
  }
  return {
    async readAll() {
      if (publicUrl === null) return
      if (running) again = true
      else running = untilDone().finally(() => { running = null })
      return running
    },
  }
}
