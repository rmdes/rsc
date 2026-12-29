import { test, expect, vi, afterEach } from 'vitest'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { activePeers, mutualPeers, mutualPeople } from '../src/logical/peers.ts'
import { createPeerReader } from '../src/domain/peer-people.ts'
import { createSourcePlane } from '../src/domain/source-service.ts'

const PUB = 'https://here.test'
const PEER = 'https://peer.test'
const T = '2026-12-29T00:00:00.000Z'
const later = (hours: number) => new Date(Date.parse(T) + hours * 3_600_000).toISOString()
const cat = { handle: 'cat', displayName: 'Cat', avatar: '0123456789abcdef', bio: 'hi', link: 'https://cat.test/', verified: true, place: 'Ghent' }

type Answer = () => Response | Promise<Response>
const json = (v: unknown, status = 200): Answer => () => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
const listing = (...feeds: string[]) => json({ peers: feeds.map((feedUrl) => ({ handle: 'x', displayName: 'x', feedUrl })) })
const LISTED = listing('https://other.test/users/rss.xml', 'http://www.here.test/users/rss.xml/')

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

async function setup(...origins: string[]) {
  const repo = await createSqliteRepository(':memory:')
  const { raw } = repo
  const db = createDatabaseContext(raw)
  const addPeer = (url: string) => {
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, T)
    raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(url, T, T)
  }
  for (const o of origins) addPeer(`${o}/users/rss.xml`)
  const clock = { now: T }
  const routes: Record<string, Answer> = {}
  const fetchFn = vi.fn(async (u: string | URL | Request) => (routes[String(u)] ?? json({}, 404))())
  const reader = createPeerReader({
    db, publicUrl: PUB, isTombstoned: () => false, now: () => clock.now, fetchFn: fetchFn as unknown as typeof fetch,
    lookupFn: async (h) => [{ address: h === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }],
  })
  const site = (origin: string, peers: Answer | undefined, people?: Answer) => {
    if (peers) routes[`${origin}/api/v1/peers`] = peers
    if (people) routes[`${origin}/api/v1/people`] = people
  }
  return {
    repo, raw, db, clock, reader, site, addPeer,
    asked: () => fetchFn.mock.calls.map((c) => String(c[0])),
    people: () => mutualPeople(raw, PUB, clock.now).map((p) => `${p.handle}@${new URL(p.origin).host}`),
    peers: () => mutualPeers(raw, PUB, clock.now),
    rows: () => raw.prepare('SELECT origin FROM peer_sites ORDER BY origin').pluck().all(),
  }
}
async function mutual() {
  const t = await setup(PEER)
  t.site(PEER, LISTED, json({ people: [cat] }))
  await t.reader.readAll()
  expect(t.people()).toEqual(['cat@peer.test'])
  return t
}

test('a site that lists this one gives its people', async () => {
  const t = await mutual()
  expect(mutualPeople(t.raw, PUB, T)).toEqual([{ ...cat, origin: PEER }])
  expect(t.peers()).toEqual([PEER])
  expect(t.asked()).toEqual([`${PEER}/api/v1/peers`, `${PEER}/api/v1/people`])
  t.clock.now = later(1)
  t.site(PEER, LISTED, json({ people: [{ ...cat, handle: 'dog' }] }))
  await t.reader.readAll()
  expect(t.people()).toEqual(['dog@peer.test'])
})

test.each<[string, Answer]>([['a list without us', listing('https://other.test/users/rss.xml')], ['an empty list', listing()], ['404', json({}, 404)]])(
  '%s ends it at once, and its people are not asked for', async (_n, answer) => {
    const t = await mutual()
    t.site(PEER, answer)
    await t.reader.readAll()
    expect([t.people(), t.peers(), t.asked().length]).toEqual([[], [], 3])
  })

const BAD: [string, Answer][] = [
  ['500', json({ peers: [], people: [] }, 500)],
  ['a failed connection', () => { throw new Error('ECONNRESET') }],
  ['HTML', () => new Response('<!doctype html><p>hello')],
  ['JSON of another shape', json({ status: 'maintenance' })],
  ['null', json(null)],
  ['more than 5 MB', json({ peers: [], people: [], pad: 'x'.repeat(5 * 1024 * 1024) })],
  ['a redirect to another host', () => new Response(null, { status: 302, headers: { location: 'https://evil.test/api' } })],
  ['a redirect to a private address', () => new Response(null, { status: 302, headers: { location: 'https://inside.test/api' } })],
  ['a redirect to http', () => new Response(null, { status: 302, headers: { location: 'http://peer.test/api' } })],
]
test.each(BAD)('%s from /peers keeps the old list, for 24 hours', async (_n, answer) => {
  const t = await mutual()
  t.site(PEER, answer)
  t.clock.now = later(23)
  await t.reader.readAll()
  expect(t.people()).toEqual(['cat@peer.test'])
  t.clock.now = later(25)
  await t.reader.readAll()
  expect([t.people(), t.peers()]).toEqual([[], []])
  expect(t.asked().every((u) => u.startsWith(`${PEER}/`))).toBe(true)
})
test.each(BAD)('%s from /people keeps the old list, for 24 hours; the site stays mutual', async (_n, answer) => {
  const t = await mutual()
  t.site(PEER, LISTED, answer)
  t.clock.now = later(23)
  await t.reader.readAll()
  expect(t.people()).toEqual(['cat@peer.test'])
  t.clock.now = later(25)
  await t.reader.readAll()
  expect([t.people(), t.peers()]).toEqual([[], [PEER]])
})

test('a site too old to have a list is mutual without people', async () => {
  const t = await mutual()
  t.site(PEER, LISTED, json({}, 404))
  t.clock.now = later(1)
  await t.reader.readAll()
  expect([t.people(), t.peers()]).toEqual([[], [PEER]])
})

test('no answer within 10 seconds keeps the old list, and the next site is read', async () => {
  const t = await mutual()
  t.addPeer('https://second.test/users/rss.xml')
  t.site('https://second.test', LISTED, json({ people: [cat] }))
  t.site(PEER, () => new Promise<Response>(() => {}))
  vi.useFakeTimers()
  const run = t.reader.readAll()
  await vi.advanceTimersByTimeAsync(10_001)
  await run
  expect(t.people().sort()).toEqual(['cat@peer.test', 'cat@second.test'])
})

test('a site at a private address is never asked', async () => {
  const t = await setup('https://inside.test')
  await t.reader.readAll()
  expect(t.asked()).toEqual([])
})

test('only connected RSC sites, and not this one', async () => {
  const t = await setup(PEER, 'https://www.here.test')
  t.addPeer('https://chat.test/feed.xml')
  t.addPeer('https://sub.test/rsc/users/rss.xml')
  expect(activePeers(t.raw, PUB)).toEqual([PEER])
  await t.reader.readAll()
  expect(t.asked()).toEqual([`${PEER}/api/v1/peers`])
})

test.each([
  ['blocked', `UPDATE remote_sources_v2 SET governance = 'blocked'`],
  ['quarantined', `UPDATE remote_sources_v2 SET governance = 'quarantined'`],
  ['paused', `UPDATE remote_sources_v2 SET operation = 'paused'`],
  ['pending', `UPDATE federation_relationships_v2 SET status = 'pending'`],
  ['disconnected', `DELETE FROM federation_relationships_v2`],
  ['deleted', `DELETE FROM remote_sources_v2`],
])('%s: its people are gone at once, their row with the next reading', async (_n, sql) => {
  const t = await mutual()
  t.raw.prepare(sql).run()
  expect([t.people(), t.peers(), t.rows()]).toEqual([[], [], [PEER]])
  await t.reader.readAll()
  expect(t.rows()).toEqual([])
})

test('what a site says about people is checked; who fails is left out', async () => {
  const t = await mutual()
  const bad = [
    null, 7, 'x', [], {},
    { ...cat, handle: 'Bad Handle' }, { ...cat, handle: 'UP' }, { ...cat, handle: 'a\n' }, { ...cat, handle: 'x'.repeat(65) }, { ...cat, handle: 7 },
    { ...cat, handle: 'n1', displayName: '\u202E\u200B' }, { ...cat, handle: 'n2', displayName: 'x'.repeat(101) }, { ...cat, handle: 'n3', displayName: null },
    { ...cat, handle: 'l1', link: 'javascript:alert(1)' }, { ...cat, handle: 'l2', link: 'https://u:p@cat.test/' }, { ...cat, handle: 'l3', link: { a: 1 } },
    { ...cat, handle: 'b1', bio: 'x'.repeat(3000) }, { ...cat, handle: 'b2', bio: 'a\u202Eb' }, { ...cat, handle: 'b3', bio: undefined },
    { ...cat, handle: 'p1', place: 'x'.repeat(101) }, { ...cat, handle: 'p2', place: 7 },
    { ...cat, handle: 'a1', avatar: '../../x' }, { ...cat, handle: 'a2', avatar: 1234567890123456 }, { ...cat, handle: 'a3', avatar: '0123456789abcdef\n' },
  ]
  t.site(PEER, LISTED, json({ people: [
    ...bad,
    { ...cat, displayName: ' C\u202Eat ', bio: `a \n b ${'x'.repeat(400)}`, email: 'cat@mail.test', verified: 'yes' },
    { ...cat, displayName: 'a second cat' },
    { ...cat, handle: 'dog', avatar: null, link: null },
  ] }))
  t.clock.now = later(1)
  await t.reader.readAll()
  const [first, second, ...rest] = mutualPeople(t.raw, PUB, t.clock.now)
  expect(first).toEqual({ ...cat, origin: PEER, displayName: 'Cat', bio: expect.stringMatching(/^a b x+…$/), verified: false })
  expect([...first.bio].length).toBeLessThanOrEqual(150)
  expect(second).toEqual({ ...cat, origin: PEER, handle: 'dog', avatar: null, link: null, verified: false })
  expect(rest).toEqual([])
})

test('at most 5,000 people of a site', async () => {
  const t = await mutual()
  t.site(PEER, LISTED, json({ people: Array.from({ length: 5001 }, (_, i) => ({ ...cat, handle: `p${i}` })) }))
  t.clock.now = later(1)
  await t.reader.readAll()
  expect(t.people()).toHaveLength(5000)
})

test('a site connected during a reading is read right after it', async () => {
  const t = await setup(PEER)
  let release = () => {}
  t.site(PEER, () => new Promise((r) => { release = () => r(new Response('{}')) }))
  t.site('https://second.test', LISTED, json({ people: [cat] }))
  const run = t.reader.readAll()
  await vi.waitFor(() => expect(t.asked()).toHaveLength(1))
  t.addPeer('https://second.test/users/rss.xml')
  const second = t.reader.readAll()
  t.site(PEER, json({}, 404))
  release()
  await Promise.all([run, second])
  expect(t.people()).toEqual(['cat@second.test'])
})

test('connecting a site, or approving one that waits, tells the reader', async () => {
  const { repo, db, raw } = await setup()
  const onConnected = vi.fn()
  const { service } = createSourcePlane(repo, PUB, createLogicalStore(db), onConnected)
  const by = { category: 'operator_policy' as const, note: null, actorId: 'a', actorKind: 'administrator' as const }
  const url = `${PEER}/users/rss.xml`
  const made = await service.establishFederation({ ...by, url, attributionMode: 'aggregate', commandId: '1' })
  expect([made.kind, onConnected.mock.calls.length]).toEqual(['established', 1])
  expect((await service.establishFederation({ ...by, url, attributionMode: 'aggregate', commandId: '2' })).kind).toBe('exists')
  const sourceId = raw.prepare('SELECT id FROM remote_sources_v2').pluck().get() as string
  expect((await service.transition({ ...by, sourceId, action: 'pause', commandId: '3' })).kind).toBe('applied')
  expect(onConnected).toHaveBeenCalledTimes(1)
  raw.prepare(`UPDATE federation_relationships_v2 SET status = 'pending'`).run()
  expect((await service.transition({ ...by, sourceId, action: 'approve', commandId: '4' })).kind).toBe('applied')
  expect(onConnected).toHaveBeenCalledTimes(2)
})
