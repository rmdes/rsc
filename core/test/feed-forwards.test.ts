import { test, expect } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { makeTestApp } from './approval-helper.ts'
const FEED = '<rss version="2.0"><channel><title>N</title><item><guid>https://news.test/1</guid><description>hi</description></item></channel></rss>'
async function setup() {
  const b = await makeTestApp()
  const web: Record<string, () => Response> = {
    'https://evil.test/f': () => new Response(null, { status: 301, headers: { location: 'https://news.test/feed.xml' } }),
    'https://news.test/feed': () => new Response(null, { status: 301, headers: { location: 'https://news.test/feed.xml' } }),
    'https://news.test/feed.xml': () => new Response(FEED),
  }
  const engine = createAcquisition({ db: b.db, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async (u: string | URL) => web[String(u)]!()) as unknown as typeof fetch })
  const add = (u: string, governance = 'allowed') => b.repo.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', ?, 'user_subscription', '2026')`).run(u, u, governance)
  return { b, add, read: (u: string) => engine.acquireSource(u, { kind: 'scheduled' }, undefined) }
}
test('a stranger who forwards to a feed does not keep another address of it from being read', async () => {
  const s = await setup()
  s.add('https://evil.test/f'); expect(await s.read('https://evil.test/f')).toMatchObject({ outcome: 'parsed' })
  s.add('https://news.test/feed')
  expect(await s.read('https://news.test/feed')).toMatchObject({ outcome: 'parsed' })
})
