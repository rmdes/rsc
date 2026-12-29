import { test, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { makeTestApp } from './approval-helper.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createAcquisition, failAcquisition } from '../src/logical/acquisition.ts'
import { resolveVerificationBatch } from '../src/logical/verification.ts'

type T = Awaited<ReturnType<typeof makeTestApp>>
const NOW = '2026-12-28T12:00:00.000Z'
const lookupFn = async () => [{ address: '93.184.216.34', family: 4 }]
const RIVER = 'https://river.test/users/rss.xml'
const feedXml = (guids: string[], title = 'Pills') =>
  `<rss version="2.0"><channel><title>${title}</title>${guids.map((g) => `<item><guid isPermaLink="true">https://x.test/${g}</guid><title>${g}</title><description>body ${g}</description></item>`).join('')}</channel></rss>`

function source(t: T, url: string, o: { provenance?: string; governance?: string; operation?: string; federation?: 'approved' | 'pending'; overridden?: 0 | 1 } = {}): string {
  const id = randomUUID()
  t.repo.raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, admin_retained, overridden, created_at) VALUES (?, ?, 'single_publisher', ?, ?, ?, 0, ?, ?)`,
  ).run(id, url, o.operation ?? 'enabled', o.governance ?? 'allowed', o.provenance ?? 'user_subscription', o.overridden ?? 0, NOW)
  if (o.federation) t.repo.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(id, o.federation, NOW, NOW)
  return id
}
const author = (t: T, url: string, o: Parameters<typeof source>[2] = {}) => source(t, url, { provenance: 'origin_verification', ...o })
const follow = (t: T, ownerId: string, sourceId: string, state = 'active', at = NOW) =>
  t.repo.raw.prepare(`INSERT INTO source_subscriptions_v2 (id, owner_id, source_id, state, created_at) VALUES (?, ?, ?, ?, ?)`).run(randomUUID(), ownerId, sourceId, state, at)
async function poll(t: T, id: string, xml: string) {
  const acq = createAcquisition({ db: t.db, lookupFn, fetchFn: async () => new Response(xml, { headers: { 'content-type': 'application/rss+xml' } }) })
  await acq.acquireSource(id, { kind: 'scheduled' })
  await drainReconciliation({ store: t.store, now: () => new Date().toISOString() })
}
const exists = (t: T, id: string) => t.repo.raw.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(id) !== undefined
const governance = (t: T, id: string) => t.repo.raw.prepare(`SELECT governance FROM remote_sources_v2 WHERE id = ?`).pluck().get(id)
async function setup() {
  const t = await makeTestApp()
  const admin = await t.admin()
  const adminId = (await t.me(admin)).user.id
  const act = async (id: string, action: string) => {
    const res = await t.send('POST', `/admin/sources/${id}/${action}`, admin, { commandId: randomUUID(), category: 'operator_policy' })
    expect(res.status, action).toBe(200)
  }
  const del = (id: string, block = false, commandId: string = randomUUID()) => t.send('POST', `/admin/sources/${id}/delete`, admin, { commandId, block })
  const list = async (filter: string) => ((await (await t.send('GET', `/admin/sources?filter=${filter}`, admin)).json()) as { items: { source: { id: string }; status: string; name: string }[] }).items
  const detail = async (id: string) => (await (await t.send('GET', `/admin/sources/${id}`, admin)).json()) as { group: string; status: string; deletePreview: object | null }
  return { t, admin, adminId, act, del, list, detail }
}

test('every source is in exactly one group', async () => {
  const { t, act, list, detail } = await setup()
  const converted = source(t, 'https://old.test/rss.xml', { provenance: 'migration', federation: 'approved' })
  const ids = {
    connected: source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' }),
    pending: source(t, 'https://pending.test/rss.xml', { provenance: 'migration', governance: 'quarantined', federation: 'pending' }),
    ownInstance: author(t, 'https://river.test/users/self/feed.xml', { federation: 'approved' }),
    converted,
  }
  const authors = [author(t, 'https://river.test/users/mara/feed.xml'), author(t, 'https://old.test/users/joel/feed.xml')]
  const feeds = [source(t, 'https://blog.test/feed.xml'), author(t, 'https://gone.test/users/ada/feed.xml'), source(t, 'https://river.test/podcast.xml')]
  await act(converted, 'revoke')
  expect((await list('instance')).map((s) => s.source.id).sort()).toEqual(Object.values(ids).sort())
  expect((await list('feed')).map((s) => s.source.id).sort()).toEqual([...feeds].sort())
  for (const id of authors) expect((await detail(id)).group).toBe('author')
  expect((await detail(converted)).status).toBe('revoked')
  expect((await detail(ids.pending)).status).toBe('pending')
})

test('a feed is deleted from any state, with its posts and followers, and can be added again', async () => {
  const { t, adminId, act, del, detail } = await setup()
  const states: ((id: string) => Promise<void>)[] = [
    async () => {}, (id) => act(id, 'pause'), (id) => act(id, 'quarantine'), (id) => act(id, 'block'),
    async (id) => { await act(id, 'quarantine'); await act(id, 'block') },
  ]
  for (const [i, prepare] of states.entries()) {
    const id = source(t, `https://feed${i}.test/rss.xml`)
    follow(t, adminId, id)
    await poll(t, id, feedXml([`a${i}`, `b${i}`]))
    expect((await detail(id)).deletePreview).toEqual({ posts: 2, followers: 1, authors: 0, keptAuthors: 0, ifBlocked: { posts: 2, followers: 1, authors: 0, keptAuthors: 0 } })
    await prepare(id)
    const res = await del(id)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ kind: 'deleted', canonicalUrl: `https://feed${i}.test/rss.xml`, posts: 2 })
    expect(exists(t, id)).toBe(false)
  }
  expect(t.repo.raw.prepare(`SELECT count(*) FROM logical_items_v2 WHERE origin = 'remote'`).pluck().get()).toBe(0)
  expect(t.store.isTombstoned('https://feed0.test/rss.xml')).toBe(false)
  expect(t.repo.raw.pragma('foreign_key_check')).toEqual([])
})

test('a post another feed of its site also carries survives, and is not counted', async () => {
  const { t, adminId, del, detail } = await setup()
  const [a, b] = [source(t, 'https://x.test/users/ann/feed.xml'), source(t, 'https://x.test/users/bob/feed.xml')]
  for (const id of [a, b]) { follow(t, adminId, id); await poll(t, id, feedXml(['shared'])) }
  expect((await detail(a)).deletePreview).toMatchObject({ posts: 0 })
  await del(a)
  expect(await (await t.app.request('/timeline')).text()).toContain('body shared')
})

test('repeating a delete replays it; the same id for another delete is refused', async () => {
  const { t, del } = await setup()
  const [a, b] = [source(t, 'https://x.test/users/ann/feed.xml'), source(t, 'https://x.test/users/bob/feed.xml')]
  const first = await (await del(a, false, 'once')).json()
  expect(await (await del(a, false, 'once')).json()).toEqual(first)
  expect((await del(b, false, 'once')).status).toBe(409)
  expect(exists(t, b)).toBe(true)
  expect((await del('nope')).status).toBe(404)
})

test('an instance takes its authors, keeps the followed ones, and blocking takes all', async () => {
  for (const block of [false, true]) {
    const { t, adminId, del, detail } = await setup()
    const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
    const mara = author(t, 'https://river.test/users/mara/feed.xml')
    const joel = author(t, 'https://river.test/users/joel/feed.xml')
    follow(t, adminId, mara)
    expect((await detail(river)).deletePreview).toMatchObject({ authors: 1, keptAuthors: 1 })
    expect((await detail(joel)).deletePreview).toBeNull()
    expect((await del(joel)).status).toBe(409)
    expect((await del(river, block)).status).toBe(200)
    expect([river, joel, mara].map((id) => exists(t, id))).toEqual([false, false, !block])
    if (!block) expect((await detail(mara)).group).toBe('feed')
    for (const url of [RIVER, 'https://river.test/users/mara/feed.xml', 'https://river.test/users/joel/feed.xml']) expect(t.store.isTombstoned(url)).toBe(block)
  }
})

test('a second instance on the same host keeps its authors', async () => {
  const { t, del } = await setup()
  const one = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
  source(t, 'https://river.test/other.xml', { provenance: 'admin_federation', federation: 'approved' })
  const mara = author(t, 'https://river.test/users/mara/feed.xml')
  await del(one, true)
  expect(exists(t, mara)).toBe(true)
})

test('a failure part-way leaves everything in place', async () => {
  const { t, del } = await setup()
  const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
  const mara = author(t, 'https://river.test/users/mara/feed.xml')
  t.repo.raw.exec(`CREATE TRIGGER boom BEFORE DELETE ON remote_sources_v2 WHEN old.id = '${river}' BEGIN SELECT RAISE(ABORT, 'boom'); END`)
  expect((await del(river, true)).status).toBe(500)
  expect([river, mara].map((id) => exists(t, id))).toEqual([true, true])
  expect(t.store.isTombstoned(RIVER)).toBe(false)
})

test('Unblock is one step and wakes waiting followers', async () => {
  const { t, adminId, act } = await setup()
  const id = source(t, 'https://blog.test/feed.xml', { governance: 'quarantined' })
  follow(t, adminId, id, 'pending')
  await act(id, 'block'); await act(id, 'unblock')
  expect(governance(t, id)).toBe('allowed')
  expect(t.repo.raw.prepare(`SELECT state FROM source_subscriptions_v2 WHERE source_id = ?`).pluck().get(id)).toBe('active')
})

test('Block, Revoke, Unblock, Reconnect brings the authors back, except one judged by itself', async () => {
  const { t, admin, act } = await setup()
  const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
  const mara = author(t, 'https://river.test/users/mara/feed.xml')
  const joel = author(t, 'https://river.test/users/joel/feed.xml')
  await act(joel, 'quarantine')
  await act(river, 'block')
  expect([mara, joel].map((id) => governance(t, id))).toEqual(['blocked', 'blocked'])
  await act(river, 'revoke'); await act(river, 'unblock')
  const res = await t.send('POST', '/admin/sources', admin, { url: RIVER, attributionMode: 'aggregate', category: 'operator_policy', commandId: randomUUID() })
  expect(res.status).toBe(201)
  expect([river, mara, joel].map((id) => governance(t, id))).toEqual(['allowed', 'allowed', 'quarantined'])
})

test('deleting a feed while it is being fetched breaks nothing and does not bring it back', async () => {
  const { t, adminId, del } = await setup()
  for (const [i, body] of [feedXml(['late']), 'not a feed'].entries()) {
    const [id, other] = [source(t, `https://slow${i}.test/rss.xml`), source(t, `https://other${i}.test/rss.xml`)]
    follow(t, adminId, id); follow(t, adminId, other)
    const fetchFn = (async (url: string | URL | Request) => {
      if (String(url).includes('slow')) await del(id)
      return new Response(String(url).includes('slow') ? body : feedXml([`ok${i}`]), { headers: { 'content-type': 'application/rss+xml' } })
    }) as typeof fetch
    const run = await createAcquisition({ db: t.db, lookupFn, fetchFn }).acquireSource(id, { kind: 'scheduled' })
    expect('kind' in run).toBe(false)
    t.store.recordHealth({ sourceId: id, outcome: 'operational_failure', now: NOW })
    expect(exists(t, id)).toBe(false)
  }
  t.db.write((tx) => failAcquisition(tx, { runId: 'gone', sourceId: 'gone', now: NOW, outcome: 'operational_failure', category: 'feed_parse', diagnostic: null, findings: [{ kind: 'parser_item_error', evidenceJson: '{}' }] }))
  expect(t.repo.raw.pragma('foreign_key_check')).toEqual([])
})

test('a blocked author feed is not created again by a reused verification response', async () => {
  const { t, adminId } = await setup()
  const relay = source(t, 'https://relay.test/rss.xml')
  follow(t, adminId, relay)
  await poll(t, relay, feedXml(['p1']))
  const raw = t.repo.raw
  const item = raw.prepare(`SELECT id FROM logical_items_v2`).pluck().get() as string
  const permalink = raw.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND logical_item_id = ?`).pluck().get(item) as string
  const url = 'https://river.test/users/mara/feed.xml'
  raw.prepare(`INSERT INTO verification_checks_v2 (id, logical_item_id, source_id, publisher_feed_url, batch_key, state, created_at) VALUES ('c', ?, ?, ?, ?, 'pending', ?)`).run(item, relay, url, url, NOW)
  raw.prepare(`INSERT INTO reconciliation_jobs_v2 (id, kind, verification_batch_key, status, attempts, next_attempt_at, created_at) VALUES ('j', 'verification', ?, 'processing', 0, ?, ?)`).run(url, NOW, NOW)
  raw.prepare(`INSERT INTO blocked_source_tombstones_v2 (id, canonical_url, action, category, created_at, updated_at) VALUES ('t', ?, 'purge', 'operator_policy', ?, ?)`).run(url, NOW, NOW)
  t.db.write((tx) => resolveVerificationBatch(tx, { claim: { kind: 'verification', jobId: 'j', batchKey: url }, now: NOW,
    outcome: { kind: 'fetched', parsedItems: [{ normalizedPermalink: permalink, opaqueId: null }], publisherRedirect: null, redirects: [] } } as never))
  expect(raw.prepare(`SELECT count(*) FROM remote_sources_v2 WHERE canonical_url = ?`).pluck().get(url)).toBe(0)
  expect(raw.prepare(`SELECT status FROM reconciliation_jobs_v2 WHERE id = 'j'`).pluck().get()).toBe('reconciled')
})

test('deleting a person takes their own feeds; ticked, also the shared ones, never an instance', async () => {
  for (const ticked of [false, true]) {
    const { t, admin, adminId } = await setup()
    const spammer = (await t.me(await t.register('spam@x.test'))).user.id
    const [own, shared, joined] = ['own', 'shared', 'joined'].map((n) => source(t, `https://${n}.test/rss.xml`))
    const river = source(t, RIVER, { provenance: 'user_subscription', federation: 'approved' })
    for (const id of [own, shared, river]) follow(t, spammer, id, 'active', '2026-12-01T00:00:00.000Z')
    follow(t, adminId, joined, 'active', '2026-12-01T00:00:00.000Z'); follow(t, spammer, joined)
    follow(t, adminId, shared)
    const d = (await (await t.send('GET', `/admin/people/${spammer}`, admin)).json()) as { feedsGone: number; otherFeeds: { id: string; followers: number }[] }
    expect(d).toMatchObject({ email: 'spam@x.test', feedsGone: 1, otherFeeds: [{ id: shared, followers: 2 }] })
    expect((await t.send('DELETE', `/admin/people/${spammer}${ticked ? '?feeds=1' : ''}`, admin)).status).toBe(200)
    expect([own, shared, joined, river].map((id) => exists(t, id))).toEqual([false, !ticked, true, true])
  }
})

test('the lists search by name and address, and show what a blocked feed says', async () => {
  const { t, admin, adminId, act } = await setup()
  const id = source(t, 'https://pills.test/rss.xml')
  follow(t, adminId, id)
  await poll(t, id, feedXml(['p1'], 'Cheap Pills Daily'))
  await act(id, 'block')
  for (const q of ['cheap pills', 'pills.test']) {
    const r = (await (await t.send('GET', `/admin/sources?filter=feed&q=${encodeURIComponent(q)}`, admin)).json()) as { items: { name: string; status: string }[] }
    expect(r.items).toMatchObject([{ name: 'Cheap Pills Daily', status: 'blocked' }])
  }
  const items = (await (await t.send('GET', `/admin/sources/${id}/items`, admin)).json()) as { items: { title: string; excerpt: string }[] }
  expect(items.items).toMatchObject([{ title: 'p1', excerpt: 'body p1' }])
  const zoe = (await t.me(await t.register('zoe@x.test'))).user.id
  const people = (await (await t.send('GET', '/admin/people?q=ZOE@', admin)).json()) as { items: { id: string }[] }
  expect(people.items.map((p) => p.id)).toEqual([zoe])
})

test('the confirmation is right for both answers to “Also block”', async () => {
  for (const block of [false, true]) {
    const { t, adminId, del, detail } = await setup()
    const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
    const mara = author(t, 'https://river.test/users/mara/feed.xml')
    follow(t, adminId, mara)
    await poll(t, mara, feedXml(['m1', 'm2', 'm3']))
    const preview = (await detail(river)).deletePreview as unknown as { ifBlocked: object }
    expect(preview).toMatchObject({ posts: 0, followers: 0, authors: 0, keptAuthors: 1, ifBlocked: { posts: 3, followers: 1, authors: 1, keptAuthors: 0 } })
    const { ifBlocked, ...plain } = preview
    expect(await (await del(river, block)).json()).toMatchObject(block ? ifBlocked : plain)
  }
})

test('a block is not lost by deleting around it', async () => {
  const { t, admin, act, del } = await setup()
  // The admin's own answer decides for the item itself.
  const own = source(t, 'https://own.test/rss.xml')
  await act(own, 'block'); await del(own)
  expect(t.store.isTombstoned('https://own.test/rss.xml')).toBe(false)
  // An author judged by itself, when the instance goes without a block.
  const river = source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
  const [joel, mara] = ['joel', 'mara'].map((n) => author(t, `https://river.test/users/${n}/feed.xml`))
  await act(joel, 'block'); await del(river)
  expect([joel, mara].map((id) => exists(t, id))).toEqual([false, false])
  expect(['joel', 'mara'].map((n) => t.store.isTombstoned(`https://river.test/users/${n}/feed.xml`))).toEqual([true, false])
  // A feed deleted along with the person who added it.
  const spammer = (await t.me(await t.register('spam@x.test'))).user.id
  const pills = source(t, 'https://pills.test/rss.xml')
  follow(t, spammer, pills); await act(pills, 'block')
  await t.send('DELETE', `/admin/people/${spammer}?feeds=1`, admin)
  expect(exists(t, pills)).toBe(false)
  expect(t.store.isTombstoned('https://pills.test/rss.xml')).toBe(true)
})

test('a corrected address works after “Add instance” was refused', async () => {
  const { t, admin } = await setup()
  const add = (url: string) => t.send('POST', '/admin/sources', admin, { url, attributionMode: 'aggregate', category: 'operator_policy', commandId: 'same-page' })
  source(t, RIVER, { provenance: 'admin_federation', federation: 'approved' })
  expect((await add(RIVER)).status).toBe(409)
  expect((await add('https://hill.test/users/rss.xml')).status).toBe(201)
})
