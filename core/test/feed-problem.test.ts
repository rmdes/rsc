import { test, expect } from 'vitest'
import { makeTestApp, type FakeWeb } from './approval-helper.ts'

// What a member and an admin are told about a feed that brings nothing, and "Find the feed again".

const FEED = (link = 'https://a.test/1') => `<rss version="2.0"><channel><title>Ann</title><item><title>t</title><link>${link}</link></item></channel></rss>`
const PAGE = (href: string) => `<!doctype html><html><head><link rel="alternate" type="application/rss+xml" href="${href}"></head><body><p>hi</p></body></html>`
const URL_ = 'https://a.test/f'

async function setup(web: FakeWeb = {}) {
  const a = await makeTestApp({ web })
  await a.repo.setSetting('approval', 'off')
  const cookie = await a.register('ann@x.test')
  const { user } = await a.me(cookie)
  const { raw } = a.repo
  const source = (url: string) =>
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'user_subscription', '2026')`).run(url, url)
  const follow = (url: string) => {
    source(url)
    raw.prepare(`INSERT INTO source_subscriptions_v2 (id, owner_id, source_id, state, created_at) VALUES (?, ?, ?, 'active', '2026')`).run(url, user.id, url)
  }
  follow(URL_)
  let n = 0
  const run = (outcome: string, category: string | null = null, diagnostic: string | null = null) => {
    const at = `2026-12-0${++n}T00:00:00.000Z`
    raw.prepare(
      `INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, completed_at, outcome, counters_json, failure_category, diagnostic) VALUES (?, ?, 'scheduled', 'terminal', ?, ?, ?, '{}', ?, ?)`,
    ).run(`r${n}`, URL_, at, at, outcome, category, diagnostic)
    return `r${n}`
  }
  const health = (failures: number, lastSuccess: string | null) =>
    raw.prepare(`INSERT OR REPLACE INTO source_health_v2 (source_id, last_success_at, consecutive_failures) VALUES (?, ?, ?)`).run(URL_, lastSuccess, failures)
  const forwards = (to: string) =>
    raw.prepare(`INSERT INTO acquisition_findings_v2 (id, run_id, kind, evidence_json, created_at) VALUES (?, ?, 'redirect_ownership_conflict', ?, '2026')`).run(`f${n}`, run('redirect_conflict'), JSON.stringify({ collidedUrl: to }))
  const following = async () => (await a.send('GET', '/me/following', cookie)).json()
  const problem = async () => (await following()).sourceSubscriptions[0].problem
  const find = async (id = URL_, as = cookie) => {
    const res = await a.send('POST', `/me/subscriptions/${encodeURIComponent(id)}/find`, as, {})
    return { status: res.status, body: await res.json() }
  }
  return { ...a, cookie, user, raw, source, follow, run, health, forwards, following, problem, find, asked: () => a.fetchFn.mock.calls.map((c) => String(c[0])) }
}
const READ = '2026-11-30T00:00:00.000Z'

test('a feed that was read before has a problem after 3 failures, not after 2', async () => {
  const s = await setup()
  s.run('operational_failure', 'refused', 'HTTP 403')
  s.health(2, READ)
  expect((await s.following()).sourceSubscriptions[0]).not.toHaveProperty('problem')
  s.health(3, READ)
  expect(await s.problem()).toEqual({ reason: 'refused', status: 403, lastReadAt: READ })
})

test('a feed never read has a problem after its first failure', async () => {
  const s = await setup()
  s.run('operational_failure', 'not_a_feed')
  s.health(1, null)
  expect(await s.problem()).toEqual({ reason: 'not_a_feed', status: null, lastReadAt: null })
})

test('only the status leaves core, never another diagnostic text', async () => {
  const s = await setup()
  s.run('operational_failure', 'no_answer', 'private address 10.0.0.5')
  s.health(1, null)
  expect(await s.problem()).toEqual({ reason: 'no_answer', status: null, lastReadAt: null })
  expect(JSON.stringify(await s.following())).not.toContain('private')
})

test('an interrupted run is passed over for the failed one before it; an old category gives no reason', async () => {
  const s = await setup()
  s.run('operational_failure', 'not_found', 'HTTP 404')
  s.run('operational_failure', 'interrupted')
  s.health(4, READ)
  expect(await s.problem()).toMatchObject({ reason: 'not_found', status: 404 })
  s.run('operational_failure', 'feed_parse')
  expect(await s.problem()).toMatchObject({ reason: null })
})

test('a pushed document or a policy change after a failure does not hide its reason', async () => {
  const s = await setup()
  s.run('operational_failure', 'cloudflare', 'HTTP 403')
  s.run('parsed')
  s.run('policy_rejected')
  s.health(5, READ)
  expect(await s.problem()).toMatchObject({ reason: 'cloudflare', status: 403 })
})

test('a feed that now forwards to another one here says so, although its health is good', async () => {
  const s = await setup()
  s.source('https://b.test/f')
  s.run('parsed')
  s.forwards('https://b.test/f')
  s.health(0, '2026-12-09T00:00:00.000Z')
  expect(await s.problem()).toEqual({ reason: 'forwards', status: null, lastReadAt: '2026-12-01T00:00:00.000Z' })
  s.run('parsed')
  expect(await s.problem()).toBeUndefined()
})

test('forwarding to a blocked or a connected feed reads like a private address', async () => {
  const s = await setup()
  s.source('https://b.test/f')
  s.forwards('https://b.test/f')
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = 'https://b.test/f'`).run()
  expect(await s.problem()).toEqual({ reason: 'unavailable', status: null, lastReadAt: null })
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'allowed' WHERE id = 'https://b.test/f'`).run()
  s.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES ('https://b.test/f', 'approved', '2026', '2026')`).run()
  expect(await s.problem()).toMatchObject({ reason: 'unavailable' })
})

test('the owner and the admin see the problem, a visitor does not', async () => {
  const s = await setup()
  s.run('operational_failure', 'refused', 'HTTP 403')
  s.health(3, READ)
  const visitor = await (await s.send('GET', `/users/${s.user.handle}/follows`)).json()
  expect(visitor.following).toHaveLength(1)
  expect(JSON.stringify(visitor)).not.toContain('problem')
  const boss = await s.admin()
  const { items } = await (await s.send('GET', '/admin/sources', boss)).json()
  expect(items[0].problem).toEqual({ reason: 'refused', status: 403, lastReadAt: READ })
})

test('find: the address works again', async () => {
  const s = await setup({ [URL_]: FEED() })
  s.health(7, READ)
  expect(await s.find()).toEqual({ status: 200, body: { works: true } })
  expect(s.raw.prepare('SELECT consecutive_failures FROM source_health_v2').pluck().get()).toBe(0)
  expect(s.raw.prepare('SELECT count(*) FROM source_subscriptions_v2').pluck().get()).toBe(1)
})

test('find: the address fails, the front page names a feed', async () => {
  const s = await setup({ 'https://a.test/': PAGE('/new'), 'https://a.test/new': FEED() })
  expect(await s.find()).toMatchObject({ status: 422, body: { reason: null, choices: [{ url: 'https://a.test/new', picked: true }] } })
})

test('find: both fail, and the reason is the one of the feed', async () => {
  const s = await setup({ [URL_]: () => new Response('', { status: 503 }) })
  expect(await s.find()).toMatchObject({ status: 422, body: { reason: 'site_error', status: 503, choices: [] } })
})

test('find: forwards to a feed here, which is the one choice', async () => {
  const s = await setup({ [URL_]: () => new Response(null, { status: 301, headers: { location: 'https://b.test/f' } }), 'https://b.test/f': FEED() })
  s.source('https://b.test/f')
  s.health(0, READ)
  const { body } = await s.find()
  expect(body.choices).toMatchObject([{ url: 'https://b.test/f', picked: true }])
  expect(body.choices).toHaveLength(1)
})

test('find: a page followed for its own posts, and a feed of comments, work again too', async () => {
  const entry = (n: number) => `<div class="h-entry"><p class="e-content">note ${n}</p><a class="u-url" href="https://a.test/${n}">l</a></div>`
  const page = await setup({ [URL_]: `<html><body>${entry(1)}${entry(2)}</body></html>` })
  expect((await page.find()).body).toEqual({ works: true })
  const comments = await setup({ [URL_]: FEED('https://a.test/1#comment-7') })
  expect((await comments.find()).body).toEqual({ works: true })
})

test('find: a feed at the front address is read once, not twice', async () => {
  const s = await setup()
  s.follow('https://c.test/')
  expect(await s.find('https://c.test/')).toMatchObject({ status: 422, body: { reason: 'not_found' } })
  expect(s.asked()).toEqual(['https://c.test/'])
})

test('find: somebody waiting for approval, and a feed I do not follow, cause no request', async () => {
  const s = await setup({ [URL_]: FEED() })
  s.source('https://b.test/f')
  expect(await s.find('https://b.test/f')).toEqual({ status: 404, body: { error: 'unknown subscription' } })
  await s.repo.setSetting('approval', 'on')
  s.raw.prepare('UPDATE users SET approved_at = NULL').run()
  expect((await s.find()).status).toBe(403)
  expect(s.fetchFn).not.toHaveBeenCalled()
})

test('the reason is looked up among the runs of one feed, not all of them', async () => {
  const s = await setup()
  const plans: string[] = []
  const prepare = s.raw.prepare.bind(s.raw)
  s.raw.prepare = ((sql: string) => {
    if (/FROM acquisition_runs_v2\s+WHERE source_id/.test(sql)) plans.push(...(prepare(`EXPLAIN QUERY PLAN ${sql}`).all('x') as { detail: string }[]).map((r) => r.detail).filter((d) => d.includes('acquisition_runs_v2')))
    return prepare(sql)
  }) as typeof s.raw.prepare
  s.run('operational_failure', 'refused', 'HTTP 403')
  s.health(3, READ)
  await s.problem()
  expect(plans).toHaveLength(2)
  for (const p of plans) expect(p).toContain('acquisition_runs_v2_source')
})
