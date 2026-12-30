import { test, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'
import { createEventBus } from '../src/domain/bus.ts'
import { createService } from '../src/domain/service.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createApp } from '../src/api/app.ts'
import { makeAuth } from './auth-helper.ts'
import type { ProjectionViewer } from '../src/logical/types.ts'

// Deleted means deleted (spec 2026-12-28): one path for author, moderator and
// account deletion. Nothing of the post is readable on this instance, the feeds
// tell peers, and a peer drops its copy.

type Raw = InstanceType<typeof Database>
const ANON: ProjectionViewer = { localAccountId: null }
const MOD = { kind: 'administrator' as const, category: 'spam' as const, note: null }

async function instance(publicUrl: string) {
  const repo = await createSqliteRepository(':memory:')
  const bus = createEventBus()
  const db = createDatabaseContext(repo.raw)
  const store = createLogicalStore(db)
  const service = createService(repo, bus, publicUrl, store)
  const app = createApp({
    service, token: 'ops', auth: makeAuth(repo), users: repo, adminEmails: new Set(),
    feeds: { publicUrl, hubUrl: null, rssCloud: false },
    sources: { service: createSourceService(repo, null), repo: repo.sources },
    logical: { store, acquisition: createAcquisition({ db }) },
  })
  const text = async (path: string) => (await app.request(path)).text()
  const river = () => store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: ANON })).timeline.map((d) => d.id)
  return { raw: repo.raw as Raw, repo, bus, db, store, service, app, text, river }
}
type Instance = Awaited<ReturnType<typeof instance>>

// `peer` polls `origin`'s firehose, exactly as a federated instance does.
async function poll(peer: Instance, origin: Instance, path = '/users/rss.xml', host = 'a.test'): Promise<void> {
  await receive(peer, host + path, await origin.text(path))
}
async function receive(peer: Instance, id: string, body: string): Promise<void> {
  peer.raw.prepare(
    `INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at)
     VALUES (?, ?, ?, 'enabled', 'allowed', 'admin_federation', NULL, 0, '2026-01-01T00:00:00.000Z')`,
  ).run(id, `https://${id}`, id.endsWith('/users/rss.xml') ? 'aggregate' : 'single_publisher')
  const engine = createAcquisition({ db: peer.db, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(body)) as unknown as typeof fetch })
  expect(await engine.acquireSource(id, { kind: 'scheduled' }, undefined)).toMatchObject({ outcome: 'parsed' })
  drainReconciliation({ store: peer.store, now: () => new Date().toISOString() })
}

test('a moderator deletion removes the post from every surface and keeps none of its words', async () => {
  const a = await instance('https://a.test')
  const spam = await a.service.createLocalPostAs('spammer', 'Spammer', 'BUY-PILLS-V1')
  const user = (await a.repo.getUserByHandle('spammer'))!
  await a.service.editLocalPost((await a.repo.getPost(spam.id))!, 'BUY-PILLS-V2', user)
  const keep = await a.service.createLocalPostAs('alice', 'Alice', 'hello')
  expect(a.river()).toContain(spam.id)

  expect(await a.service.deletePost(spam.id, MOD)).toEqual({ ok: true })

  expect(a.river()).toEqual([keep.id])
  expect((await a.app.request(`/post/${spam.id}`)).status).toBe(404)
  expect((await a.app.request(`/post/${spam.id}/thread`)).status).toBe(410)
  expect((await a.app.request(`/post/${spam.id}/comments.xml`)).status).toBe(404)
  expect(a.store.replyTargetVisible(spam.id)).toBe(false)
  expect(await a.repo.getPost(spam.id)).toBeUndefined()
  expect(a.raw.prepare(`SELECT COUNT(*) AS n FROM post_revisions`).get()).toEqual({ n: 0 })
})

test('a deleted reply leaves its parent count; a deleted parent keeps its replies behind a placeholder', async () => {
  const a = await instance('https://a.test')
  const root = await a.service.createLocalPostAs('alice', 'Alice', 'root')
  const mid = await a.service.createLocalPostAs('spammer', 'Spammer', 'mid', (await a.repo.getPost(root.id))!)
  const leaf = await a.service.createLocalPostAs('bob', 'Bob', 'leaf', (await a.repo.getPost(mid.id))!)
  await a.service.deletePost(mid.id, { kind: 'author' })
  const dto = a.store.snapshot((tx) => tx.projectItem(root.id, ANON))!
  expect([dto.directReplyCount, dto.conversationReplyCount]).toEqual([0, 1])
  const nodes = a.store.snapshot((tx) => tx.projectThread(root.id, ANON))!.nodes
  expect(nodes.map((n) => (n.kind === 'item' ? n.item.id : `gone:${n.logicalItemId}`))).toEqual([root.id, `gone:${mid.id}`, leaf.id])
})

test('the feeds announce a deletion, after the live posts and without the deleted words', async () => {
  const a = await instance('https://a.test')
  const spam = await a.service.createLocalPostAs('spammer', 'Spammer', 'BUY-PILLS')
  await a.service.createLocalPostAs('spammer', 'Spammer', 'still here')
  const pinged = vi.fn()
  a.bus.onNewPost(pinged)
  await a.service.deletePost(spam.id, { kind: 'administrator', category: 'illegal_content', note: 'court order 12/3' })
  expect(pinged).toHaveBeenCalledTimes(1)
  for (const path of ['/users/rss.xml', '/users/spammer/feed.xml', '/users/spammer/feed.json']) {
    const feed = await a.text(path)
    expect(feed).toContain(`https://a.test/post/${spam.id}`)
    expect(feed).toContain('This post was removed by a moderator (illegal content).')
    expect(feed).toContain('court order 12/3')
    expect(feed).not.toContain('BUY-PILLS')
    expect(feed.indexOf('still here')).toBeLessThan(feed.indexOf('This post was removed'))
  }
})

test('a deletion older than the announcement window leaves the feeds', async () => {
  const a = await instance('https://a.test')
  const spam = await a.service.createLocalPostAs('spammer', 'Spammer', 'BUY-PILLS')
  await a.service.deletePost(spam.id, MOD)
  a.raw.prepare(`UPDATE logical_deleted_local_v2 SET deleted_at = ?`).run(new Date(Date.now() - 8 * 86400_000).toISOString())
  expect(await a.text('/users/rss.xml')).not.toContain(spam.id)
})

test('a guest post is never announced: no peer ever had it', async () => {
  const a = await instance('https://a.test')
  const p = await a.service.createLocalPostAs('guest-1', 'Guest', 'guest words')
  a.raw.prepare(`UPDATE posts SET local_only = 1 WHERE id = ?`).run(p.id)
  await a.service.deletePost(p.id, MOD)
  expect(await a.text('/users/rss.xml')).not.toContain(p.id)
})

test('a peer drops its copy when a post is deleted at the origin', async () => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  const spam = await a.service.createLocalPostAs('spammer', 'Spammer', 'BUY-PILLS')
  await a.service.createLocalPostAs('alice', 'Alice', 'hello')
  await poll(b, a)
  expect(b.river()).toHaveLength(2)

  await a.service.deletePost(spam.id, MOD)
  await poll(b, a)
  expect(b.river()).toHaveLength(1)
  expect(b.store.snapshot((tx) => tx.projectItem(b.river()[0], ANON))!.content).toContain('hello')
  await poll(b, a) // the announcement stays in the feed for days; it must not resurface
  expect(b.river()).toHaveLength(1)
})

test('deleting an account takes its posts off peers too', async () => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  await a.service.createLocalPostAs('spammer', 'Spammer', 'SPAM-ONE')
  await a.service.createLocalPostAs('spammer', 'Spammer', 'SPAM-TWO')
  await a.service.createLocalPostAs('alice', 'Alice', 'hello')
  await poll(b, a)
  expect(b.river()).toHaveLength(3)

  const pinged = vi.fn()
  a.bus.onNewPost(pinged)
  expect(await a.service.deleteLocalAccount('spammer')).toEqual({ ok: true })
  expect(pinged).toHaveBeenCalledTimes(1)
  expect(await a.text('/users/rss.xml')).not.toMatch(/SPAM-|spammer/i)
  await poll(b, a)
  expect(b.river()).toHaveLength(1)
})

test('an account deletion reaches a peer that displays the copy from the author feed, which is gone by then', async () => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  await a.service.createLocalPostAs('spammer', 'Spammer', 'SPAM-ONE')
  await poll(b, a, '/users/spammer/feed.xml')
  await poll(b, a)
  expect(b.river()).toHaveLength(1) // one item, two deliveries; the author feed wins the display
  await a.service.deleteLocalAccount('spammer')
  expect((await a.app.request('/users/spammer/feed.xml')).status).toBe(404)
  await poll(b, a)
  expect(b.river()).toEqual([])
})

test('a third party relaying a removal notice cannot delete another host\'s post', async () => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  const p = await a.service.createLocalPostAs('alice', 'Alice', 'hello')
  await poll(b, a)
  await a.service.deletePost(p.id, { kind: 'author' }) // a genuine notice document...
  await poll(b, a, '/users/rss.xml', 'evil.test') // ...served from somewhere else
  expect(b.river()).toHaveLength(1)
})

const item = (text: string, link = '') => `<rss version="2.0"><channel><title>T</title><item><guid isPermaLink="false">g1</guid>${link && `<link>${link}</link>`}<description>${text}</description></item></channel></rss>`
const NOTICE = 'This post was removed by its author.'

test.each(['evil.test/users/rss.xml', 'evil.test/feed.xml'])('a feed that changes the address in its copy cannot delete another host\'s post: %s', async (feed) => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  const { id } = await a.service.createLocalPostAs('alice', 'Alice', 'hello')
  await poll(b, a)
  await receive(b, feed, item('hello', `https://a.test/post/${id}`))
  await receive(b, feed, item('hello', 'https://evil.test/1'))
  await receive(b, feed, item(NOTICE, 'https://evil.test/1'))
  expect(b.raw.prepare(`SELECT origin, hidden_at FROM logical_items_v2`).all()).toEqual([{ origin: 'remote', hidden_at: null }, { origin: 'remote', hidden_at: expect.any(String) }])
  expect(b.river()).toHaveLength(1)
  await a.service.deletePost(id, { kind: 'author' })
  await poll(b, a)
  expect(b.river()).toEqual([])
})

test('a removal in the author feed alone reaches the peer', async () => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  const { id } = await a.service.createLocalPostAs('alice', 'Alice', 'hello')
  await poll(b, a)
  await poll(b, a, '/users/alice/feed.xml')
  await a.service.deletePost(id, { kind: 'author' })
  await poll(b, a, '/users/alice/feed.xml')
  expect(b.river()).toEqual([])
})

test('a post whose address came only with a later copy can still be removed by its site, and by no other', async () => {
  const b = await instance('https://b.test')
  await receive(b, 'c.test/feed.xml', item('hello'))
  await receive(b, 'c.test/feed.xml', item('hello', 'https://c.test/1'))
  expect(b.raw.prepare(`SELECT count(*) FROM logical_identity_keys_v2 WHERE kind = 'permalink'`).pluck().get()).toBe(0)
  await receive(b, 'evil.test/feed.xml', item(NOTICE, 'https://c.test/1'))
  expect(b.river()).toHaveLength(1)
  await receive(b, 'c.test/feed.xml', item(NOTICE, 'https://c.test/1'))
  expect(b.river()).toEqual([])
})

// So it is in a database converted from the first version of RSC.
test('a post is removed by its site, also when another item holds the permalink key', async () => {
  const b = await instance('https://b.test')
  await receive(b, 'c.test/feed.xml', item('hello', 'https://c.test/1'))
  const [own] = b.river()
  await receive(b, 'd.test/feed.xml', item('other', 'https://d.test/1'))
  const other = b.river().find((id) => id !== own)
  expect(b.raw.prepare(`UPDATE logical_identity_keys_v2 SET logical_item_id = ? WHERE kind = 'permalink' AND key = 'https://c.test/1'`).run(other).changes).toBe(1)
  await receive(b, 'c.test/feed.xml', item(NOTICE, 'https://c.test/1'))
  expect(b.river()).toEqual([other])
})

test('a peer that never saw the post does not show its announcement', async () => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  const spam = await a.service.createLocalPostAs('spammer', 'Spammer', 'BUY-PILLS')
  await a.service.deletePost(spam.id, { kind: 'author' })
  await poll(b, a)
  expect(b.river()).toEqual([])
})

test('a post that merely quotes the notice is not dropped by peers', async () => {
  const a = await instance('https://a.test')
  const b = await instance('https://b.test')
  await a.service.createLocalPostAs('alice', 'Alice', 'Why does it say "This post was removed by its author."?')
  await poll(b, a)
  expect(b.river()).toHaveLength(1)
})

test('migration 27 destroys posts the old scheme left behind as notices, and hides the copies peers hold', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-del-')), 'test.db')
  const raw = new Database(file)
  for (const stmt of MIGRATIONS.slice(0, 26).flat()) raw.exec(stmt)
  raw.pragma('user_version = 26')
  raw.exec(`UPDATE logical_activation_v2 SET state = 'active', converted_at = '2026-08-01T00:00:00.000Z'`)
  raw.pragma('foreign_keys = ON')
  const T = '2026-12-20T00:00:00.000Z'
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('u1', 'local', 'spammer', 'Spammer', ?)`).run(T)
  const post = raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, url, published_at, created_at, local_only) VALUES (?, 'u1', 'local', ?, ?, ?, ?, ?, ?)`)
  const item = raw.prepare(`INSERT INTO logical_items_v2 (id, origin, timeline_sort_at, parent_state, selected_delivery_id, created_at) VALUES (?, ?, ?, 'none', ?, ?)`)
  const seedLocal = (id: string, content: string, removed: boolean, guest = 0) => {
    post.run(id, id, content, `https://a.test/post/${id}`, T, T, guest)
    item.run(id, 'local', T, null, T)
    raw.prepare(`INSERT INTO logical_local_origins_v2 VALUES (?, ?)`).run(id, id)
    if (removed) raw.prepare(`INSERT INTO logical_deleted_local_v2 (logical_item_id, canonical_permalink, deleted_at) VALUES (?, ?, ?)`).run(id, `https://a.test/post/${id}`, T)
  }
  seedLocal('live', 'hello', false)
  seedLocal('dead', 'This post was removed by a moderator (spam).', true)
  seedLocal('guest', 'This post was removed by a moderator (spam).', true, 1)
  raw.prepare(`INSERT INTO post_revisions (id, post_id, content, seen_at) VALUES ('r', 'dead', 'BUY-PILLS', ?)`).run(T)

  raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, admin_retained, created_at) VALUES ('s', 'https://b.test/users/rss.xml', 'aggregate', 'enabled', 'allowed', 'admin_federation', 0, ?)`).run(T)
  raw.prepare(`INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, outcome, counters_json) VALUES ('run', 's', 'scheduled', 'terminal', ?, 'parsed', '{}')`).run(T)
  const seedRemote = (id: string, content: string) => {
    raw.prepare(`INSERT INTO deliveries_v2 (id, source_id, key_kind, key, first_seen_at, last_seen_at, last_seen_run_id, seen_count) VALUES (?, 's', 'permalink', ?, ?, ?, 'run', 1)`).run(`d-${id}`, id, T, T)
    raw.prepare(`INSERT INTO observation_versions_v2 (id, delivery_id, fingerprint_version, fingerprint, canonical_material, arrival_at, run_id, wire_ordinal, last_seen_at, last_seen_run_id, seen_count, raw_evidence_json, normalized_json) VALUES (?, ?, 1, ?, ?, ?, 'run', 0, ?, 'run', 1, '{}', '{}')`)
      .run(`v-${id}`, `d-${id}`, id, Buffer.from(JSON.stringify({ content })), T, T)
    item.run(id, 'remote', T, `d-${id}`, T)
  }
  seedRemote('peer-live', '<p>He said: This post was removed by its author.</p>')
  seedRemote('peer-mod', '<p>This post was removed by a moderator (illegal content).</p>\n<p>note</p>')
  seedRemote('peer-author', '<p>This post was removed by its author.</p>')
  raw.close()

  const repo = await createSqliteRepository(file)
  const col = (sql: string) => (repo.raw.prepare(sql).all() as { id: string }[]).map((r) => r.id)
  expect(col(`SELECT id FROM posts`)).toEqual(['live'])
  expect(col(`SELECT id FROM post_revisions`)).toEqual([])
  expect(repo.raw.prepare(`SELECT logical_item_id AS id, author_id, notice FROM logical_deleted_local_v2 ORDER BY id`).all()).toEqual([
    { id: 'dead', author_id: 'u1', notice: 'This post was removed by a moderator (spam).' },
    { id: 'guest', author_id: 'u1', notice: null },
  ])
  expect(col(`SELECT id FROM logical_items_v2 WHERE hidden_at IS NOT NULL ORDER BY id`)).toEqual(['peer-author', 'peer-mod'])
  expect(repo.raw.pragma('foreign_key_check')).toEqual([])
})
