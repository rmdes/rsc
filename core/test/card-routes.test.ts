import { test, expect } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { makeTestApp } from './approval-helper.ts'
import type { Cards } from '../src/cards/cards.ts'

type Raw = InstanceType<typeof Database>
const NOW = '2026-07-23T00:00:00.000Z'
function seedRemoteItem(raw: Raw, sourceId: string, url: string, key: string, content: string, title = 't'): void {
  raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`).run(sourceId, url, NOW)
  const runId = randomUUID(); const deliveryId = randomUUID(); const versionId = randomUUID(); const jobId = randomUUID()
  const material = { v: 1, keyKind: 'opaque', key, title, content, link: null, published: '', updated: null, inReplyTo: null, enclosures: [] }
  const canonical = Buffer.from(JSON.stringify(material), 'utf8')
  const fingerprint = createHash('sha256').update(canonical).digest('hex')
  const normalized = JSON.stringify({ keyKind: 'opaque', key, permalink: null, inReplyTo: null, enclosures: [] })
  const rawEvidence = JSON.stringify({ title: 't', sourceName: 'Feed T', link: null, published: '', updated: null, enclosureCount: 0 })
  raw.prepare(`INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, acquisition_committed_at, completed_at, outcome, counters_json, failure_category, diagnostic, push_capability_json) VALUES (?, ?, 'scheduled', 'terminal', ?, ?, ?, 'parsed', '{}', NULL, NULL, NULL)`).run(runId, sourceId, NOW, NOW, NOW)
  raw.prepare(`INSERT INTO deliveries_v2 (id, source_id, key_kind, key, first_seen_at, last_seen_at, last_seen_run_id, seen_count) VALUES (?, ?, 'opaque', ?, ?, ?, ?, 1)`).run(deliveryId, sourceId, key, NOW, NOW, runId)
  raw.prepare(`INSERT INTO observation_versions_v2 (id, delivery_id, fingerprint_version, fingerprint, canonical_material, arrival_at, run_id, wire_ordinal, last_seen_at, last_seen_run_id, seen_count, raw_evidence_json, normalized_json) VALUES (?, ?, 1, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?)`).run(versionId, deliveryId, fingerprint, canonical, NOW, runId, NOW, runId, rawEvidence, normalized)
  raw.prepare(`INSERT INTO reconciliation_jobs_v2 (id, kind, run_id, observation_version_id, verification_batch_key, status, attempts, next_attempt_at, failure_category, diagnostic, created_at) VALUES (?, 'observation', ?, ?, NULL, 'pending', 0, ?, NULL, NULL, ?)`).run(jobId, runId, versionId, NOW, NOW)
}

type Spec = Parameters<Cards['get']>[0]
function fakeCards(answer: Awaited<ReturnType<Cards['get']>> = { jpeg: Buffer.from('jpg'), complete: true }) {
  const asked: Spec[] = []
  return { asked, cards: { get: async (s: Spec) => { asked.push(s); return answer } } satisfies Cards }
}
async function setup(answer?: Awaited<ReturnType<Cards['get']>>) {
  const f = fakeCards(answer)
  const t = await makeTestApp({ cards: f.cards })
  const admin = await t.admin()
  const post = async (cookie: string, content: string, inReplyTo?: string) =>
    ((await (await t.send('POST', '/posts', cookie, { content, ...(inReplyTo ? { inReplyTo } : {}) })).json()) as { post: { id: string } }).post
  return { ...t, ...f, boss: admin, post }
}

test('a post card carries only that post: author, text, site name, photo', async () => {
  const t = await setup()
  await t.repo.setSetting('site_name', 'River')
  const { id } = await t.post(t.boss, 'Hello **there** ![](https://img.test/a.jpg)')
  const res = await t.app.request(`/post/${id}/card.jpg?v=anything&text=mine`)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('image/jpeg')
  expect(res.headers.get('cache-control')).toBe('public, max-age=86400')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  const { user } = await t.me(t.boss)
  expect(t.asked).toEqual([{ name: user.displayName, body: 'Hello there', site: 'River', photoUrl: 'https://img.test/a.jpg' }])
})

test('a card without its photo is kept briefly; a full queue asks to come back', async () => {
  const short = await setup({ jpeg: Buffer.from('jpg'), complete: false })
  const a = await short.post(short.boss, 'x')
  expect((await short.app.request(`/post/${a.id}/card.jpg`)).headers.get('cache-control')).toBe('public, max-age=600')
  const busy = await setup('busy')
  const b = await busy.post(busy.boss, 'x')
  const res = await busy.app.request(`/post/${b.id}/card.jpg`)
  expect([res.status, res.headers.get('retry-after')]).toEqual([503, '30'])
})

test('waiting, removed, unknown and undrawable posts have no card', async () => {
  const t = await setup()
  const member = await t.register('new@x.test')
  await t.send('POST', '/posts', member, { content: 'waiting' })
  const { user } = await t.me(member)
  const waiting = t.repo.raw.prepare(`SELECT id FROM held_posts WHERE author_id = ?`).get(user.id) as { id: string }
  const gone = await t.post(t.boss, 'gone')
  await t.post(t.boss, 'a reply keeps the thread alive', gone.id)
  await t.send('DELETE', `/posts/${gone.id}`, t.boss)
  const other = await t.post(t.boss, '静かな復活')
  for (const id of [waiting.id, gone.id, 'nope', other.id]) expect((await t.app.request(`/post/${id}/card.jpg`)).status, id).toBe(404)
  expect(t.asked).toEqual([])
})

test('a person has a name card; someone waiting for approval and an unknown name do not', async () => {
  const t = await setup()
  const { user } = await t.me(t.boss)
  await t.post(t.boss, 'x')
  expect((await t.app.request(`/users/${user.handle}/card.jpg`)).status).toBe(200)
  expect(t.asked).toEqual([{ name: `@${user.handle}`, body: user.displayName, site: 'RSC', photoUrl: null }])
  const waiting = await t.me(await t.register('new@x.test'))
  expect((await t.app.request(`/users/${waiting.user.handle}/card.jpg`)).status).toBe(404)
  expect((await t.app.request('/users/nobody/card.jpg')).status).toBe(404)
  expect((await t.app.request('/publishers/nothing/card.jpg')).status).toBe(404)
})

test('a publisher has a name card with its host; a hidden remote post has none', async () => {
  const t = await setup()
  const raw = t.repo.raw as Raw
  seedRemoteItem(raw, 's1', 'https://feed.test/f', 'g1', 'REMOTEBODY')
  drainReconciliation({ store: t.store, now: () => NOW })
  const item = raw.prepare(`SELECT id, selected_publisher_id AS publisher FROM logical_items_v2 WHERE origin = 'remote'`).get() as { id: string; publisher: string }
  expect((await t.app.request(`/publishers/${item.publisher}/card.jpg`)).status).toBe(200)
  expect(t.asked[0]).toMatchObject({ name: 'feed.test', body: 'Feed T', photoUrl: null })
  expect((await t.app.request(`/post/${item.id}/card.jpg`)).status).toBe(200)
  raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(NOW, item.id)
  expect((await t.app.request(`/post/${item.id}/card.jpg`)).status).toBe(404)
})

test('without an override the real card is drawn', async () => {
  const t = await makeTestApp()
  const res = await t.send('POST', '/posts', await t.admin(), { content: 'a real card' })
  const { post } = (await res.json()) as { post: { id: string } }
  const card = await t.app.request(`/post/${post.id}/card.jpg`)
  expect(card.status).toBe(200)
  expect(Buffer.from(await card.arrayBuffer()).subarray(0, 3).toString('hex')).toBe('ffd8ff')
})

test('a title that only repeats the text is not drawn for it', async () => {
  const t = await setup()
  seedRemoteItem(t.repo.raw, 's', 'https://jane.example/feed.xml', 'k', '<p>The path is closed in winter, sadly.</p>', 'The path is closed in...')
  drainReconciliation({ store: t.store, now: () => NOW })
  const id = t.repo.raw.prepare(`SELECT id FROM logical_items_v2 WHERE origin = 'remote'`).pluck().get()
  await t.app.request(`/post/${id}/card.jpg`)
  expect(t.asked[0].body).toBe('The path is closed in winter, sadly.')
})
