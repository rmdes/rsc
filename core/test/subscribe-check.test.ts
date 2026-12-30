import { test, expect } from 'vitest'
import { makeTestApp, PUB, type FakeWeb } from './approval-helper.ts'

// What happens between typing an address and following it: core/src/domain/check-feed.ts
// reads it, and nothing is saved unless it is a feed.

const FEED = (title = 'Ann', link = 'https://a.test/1') =>
  `<rss version="2.0"><channel><title>${title}</title><item><title>t</title><link>${link}</link><pubDate>Mon, 01 Dec 2025 10:00:00 GMT</pubDate></item></channel></rss>`
const PAGE = (...feeds: string[]) =>
  `<!doctype html><html><head>${feeds.map((f) => `<link rel="alternate" type="application/rss+xml" href="${f}">`).join('')}</head><body><p>hi</p></body></html>`
const to = (location: string) => () => new Response(null, { status: 301, headers: { location } })
const down = () => { throw new Error('ECONNREFUSED') }
const UNAVAILABLE = { error: 'this address cannot be subscribed to', reason: 'unavailable', status: null, canForce: false, choices: [], more: false }

async function setup(web: FakeWeb) {
  const a = await makeTestApp({ web })
  await a.repo.setSetting('approval', 'off')
  const cookie = await a.register('ann@x.test')
  const { raw } = a.repo
  let n = 0
  const subscribe = async (url: string, over: { check?: unknown; commandId?: string } = {}, as = cookie) => {
    const res = await a.send('POST', '/me/subscriptions', as, { url, commandId: `c${++n}`, ...over })
    return { status: res.status, body: await res.json() }
  }
  const source = (url: string, governance = 'allowed', aliases: string[] = []) => {
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', ?, 'user_subscription', '2026')`).run(url, url, governance)
    for (const alias of aliases) raw.prepare(`INSERT INTO source_aliases_v2 (url, source_id, created_at) VALUES (?, ?, '2026')`).run(alias, url)
  }
  const connected = (url: string) => {
    source(url)
    raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', '2026', '2026')`).run(url)
  }
  const removed = (url: string) =>
    raw.prepare(`INSERT INTO blocked_source_tombstones_v2 (id, canonical_url, action, category, created_at, updated_at) VALUES (?, ?, 'purge', 'spam', '2026', '2026')`).run(url, url)
  const sources = () => raw.prepare(`SELECT canonical_url FROM remote_sources_v2 ORDER BY canonical_url`).pluck().all()
  const followed = () => raw.prepare(`SELECT source_id FROM source_subscriptions_v2 ORDER BY source_id`).pluck().all()
  const asked = () => a.fetchFn.mock.calls.map((c) => String(c[0]))
  return { ...a, cookie, subscribe, source, connected, removed, sources, followed, asked }
}

test('a feed subscribes at once', async () => {
  const s = await setup({ 'https://a.test/f': FEED() })
  expect(await s.subscribe('https://a.test/f')).toMatchObject({ status: 201, body: { subscription: { url: 'https://a.test/f', subscriptionState: 'active' } } })
  expect(s.sources()).toEqual(['https://a.test/f'])
})

test('a website answers with its feeds and stores nothing', async () => {
  const s = await setup({ 'https://a.test/': PAGE('/f'), 'https://a.test/f': FEED() })
  const r = await s.subscribe('https://a.test/')
  expect(r).toEqual({
    status: 422,
    body: {
      error: 'choose a feed', reason: null, status: null, canForce: false, more: false,
      choices: [{ url: 'https://a.test/f', format: 'rss', title: 'Ann', posts: 1, newestAt: '2025-12-01T10:00:00.000Z', comments: false, samePosts: false, picked: true, reason: null, status: null }],
    },
  })
  expect(s.sources()).toEqual([])
  expect(s.repo.raw.prepare('SELECT count(*) FROM command_ledger_v2').pluck().get()).toBe(0)
})

test('check: false saves without a request, also with the command id of the refused try', async () => {
  const s = await setup({ 'https://a.test/f': () => new Response('', { status: 503 }) })
  expect(await s.subscribe('https://a.test/f', { commandId: 'same' })).toMatchObject({ status: 422, body: { reason: 'site_error', status: 503, canForce: true } })
  s.fetchFn.mockClear()
  expect((await s.subscribe('https://a.test/f', { commandId: 'same', check: false })).status).toBe(201)
  expect(s.fetchFn).not.toHaveBeenCalled()
  expect((await s.subscribe('https://a.test/f', { check: 'no' })).status).toBe(400)
})

test.each([true, false])('check: %s: one answer for every address that is not taken', async (check) => {
  const s = await setup({ 'https://good.test/f': FEED() })
  await s.me(s.cookie) // her row is made on the first visit
  const eve = await s.me(await s.register('eve@x.test'))
  s.repo.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(eve.user.id)
  await s.repo.setSetting('approval', 'on')
  s.repo.raw.prepare(`UPDATE users SET approved_at = '2026' WHERE id != ?`).run(eve.user.id)
  s.source('https://blocked.test/f', 'blocked', ['https://blocked.test/old'])
  s.removed('https://removed.test/f')
  s.connected('https://site.test/users/rss.xml')
  const addresses = [
    'https://inside.test/f', 'http://127.0.0.1/f', 'https://nowhere.test/f', 'https://blocked.test/f', 'https://blocked.test/old',
    'https://removed.test/f', 'https://site.test/users/rss.xml', `${PUB}/users/${eve.user.handle}/feed.xml`,
  ]
  for (const url of addresses) {
    expect(await s.subscribe(url, { check, commandId: `id ${url}` }), url).toEqual({ status: 422, body: UNAVAILABLE })
  }
  expect(s.fetchFn).not.toHaveBeenCalled()
  expect(s.followed()).toEqual([])
  // Nothing was kept under those command ids: that would show which of them RSC knows.
  for (const url of addresses) expect((await s.subscribe('https://good.test/f', { check, commandId: `id ${url}` })).status, url).toBeLessThan(300)
})

test('in a list, another address of a blocked feed looks like a private one', async () => {
  const s = await setup({ 'https://a.test/': PAGE('/f', 'https://blocked.test/old', 'https://inside.test/f'), 'https://a.test/f': FEED() })
  s.source('https://blocked.test/f', 'blocked', ['https://blocked.test/old'])
  const { choices } = (await s.subscribe('https://a.test/')).body
  const [, blocked, inside] = choices
  expect(blocked).toEqual({ ...inside, url: 'https://blocked.test/old' })
  expect(blocked).toMatchObject({ reason: 'unavailable', status: null, picked: false })
})

test('somebody waiting for approval causes no request and no name lookup', async () => {
  const s = await setup({ 'https://a.test/f': FEED() })
  await s.repo.setSetting('approval', 'on')
  s.repo.raw.prepare('UPDATE users SET approved_at = NULL').run()
  s.lookupFn.mockClear()
  expect((await s.subscribe('https://a.test/f')).status).toBe(403)
  expect(s.fetchFn).not.toHaveBeenCalled()
  expect(s.lookupFn).not.toHaveBeenCalled()
})

test('a repeated submit gets its first answer while the site is down', async () => {
  const web: FakeWeb = { 'https://a.test/old': to('https://a.test/f'), 'https://a.test/f': FEED() }
  const s = await setup(web)
  s.source('https://a.test/f')
  const first = await s.subscribe('https://a.test/old', { commandId: 'same' })
  expect(first.status).toBe(201)
  web['https://a.test/old'] = down
  const again = await s.subscribe('https://a.test/old', { commandId: 'same' })
  expect(again.body).toEqual(first.body)
  expect((await s.subscribe('https://a.test/else', { commandId: 'same' })).status).toBe(409)
})

test('an address that forwards to a feed already here joins it, also when that feed is a stop in between', async () => {
  const s = await setup({ 'https://a.test/a': to('https://b.test/b'), 'https://b.test/b': to('https://c.test/c'), 'https://c.test/c': FEED() })
  s.source('https://b.test/b')
  expect((await s.subscribe('https://a.test/a')).body.subscription.url).toBe('https://b.test/b')
  expect(s.sources()).toEqual(['https://b.test/b'])
  expect(s.followed()).toEqual(['https://b.test/b'])
})

test('a choice that forwards to a feed already here carries that feed\'s address', async () => {
  const s = await setup({ 'https://a.test/': PAGE('/old'), 'https://a.test/old': to('https://b.test/b'), 'https://b.test/b': FEED() })
  s.source('https://b.test/b')
  expect((await s.subscribe('https://a.test/')).body.choices.map((c: { url: string }) => c.url)).toEqual(['https://b.test/b'])
})

test('an address that a stranger\'s feed forwards to is not theirs', async () => {
  const s = await setup({ 'https://news.test/feed': FEED() })
  s.source('https://evil.test/f', 'allowed', ['https://news.test/feed'])
  expect((await s.subscribe('https://news.test/feed')).body.subscription.url).toBe('https://news.test/feed')
  expect(s.followed()).not.toContain('https://evil.test/f')
  s.source('https://worse.test/f', 'blocked', ['https://news.test/other'])
  s.fetchFn.mockImplementation(async () => new Response(FEED()))
  expect((await s.subscribe('https://news.test/other')).status).toBe(201)
})

test('an address without https:// is taken as https, with the same command as the full one', async () => {
  const s = await setup({ 'https://a.test/f': FEED() })
  const first = await s.subscribe(' a.test/f ', { commandId: 'same' })
  expect(first).toMatchObject({ status: 201, body: { subscription: { url: 'https://a.test/f' } } })
  expect((await s.subscribe('https://a.test/f', { commandId: 'same' })).body).toEqual(first.body)
})

test('the page and the feed of somebody here are followed as that person', async () => {
  const s = await setup({})
  const bob = (await s.me(await s.register('bob@x.test'))).user
  const own = `${PUB}/u/${bob.handle}/feed.xml`
  s.fetchFn.mockImplementation(async (u) => new Response(String(u) === own ? FEED() : PAGE(`/u/${bob.handle}/feed.xml`)))
  const { choices } = (await s.subscribe(`${PUB}/u/${bob.handle}`)).body
  expect(choices[0].url).toBe(own)
  expect(await s.subscribe(own, { check: false })).toMatchObject({ status: 201, body: { follow: { handle: bob.handle } } })
  expect(await s.subscribe(own.replace('https://', ''))).toMatchObject({ status: 200, body: { follow: { handle: bob.handle } } })
  expect(s.sources()).toEqual([])
})

test('an answer that may change can be forced, a missing page not', async () => {
  const s = await setup({ 'https://a.test/down': down })
  expect((await s.subscribe('https://a.test/down')).body).toMatchObject({ reason: 'no_answer', canForce: true })
  expect((await s.subscribe('https://a.test/gone')).body).toMatchObject({ reason: 'not_found', status: 404, canForce: false })
})

test('the 31st check in an hour answers 429; what needs no check still works', async () => {
  const s = await setup({ 'https://a.test/f': FEED() })
  for (let i = 0; i < 30; i++) expect((await s.subscribe('https://a.test/f')).status).toBeLessThan(300)
  expect(await s.subscribe('https://a.test/f')).toEqual({ status: 429, body: { error: 'too many addresses checked; try again in an hour' } })
  expect((await s.subscribe('https://a.test/f', { check: false })).status).toBe(200)
})

test('an OPML import counts everything it could not subscribe to in one number', async () => {
  const s = await setup({})
  s.source('https://blocked.test/f', 'blocked')
  s.connected('https://site.test/users/rss.xml')
  const opml = `<opml version="2.0"><body>${['https://blocked.test/f', 'https://site.test/users/rss.xml', 'https://inside.test/f'].map((u) => `<outline type="rss" text="f" xmlUrl="${u}"/>`).join('')}</body></opml>`
  const res = await s.app.request('/me/follows/opml', { method: 'POST', headers: { cookie: s.cookie, 'x-rsc-command-id': 'o' }, body: opml })
  expect(await res.json()).toEqual({ localFollowed: 0, active: 0, pending: 0, unavailable: 3, notSubscribable: 0, capSkipped: 0 })
})

test('Add instance refuses a page and names its feeds; a feed connects; one already here answers as before', async () => {
  const s = await setup({ 'https://site.test/': PAGE('/users/rss.xml'), 'https://site.test/users/rss.xml': FEED() })
  const boss = await s.admin()
  let n = 0
  const add = async (url: string) => {
    const res = await s.send('POST', '/admin/sources', boss, { url, attributionMode: 'aggregate', category: 'other', commandId: `a${++n}` })
    return { status: res.status, body: await res.json() }
  }
  expect(await add('https://site.test/')).toMatchObject({ status: 422, body: { reason: null, choices: [{ url: 'https://site.test/users/rss.xml' }] } })
  expect(s.sources()).toEqual([])
  expect((await add('https://site.test/users/rss.xml')).status).toBe(201)
  s.fetchFn.mockClear()
  expect(await add('https://site.test/users/rss.xml')).toEqual({ status: 409, body: { error: 'federation already exists' } })
  expect((await add('not an address')).status).toBe(400)
  expect(s.fetchFn).not.toHaveBeenCalled()
})

test('the ops route connects without a request', async () => {
  const s = await setup({})
  const res = await s.app.request('/ops/sources/federation', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer secret' },
    body: JSON.stringify({ url: 'https://site.test/users/rss.xml', attributionMode: 'aggregate', category: 'other', commandId: 'x' }),
  })
  expect(res.status).toBe(201)
  expect(s.fetchFn).not.toHaveBeenCalled()
})

const failing = (s: Awaited<ReturnType<typeof setup>>, url: string) =>
  s.repo.raw.prepare(`INSERT INTO source_health_v2 (source_id, consecutive_failures) VALUES (?, 3)`).run(url)

test('an address a dead feed once forwarded to is followed by itself, unless that feed is blocked or connected', async () => {
  const s = await setup({ 'https://a.test/new': FEED() })
  s.source('https://a.test/old', 'allowed', ['https://a.test/new'])
  expect((await s.subscribe('https://a.test/new')).body.subscription.url).toBe('https://a.test/old') // still forwards
  failing(s, 'https://a.test/old')
  expect((await s.subscribe('https://a.test/new')).body.subscription.url).toBe('https://a.test/new')
  // The old feed no longer owns it: removing and blocking that one must not take this one along.
  expect(s.repo.raw.prepare('SELECT count(*) FROM source_aliases_v2').pluck().get()).toBe(0)
  s.source('https://blocked.test/f', 'blocked', ['https://blocked.test/new'])
  failing(s, 'https://blocked.test/f')
  s.connected('https://site.test/f')
  s.repo.raw.prepare(`INSERT INTO source_aliases_v2 (url, source_id, created_at) VALUES ('https://site.test/new', 'https://site.test/f', '2026')`).run()
  failing(s, 'https://site.test/f')
  for (const url of ['https://blocked.test/new', 'https://site.test/new']) expect((await s.subscribe(url)).body).toEqual(UNAVAILABLE)
})

test('two choices that are one feed here are one choice', async () => {
  const s = await setup({ 'https://a.test/': PAGE('/f', '/b'), 'https://a.test/f': FEED(), 'https://a.test/b': to('https://a.test/new'), 'https://a.test/new': FEED() })
  s.source('https://a.test/f', 'allowed', ['https://a.test/new'])
  expect((await s.subscribe('https://a.test/')).body.choices.map((c: { url: string }) => c.url)).toEqual(['https://a.test/f'])
})

test('a #fragment does not hide a removed address', async () => {
  const s = await setup({ 'https://a.test/': PAGE('/f', 'https://removed.test/f#x', '/sent'), 'https://a.test/f': FEED(), 'https://a.test/sent': to('https://removed.test/f#y') })
  s.fetchFn.mockClear()
  s.removed('https://removed.test/f')
  const { choices } = (await s.subscribe('https://a.test/')).body
  expect(choices.map((c: { reason: string | null }) => c.reason)).toEqual([null, 'unavailable', 'unavailable'])
  expect(s.asked().filter((u) => u.includes('removed'))).toEqual([])
})
