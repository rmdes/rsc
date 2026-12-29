// server.ts itself: an argument nobody passes there fails silently.
import { test, expect, vi, afterEach } from 'vitest'

const seen = vi.hoisted(() => ({ sweep: vi.fn(), started: vi.fn(), app: null as null | ((req: Request) => unknown) }))
vi.mock('@hono/node-server', () => ({ serve: (o: { fetch: (req: Request) => unknown }) => { seen.app = o.fetch; return { close() {} } } }))
vi.mock('../src/housekeeping.ts', async (real) => ({
  ...await real<typeof import('../src/housekeeping.ts')>(),
  sweepHousekeeping: seen.sweep.mockResolvedValue({ anonSwept: 0, unverifiedSwept: 0, deadSourcesSwept: 0 }),
}))
vi.mock('../src/webmentions/worker.ts', () => ({ createWebmentionWorker: () => ({ start: seen.started, runDue: async () => 0, stop: async () => {} }) }))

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
})
