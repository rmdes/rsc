import { test, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createWebsiteClient, websiteAddress } from '../src/domain/website-login.ts'
import { readPageLogin } from '../src/domain/read-page.ts'
import { makeTestApp } from './approval-helper.ts'
import { cookieJar, uniqueIp } from './auth-helper.ts'

const WEB = 'http://web.test'
const ANN = 'https://ann.example/'

// An internet with login servers. `says`: the address a server vouches for.
function internet() {
  const pages: Record<string, { html?: string; link?: string; to?: string; json?: unknown; status?: number }> = {}
  const servers: Record<string, { says: unknown; codes: Map<string, { challenge: string; to: string }>; status?: number }> = {}
  const asked: { url: string; method: string; body: string }[] = []
  const site = (host: string, says: unknown = `https://${host}/`, over: Record<string, unknown> = {}) => {
    pages[`https://${host}/`] = { link: '</meta>; rel="indieauth-metadata"' } // in the header: no page thread, so quick
    pages[`https://${host}/meta`] = { json: { issuer: `https://${host}`, authorization_endpoint: `https://${host}/auth`, ...over } }
    servers[`https://${host}/auth`] = { says, codes: new Map() }
  }
  const fetchFn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input)
    asked.push({ url, method: init.method ?? 'GET', body: String(init.body ?? '') })
    if (init.method === 'POST') {
      const server = servers[url]
      if (!server) return new Response('', { status: 404 })
      if (server.status) return new Response('', { status: server.status })
      const form = new URLSearchParams(String(init.body))
      const issued = server.codes.get(form.get('code')!)
      server.codes.delete(form.get('code')!)
      if (createHash('sha256').update(form.get('code_verifier')!).digest('base64url') !== issued?.challenge || form.get('redirect_uri') !== issued.to) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({ me: server.says })
    }
    const p = pages[url]
    if (!p) return new Response('', { status: 404 })
    if (p.to) return new Response(null, { status: 301, headers: { location: p.to } })
    if (p.json !== undefined) return Response.json(p.json)
    return new Response(p.html ?? '', { status: p.status ?? 200, headers: { 'content-type': 'text/html', ...(p.link ? { link: p.link } : {}) } })
  }) as unknown as typeof fetch
  const client = createWebsiteClient({ fetchFn, lookupFn: async (h) => [{ address: h === 'inside.example' ? '10.0.0.1' : '93.184.216.34' }], readPageLogin })
  // What the person does on their own site: approve. Returns the address they are sent back to.
  const approve = (to: string, over: Record<string, string | null> = {}) => {
    const u = new URL(to)
    const code = `code-${Math.random()}`
    servers[`${u.origin}${u.pathname}`]!.codes.set(code, { challenge: u.searchParams.get('code_challenge')!, to: u.searchParams.get('redirect_uri')! })
    const back = new URL(u.searchParams.get('redirect_uri')!)
    for (const [k, v] of Object.entries({ code, state: u.searchParams.get('state'), iss: u.origin, ...over })) if (v !== null) back.searchParams.set(k, v)
    return back.pathname + back.search
  }
  return { pages, servers, asked, site, client, approve }
}

async function setup() {
  const net = internet()
  net.site('ann.example')
  const t = await makeTestApp({ website: net.client })
  const browser = (cookie = '') => {
    const jar = cookieJar()
    let first = cookie
    const ip = uniqueIp()
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await t.app.request(path, { method, headers: { origin: WEB, 'x-forwarded-for': ip, 'content-type': 'application/json', cookie: [first, jar.header()].filter(Boolean).join('; ') }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      if (res.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c))) first = ''
      jar.absorb(res)
      return res
    }
    const start = (website: string, add = false) => call('POST', '/api/auth/website/start', { website, add })
    // Start, approve, come back. Returns where RSC sends the person.
    const go = async (website: string, add = false, over: Record<string, string | null> = {}) => {
      const res = await start(website, add)
      if (!res.ok) return ((await res.json()) as { code: string }).code
      const back = await call('GET', net.approve(((await res.json()) as { url: string }).url, over))
      expect(back.status).toBe(302)
      return back.headers.get('location')!.replace(WEB, '')
    }
    const who = async () => ((await (await call('GET', '/api/auth/get-session')).json()) as { user: { email: string } } | null)?.user.email ?? null
    const status = async () => (await call('GET', '/api/auth/website')).json() as Promise<{ website: { url: string; usedAt: string | null } | null; offer: string | null }>
    return { call, start, go, who, status }
  }
  const member = async (email: string) => browser(await t.register(email))
  return { ...t, net, browser, member }
}
const at = (outcome: string, site = ANN) => `?website=${outcome}&site=${encodeURIComponent(site)}`

test('a member adds the website once, and it opens that account from then on', async () => {
  const s = await setup()
  const ann = await s.member('ann@x.test')
  s.sent.length = 0
  expect(await ann.go('ann.example', true)).toBe(`/settings/website${at('added')}`)
  expect(s.sent.map((m) => [m.to, m.text.includes(ANN)])).toEqual([['ann@x.test', true]])
  expect(await ann.status()).toMatchObject({ website: { url: ANN, usedAt: null }, offer: null })

  const elsewhere = s.browser()
  expect(await elsewhere.go('http://Ann.example')).toBe('/')
  expect(await elsewhere.who()).toBe('ann@x.test')
  expect((await elsewhere.status()).website!.usedAt).not.toBeNull()

  await ann.call('POST', '/api/auth/website/remove', {})
  expect((await ann.status()).website).toBeNull()
  expect(await s.browser().go('ann.example')).toBe(`/login${at('nobody')}`)
})

test('it never creates an account', async () => {
  const s = await setup()
  const before = s.repo.raw.prepare(`SELECT count(*) FROM user`).pluck().get()
  const b = s.browser()
  expect(await b.go('ann.example')).toBe(`/login${at('nobody')}`)
  expect(await b.who()).toBeNull()
  expect(s.repo.raw.prepare(`SELECT count(*) FROM user`).pluck().get()).toBe(before)
})

test('one website per member, one member per website; not for guests or without a session', async () => {
  const s = await setup()
  s.net.site('second.example')
  const [ann, bob] = [await s.member('ann@x.test'), await s.member('bob@x.test')]
  await ann.go('ann.example', true)
  expect(await bob.go('ann.example', true)).toBe(`/settings/website${at('taken')}`)
  expect(await ann.go('second.example', true)).toBe('has-one')
  expect((await bob.status()).website).toBeNull()
  expect(await s.browser().go('ann.example', true)).toBe('not-logged-in')
  expect(await s.browser(await s.guest()).go('ann.example', true)).toBe('not-logged-in')
})

test('only the browser that started can finish, once', async () => {
  const s = await setup()
  const mallory = await s.member('mallory@x.test')
  s.net.site('mallory.example')
  await mallory.go('mallory.example', true)
  // Mallory starts, approves, and sends the way back to somebody else.
  const link = s.net.approve(((await (await mallory.start('mallory.example')).json()) as { url: string }).url)
  const victim = s.browser()
  expect((await victim.call('GET', link)).headers.get('location')).toBe(`${WEB}/login?website=expired`)
  expect(await victim.who()).toBeNull()
  // The same for adding: a link opened in another member's browser adds nothing there.
  const other = await s.member('other@x.test')
  s.net.site('third.example')
  const fourth = await s.member('fourth@x.test')
  const add = s.net.approve(((await (await fourth.start('third.example', true)).json()) as { url: string }).url)
  await other.call('GET', add)
  expect((await other.status()).website).toBeNull()
  // Used up by the first try.
  const b = s.browser()
  const url = ((await (await b.start('mallory.example')).json()) as { url: string }).url
  const once = s.net.approve(url)
  expect((await b.call('GET', once)).headers.get('location')).toBe(`${WEB}/`)
  expect((await b.call('GET', once)).headers.get('location')).toBe(`${WEB}/login?website=expired`)
})

test('logged out, or somebody else logged in, before coming back: nothing is added', async () => {
  const s = await setup()
  const ann = await s.member('ann@x.test')
  const url = ((await (await ann.start('ann.example', true)).json()) as { url: string }).url
  s.repo.raw.prepare(`DELETE FROM session`).run()
  expect((await ann.call('GET', s.net.approve(url))).headers.get('location')).toBe(`${WEB}/settings/website${at('expired')}`)
  expect(s.repo.raw.prepare(`SELECT count(*) FROM account WHERE providerId = 'website'`).pluck().get()).toBe(0)
})

test('a server cannot speak for a website that does not name it', async () => {
  const s = await setup()
  await (await s.member('ann@x.test')).go('ann.example', true)
  for (const says of [ANN, 'https://ann.example', 'http://ann.example/', 'https://ann.example/x', 'nonsense', null, ['https://ann.example/'], 'https://gone.example/']) {
    s.net.site('evil.example', says)
    const b = s.browser()
    expect([says, await b.go('evil.example')]).toEqual([says, expect.stringMatching(/^\/login\?website=(refused|unreachable)&/)])
    expect(await b.who()).toBeNull()
  }
  // Nor by copying the honest server's address: the code is not one of that server.
  s.net.pages['https://evil.example/meta'] = { json: { issuer: 'https://ann.example', authorization_endpoint: 'https://evil.example/auth' } }
  expect(await s.browser().go('evil.example')).toBe('no-login')
})

// Mallory has the victim start with Mallory's site, passes them on to their own login server with
// the challenge of a login Mallory started, and gets the code when RSC redeems it with Mallory.
test.each([
  ['a server without a description', { link: '<https://mallory.example/auth>; rel="authorization_endpoint"' }, 'https://ann.example'],
  ['the name of the honest server', { link: '<https://ann.example/mallory>; rel="indieauth-metadata"' }, 'https://ann.example'],
  ['servers that never send iss', { link: '<https://mallory.example/meta>; rel="indieauth-metadata"' }, null],
])('a code cannot be carried from one login server to another: %s', async (_name, page, iss) => {
  for (const forwarded of ['the way back of the victim', 'the way back of Mallory']) {
    const s = await setup()
    await (await s.member('ann@x.test')).go('ann.example', true)
    s.net.site('mallory.example')
    s.net.pages['https://mallory.example/'] = page
    s.net.pages['https://ann.example/mallory'] = { json: { issuer: 'https://ann.example', authorization_endpoint: 'https://mallory.example/auth' } }
    const [mallory, ann] = [s.browser(), s.browser()]
    const hers = new URL(((await (await mallory.start('ann.example')).json()) as { url: string }).url)
    const theirs = new URL(((await (await ann.start('mallory.example')).json()) as { url: string }).url)
    expect(theirs.origin).toBe('https://mallory.example')
    const passedOn = new URL(hers)
    passedOn.searchParams.set('state', theirs.searchParams.get('state')!)
    if (forwarded === 'the way back of the victim') passedOn.searchParams.set('redirect_uri', theirs.searchParams.get('redirect_uri')!)
    const back = s.net.approve(passedOn.href, { iss })
    await ann.call('GET', back)
    expect(await ann.who()).toBeNull()
    // Mallory has the code, sent by RSC or not, and brings it to the login Mallory started.
    const code = new URL(back, WEB).searchParams.get('code')!
    const mine = new URL(hers.searchParams.get('redirect_uri')!)
    for (const [k, v] of Object.entries({ code, state: hers.searchParams.get('state')!, ...(iss ? { iss } : {}) })) mine.searchParams.set(k, v)
    if (forwarded === 'the way back of Mallory') expect(s.net.asked.filter((a) => a.method === 'POST' && a.url.includes('mallory'))).toEqual([])
    else {
      await mallory.call('GET', mine.pathname + mine.search)
      expect(await mallory.who()).toBeNull()
    }
  }
})

test('two members who come back at once with one website: one gets it', async () => {
  const s = await setup()
  const both = [await s.member('ann@x.test'), await s.member('bob@x.test')]
  const backs: string[] = []
  for (const b of both) backs.push(s.net.approve(((await (await b.start('ann.example', true)).json()) as { url: string }).url))
  const ends = await Promise.all(both.map((b, i) => b.call('GET', backs[i]!)))
  expect(ends.map((r) => new URL(r.headers.get('location')!).searchParams.get('website')).sort()).toEqual(['added', 'taken'])
  // and one member with two websites
  s.net.site('b1.example'); s.net.site('b2.example')
  const cy = await s.member('cy@x.test')
  const urls = [((await (await cy.start('b1.example', true)).json()) as { url: string }).url]
  await cy.call('GET', s.net.approve(urls[0]!))
  expect(s.repo.raw.prepare(`SELECT count(*) FROM account WHERE providerId = 'website'`).pluck().get()).toBe(2)
})

test('a server for several sites may answer with another one that names it too', async () => {
  const s = await setup()
  s.net.site('host.example', 'https://ann.host.example/')
  s.net.pages['https://ann.host.example/'] = { link: '<https://host.example/meta>; rel="indieauth-metadata"' }
  const ann = await s.member('ann@x.test')
  expect(await ann.go('host.example', true)).toBe(`/settings/website${at('added', 'https://host.example/')}`)
  expect((await ann.status()).website!.url).toBe('https://ann.host.example/')
})

test('the answer must come from the server that was asked, and be a yes', async () => {
  const s = await setup()
  await (await s.member('ann@x.test')).go('ann.example', true)
  const refused = `/login${at('refused')}`
  expect(await s.browser().go('ann.example', false, { iss: 'https://evil.example' })).toBe(refused)
  expect(await s.browser().go('ann.example', false, { code: null, error: 'access_denied' })).toBe(refused)
  expect(await s.browser().go('ann.example', false, { code: 'made-up' })).toBe(refused)
  // Without iss: fine for a server that never promised it, not for one that did.
  expect(await s.browser().go('ann.example', false, { iss: null })).toBe('/')
  s.net.pages['https://ann.example/meta'] = { json: { issuer: 'https://ann.example', authorization_endpoint: 'https://ann.example/auth', authorization_response_iss_parameter_supported: true } }
  expect(await s.browser().go('ann.example', false, { iss: null })).toBe(refused)
  s.net.servers['https://ann.example/auth']!.status = 503
  expect(await s.browser().go('ann.example')).toBe(`/login${at('unreachable')}`)
})

test('RSC asks for the address only, with PKCE, and says who it is', async () => {
  const s = await setup()
  const { url } = (await (await s.browser().start('ann.example')).json()) as { url: string }
  const q = Object.fromEntries(new URL(url).searchParams)
  expect(q).toMatchObject({ response_type: 'code', client_id: `${WEB}/client-metadata.json`, redirect_uri: expect.stringMatching(/^http:\/\/web\.test\/api\/auth\/website\/callback\/[0-9a-f]{32}$/), code_challenge_method: 'S256', me: ANN })
  expect(q).not.toHaveProperty('scope')
})

test('where the login server is named', async () => {
  const net = internet()
  net.site('ann.example')
  const server = { endpoint: 'https://ann.example/auth', issuer: 'https://ann.example' }
  const found = (page: (typeof net.pages)[string]) => {
    net.pages['https://p.example/'] = page
    return net.client.discover('https://p.example/').catch((e) => e.code)
  }
  const META = 'https://ann.example/meta'
  expect(await found({ html: `<head><link rel="indieauth-metadata" href="${META}"></head>` })).toMatchObject(server)
  expect(await found({ link: `<${META}>; rel="indieauth-metadata"` })).toMatchObject(server)
  expect(await found({ html: `<head><link rel=authorization_endpoint href="/a?x=1"></head>` })).toMatchObject({ endpoint: 'https://p.example/a?x=1', issuer: null })
  expect(await found({ to: ANN })).toMatchObject({ ...server, me: ANN })
  // Not in the text of a page, where others may write; and never without https.
  for (const html of ['<body><link rel="indieauth-metadata" href="https://ann.example/meta">', `<body><p><link rel="authorization_endpoint" href="https://ann.example/auth">`, '<head><link rel="authorization_endpoint" href="http://p.example/a"></head>', '<head><link rel="authorization_endpoint" href="javascript:1"></head>', 'text', '']) {
    expect([html, await found({ html })]).toEqual([html, 'no-login'])
  }
  for (const json of [null, [], { issuer: 'https://p.example' }, { issuer: 'http://p.example', authorization_endpoint: 'https://p.example/a' }]) {
    net.pages['https://p.example/m'] = { json }
    expect([json, await found({ html: '<head><link rel="indieauth-metadata" href="/m"></head>' })]).toEqual([json, 'no-login'])
  }
  expect(await found({ status: 500 })).toBe('unreachable')
  expect(await found({ to: 'http://p.example/x' })).toBe('unreachable')
  expect(await net.client.discover('https://inside.example/').catch((e) => e.code)).toBe('unreachable')
  expect(net.asked.some((a) => a.url.includes('inside.example'))).toBe(false)
})

test('addresses as people type them', () => {
  for (const [typed, url] of [['ann.example', ANN], [' HTTP://ANN.example ', ANN], ['https://ann.example/~ann#x', 'https://ann.example/~ann'], ['ann.example.', ANN], ['bücher.example', 'https://xn--bcher-kva.example/'],
    ['', null], [null, null], ['ann', null], ['localhost', null], ['ann@x.test', null], ['https://u:p@ann.example/', null], ['ann.example:8443', null], ['127.0.0.1', null], ['http://2130706433/', null], ['[::1]', null], ['ftp://ann.example', null], ['ann.example/a/../b', null]] as const) {
    expect([typed, websiteAddress(typed)]).toEqual([typed, url])
  }
})

test('a front page that is verified on the profile is offered, nothing else', async () => {
  const s = await setup()
  const ann = await s.member('ann@x.test')
  const id = (await (await ann.call('GET', '/me')).json()).user.id
  const link = (url: string, position: number, verified: string | null) => s.repo.raw.prepare(`INSERT INTO profile_links (user_id, position, url, verified_at) VALUES (?, ?, ?, ?)`).run(id, position, url, verified)
  link('https://no.example/', 0, null)
  link('https://github.example/ann', 1, '2026')
  expect((await ann.status()).offer).toBeNull()
  link(ANN, 2, '2026')
  expect((await ann.status()).offer).toBe(ANN)
  expect(await s.browser().go('ann.example')).toBe(`/login${at('nobody')}`)
})

test('starts are limited, for one address and for the site', async () => {
  const s = await setup()
  s.net.pages[ANN] = { link: '</meta>; rel="indieauth-metadata"' } // no page to read, so this is quick
  const b = s.browser()
  const answers: number[] = []
  for (let i = 0; i < 21; i++) answers.push((await b.start('ann.example')).status)
  expect(answers.filter((x) => x === 200)).toHaveLength(20)
  expect(answers.at(-1)).toBe(429)
  for (let i = 0; i < 100; i++) await s.browser().start('ann.example')
  expect((await s.browser().start('ann.example')).status).toBe(429)
  // Strangers cannot use up what members have for adding.
  const ann = await s.member('ann@x.test')
  expect((await ann.start('ann.example', true)).status).toBe(200)
})

test('an account that is deleted takes its website along', async () => {
  const s = await setup()
  const ann = await s.member('ann@x.test')
  await ann.go('ann.example', true)
  s.repo.deleteAuthRows(s.repo.raw.prepare(`SELECT id FROM user WHERE email = 'ann@x.test'`).pluck().get() as string)
  expect(await s.browser().go('ann.example')).toBe(`/login${at('nobody')}`)
})
