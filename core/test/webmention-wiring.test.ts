// server.ts itself: an argument nobody passes there fails silently.
import { test, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository } from '../src/storage/sqlite.ts'

const seen = vi.hoisted(() => ({ sweep: vi.fn(), started: vi.fn(), woken: vi.fn(async () => 0), app: null as null | ((req: Request) => unknown), cards: vi.fn(), cardsStarted: vi.fn() }))
vi.mock('@hono/node-server', () => ({ serve: (o: { fetch: (req: Request) => unknown }) => { seen.app = o.fetch; return { close() {} } } }))
vi.mock('../src/housekeeping.ts', async (real) => ({
  ...await real<typeof import('../src/housekeeping.ts')>(),
  sweepHousekeeping: seen.sweep.mockResolvedValue({ anonSwept: 0, unverifiedSwept: 0, deadSourcesSwept: 0 }),
}))
vi.mock('../src/webmentions/worker.ts', () => ({ createWebmentionWorker: () => ({ start: seen.started, runDue: seen.woken, stop: async () => {} }) }))

vi.mock('../src/link-cards/worker.ts', async (real) => ({ ...await real<typeof import('../src/link-cards/worker.ts')>(), createLinkCardWorker: (deps: unknown) => { seen.cards(deps); return { start: seen.cardsStarted, runDue: async () => 0, stop: async () => {} } } }))

async function boot(env: Record<string, string>) {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubEnv('RSC_TOKEN', 'x')
  vi.stubEnv('RSC_AUTH_SECRET', 'x')
  vi.stubEnv('RSC_DB', ':memory:')
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  await import('../src/server.ts')
  await vi.advanceTimersByTimeAsync(3600_000)
  const res = await seen.app!(new Request('http://core/webmention', { method: 'POST' })) as Response
  return res.status
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.clearAllMocks() })

test.each([['without', '', 404, 0], ['with', 'https://rsc.test', 400, 1]])('%s a public URL', async (_n, url, status, workers) => {
  expect(await boot({ RSC_PUBLIC_URL: url })).toBe(status)
  const { WebmentionStore } = await import('../src/webmentions/store.ts') // the copy server.ts loaded
  expect(seen.sweep).toHaveBeenCalled()
  expect(seen.sweep.mock.calls[0][3]).toBeInstanceOf(WebmentionStore)
  expect(seen.started).toHaveBeenCalledTimes(workers)
  expect((await seen.app!(new Request('http://core/bluesky-client.json')) as Response).status).toBe(url ? 200 : 404)
})

test('a queued webmention wakes the worker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wm-'))
  try {
    const db = join(dir, 'rsc.db')
    const { raw } = await createSqliteRepository(db)
    const T = '2026-12-29T00:00:00.000Z'
    raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, approved_at) VALUES ('ann', 'local', 'ann', 'Ann', ?, ?)`).run(T, T)
    raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at) VALUES ('p1', 'ann', 'local', 'p1', 'hi', ?, ?)`).run(T, T)
    raw.exec(`UPDATE logical_activation_v2 SET state = 'active', converted_at = '2026-08-01T00:00:00.000Z'`)
    raw.close()
    await boot({ RSC_DB: db, RSC_PUBLIC_URL: 'https://rsc.test' })
    const res = await seen.app!(new Request('http://core/webmention', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'source=https%3A%2F%2Fjane.example%2Fa&target=https%3A%2F%2Frsc.test%2Fpost%2Fp1',
    })) as Response
    expect(res.status).toBe(202)
    expect(seen.woken).toHaveBeenCalledTimes(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const OWN = 'https://93.184.216.34/post/1', MOVED = 'https://93.184.216.35/moved'
test.each([['without', ''], ['with', 'https://93.184.216.34']])('%s a public URL the reader of link cards runs, and no part of a card asks this site', async (_n, url) => {
  const ask = vi.spyOn(globalThis, 'fetch').mockImplementation(async (address) => String(address) === MOVED
    ? new Response(null, { status: 302, headers: { location: OWN } })
    : new Response('<p>Hi</p>', { headers: { 'content-type': 'text/html' } }))
  try {
    await boot({ RSC_PUBLIC_URL: url })
    expect(seen.cardsStarted).toHaveBeenCalledTimes(1)
    const [deps] = seen.cards.mock.calls[0] as Parameters<typeof import('../src/link-cards/worker.ts').createLinkCardWorker>
    expect(deps.publicUrl).toBe(url || null)
    expect(deps.store.siteOn()).toBe(true)
    expect(deps.itemOf('nothing')).toBeUndefined()
    for (const get of ['fetchPage', 'fetchJson'] as const) {
      ask.mockClear()
      await deps[get](OWN)
      await deps[get](MOVED)
      expect(ask.mock.calls.map(([address]) => address), get).toEqual(url ? [MOVED] : [OWN, MOVED, OWN])
    }
  } finally {
    ask.mockRestore()
  }
})
