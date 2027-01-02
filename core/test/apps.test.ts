// Posting from apps: the login for them and Micropub (plan 2026-12-31-apps).
import { createHash, randomBytes } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { createApp } from '../src/api/app.ts'
import { appAddress, createAppReader, mayGoBack } from '../src/apps/client.ts'
import { Apps } from '../src/apps/store.ts'
import { APP_PAGE, createPageFetcher } from '../src/domain/fetch-page.ts'
import { readPageApp } from '../src/domain/read-page.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { NetworkStore } from '../src/networks/store.ts'
import type { Network } from '../src/networks/types.ts'
import { feedItem, makeTestApp, PUB } from './approval-helper.ts'
import { uniqueIp } from './auth-helper.ts'
import { smallPicture } from './picture-helper.ts'

const PLUME = 'https://plume.example/app/', BACK = 'https://abcdef.ext.example/'
const HTML = { 'content-type': 'text/html' }
const lookupFn = async (host: string) => [{ address: host === 'inside.example' ? '10.0.0.1' : '93.184.216.34' }]
const VERIFIER = 'v'.repeat(50), CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

async function setup() {
  const t = await makeTestApp(), raw = t.repo.raw, net = new NetworkStore(raw), apps = new Apps(raw, net.devices)
  const pages: Record<string, string | (() => Response)> = {
    [PLUME]: `<html><head><title>Plume page</title><link rel="redirect_uri" href="${BACK}"><link rel="redirect_uri" href="/back"></head><body><a rel="redirect_uri" href="https://evil.example/">x</a><div class="h-app"><img class="u-logo" src="l.png"><a class="p-name u-url" href="${PLUME}">Plume &lt;b&gt;</a></div></body></html>`,
    'https://far.example/1': '<html><head><title>Far</title><meta property="og:title" content="Far away"></head><body><p>x</p></body></html>',
  }
  const fetchFn = vi.fn(async (u: string | URL | Request) => { const p = pages[String(u)]; return p === undefined ? new Response('no', { status: 404, headers: HTML }) : typeof p === 'string' ? new Response(p, { headers: HTML }) : p() }) as unknown as typeof fetch
  const sendCopies = vi.fn(), editCopies = vi.fn(), removeCopies = vi.fn(async () => []), none = { begin: vi.fn(), finish: vi.fn(), signOut: vi.fn(), clientMetadata: () => ({}) }
  const app = createApp({
    service: t.service, token: 'secret', auth: t.auth, users: t.repo, feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false },
    sources: { service: createSourceService(t.repo, PUB), repo: t.repo.sources }, logical: { store: t.store, acquisition: createAcquisition({ db: t.db }) },
    profiles: { fetchPage: createPageFetcher({ fetchFn, lookupFn, isTombstoned: () => false }), fetchJson: async () => ({ kind: 'gone' }), fetchPicture: async (url: string) => (url === 'https://far.example/a.jpg' ? { ok: smallPicture } : { why: 'no answer' }) } as never,
    networks: { store: net, on: { publicUrl: PUB, mastodon: none, bluesky: none, site: none, worker: { sendCopies, editCopies, removeCopies, disconnect: vi.fn() } } as never },
    apps: { apps, readApp: createAppReader({ fetchPage: createPageFetcher({ fetchFn, lookupFn, isTombstoned: () => false }, APP_PAGE), readPage: readPageApp }) },
  })
  const member = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, new Date().toISOString())
    return { ...(await t.repo.getUser(user.id))!, cookie, unlock: randomBytes(32).toString('base64url') }
  }
  type Who = Awaited<ReturnType<typeof member>>
  const ann = await member('ann')
  const web = async (method: string, path: string, body?: unknown, who: Pick<Who, 'cookie'> & { unlock?: string } = ann) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), cookie: who.cookie, ...(who.unlock && { 'x-rsc-unlock': who.unlock }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: res.status, body: await res.json() as any }
  }
  const ask = (over: object = {}) => ({ response_type: 'code', client_id: PLUME, redirect_uri: BACK, state: 'st', scope: 'create update delete media', code_challenge: CHALLENGE, code_challenge_method: 'S256', me: `${PUB}/u/ann`, ...over })
  const allow = (over: object = {}, who?: Who, asked = ask()) => web('POST', '/me/apps/allow', { asked, rights: ['create', 'update', 'delete', 'media'], networks: true, ...over }, who)
  const token = async (form: Record<string, string>, path = '/indieauth/token') => {
    const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'chrome-extension://abc' }, body: new URLSearchParams(form).toString() })
    return { status: res.status, body: await res.json() as any, headers: res.headers }
  }
  const redeem = (code: string, over: Record<string, string> = {}) => token({ grant_type: 'authorization_code', code, client_id: PLUME, redirect_uri: BACK, code_verifier: VERIFIER, ...over })
  const codeOf = (url: string) => new URL(url).searchParams.get('code')!
  const connect = async (over: object = {}, who?: Who) => (await redeem(codeOf((await allow(over, who)).body.url))).body.access_token as string
  // As an app does it.
  const mp = async (key: string, body?: unknown, path = '/micropub') => {
    const isForm = body instanceof FormData || body instanceof URLSearchParams
    const res = await app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(key && { authorization: `Bearer ${key}` }), ...(body !== undefined && !isForm && { 'content-type': 'application/json' }), ...(body instanceof URLSearchParams && { 'content-type': 'application/x-www-form-urlencoded' }) }, ...(body === undefined ? {} : { body: body instanceof FormData ? body : isForm ? String(body) : JSON.stringify(body) }) })
    const text = await res.text(), at = res.headers.get('location')
    return { status: res.status, at, id: at?.startsWith(`${PUB}/post/`) ? at.slice(`${PUB}/post/`.length) : '', body: text.startsWith('{') ? JSON.parse(text) : text }
  }
  const make = (key: string, properties: object, type = 'h-entry') => mp(key, { type: [type], properties })
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
  const link = (network: Network, who: Who = ann) => net.put(net.devices.key(who.id, who.unlock, { name: 'PC', session: 's' }, true)!, { memberId: who.id, network, accountId: '1', address: network === 'site' ? 'ann.example' : 'ann@m.example', server: 'https://m.example', limit: 500 }, { token: `T-${network}` })
  return { ...t, raw, net, apps, app, pages, fetchFn, sendCopies, editCopies, removeCopies, member, ann, web, ask, allow, token, redeem, codeOf, connect, mp, make, item, link }
}

// ---- the login ------------------------------------------------------------------------

test('there and back: what the app is told, and whose account it is', async () => {
  const s = await setup()
  const meta = await (await s.app.request('/.well-known/oauth-authorization-server')).json() as any
  expect(meta).toMatchObject({ issuer: `${PUB}/`, authorization_endpoint: `${PUB}/indieauth/auth`, token_endpoint: `${PUB}/indieauth/token`, code_challenge_methods_supported: ['S256'] })
  expect((await s.web('POST', '/me/apps/ask', s.ask())).body).toEqual({ name: 'Plume <b>', place: 'plume.example/app', rights: ['create', 'update', 'delete', 'media'], other: [], no: `${BACK}?error=access_denied&state=st&iss=${encodeURIComponent(`${PUB}/`)}` })
  const { url } = (await s.allow({ rights: ['create', 'media', 'other'] })).body, back = new URL(url)
  expect([back.origin, back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual([new URL(BACK).origin, 'st', `${PUB}/`])
  const got = await s.redeem(s.codeOf(url))
  expect(got).toMatchObject({ status: 200, body: { token_type: 'Bearer', scope: 'create media', me: `${PUB}/u/${s.ann.handle}`, access_token: expect.stringMatching(/^rsc_app_/) } })
  expect(got.headers.get('cache-control')).toBe('no-store')
  // The page of the app is read once for both.
  expect(s.fetchFn).toHaveBeenCalledTimes(1)
  expect((await s.web('GET', '/me/apps')).body.apps).toMatchObject([{ name: 'Plume <b>', place: 'plume.example/app', rights: ['create', 'media'], networks: false }])
  const stored = JSON.stringify(s.raw.prepare('SELECT * FROM apps').all())
  expect(stored).not.toContain(got.body.access_token)
  expect(stored).not.toContain(got.body.access_token.slice(8))
})

test('a code is for one use, for this app, this way back and this proof', async () => {
  const s = await setup(), code = async () => s.codeOf((await s.allow()).body.url)
  const once = await code()
  expect((await s.redeem(once)).status).toBe(200)
  for (const [c, over] of [[once, {}], [await code(), { client_id: 'https://other.example/' }], [await code(), { redirect_uri: 'https://plume.example/back' }], [await code(), { code_verifier: 'wrong' }], [await code(), { code_verifier: '' }], ['', {}]] as const) {
    expect((await s.redeem(c, over)).body.error, JSON.stringify(over)).toBe('invalid_grant')
  }
  // A wrong try uses it up.
  const tried = await code()
  await s.redeem(tried, { code_verifier: 'wrong' })
  expect((await s.redeem(tried)).status).toBe(400)
  const late = await code()
  vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] })
  expect((await s.redeem(late)).status).toBe(400)
  vi.useRealTimers()
  expect((await s.token({ grant_type: 'password' })).body.error).toBe('unsupported_grant_type')
})

test('an address nobody vouched for gets nothing, not even an error', async () => {
  const s = await setup(), no = async (over: object) => (await s.allow({}, undefined, s.ask(over))).body
  for (const redirect_uri of ['https://evil.example/', `${BACK}more`, 'javascript:alert(1)', 'https://plume.example.evil.example/', `${BACK}#x`, '', 5]) expect(await no({ redirect_uri }), String(redirect_uri)).toEqual({ error: 'back' })
  for (const client_id of ['http://plume.example/', 'https://127.0.0.1/', 'https://plume.example:8443/', 'https://u:p@plume.example/', 'plume.example', 'https://plume.example', undefined]) expect(await no({ client_id }), String(client_id)).toEqual({ error: 'app' })
  // Its own site needs no page to say so.
  expect((await no({ client_id: 'https://gone.example/', redirect_uri: 'https://gone.example/back' })).url).toContain('code=')
  expect(await no({ client_id: 'https://inside.example/', redirect_uri: 'https://other.example/' })).toEqual({ error: 'back' })
  // From here on the app is told.
  for (const [over, error] of [[{ response_type: 'token' }, 'unsupported_response_type'], [{ code_challenge: undefined }, 'invalid_request'], [{ code_challenge_method: 'plain' }, 'invalid_request'], [{ scope: 'mute' }, 'invalid_scope'], [{ scope: 'profile mute' }, 'invalid_scope']] as const) {
    const { error: kind, back } = await no(over)
    expect([kind, new URL(back).searchParams.get('error'), new URL(back).searchParams.get('state')], JSON.stringify(over)).toEqual(['request', error, 'st'])
  }
  expect(new URL((await s.allow({ rights: [] })).body.url).searchParams.get('error')).toBe('access_denied')
})

test('an app that says who it is in JSON; a page that leads to another site says nothing', async () => {
  const s = await setup()
  const app = 'https://json.example/client', said = (body: object) => () => Response.json(body)
  s.pages[app] = said({ client_id: app, client_name: 'Quill', redirect_uris: ['https://elsewhere.example/cb', 'https://x.example/#no', 5] })
  expect((await s.web('POST', '/me/apps/ask', s.ask({ client_id: app, redirect_uri: 'https://elsewhere.example/cb' }))).body).toMatchObject({ name: 'Quill', place: 'json.example/client' })
  const other = 'https://json.example/other'
  s.pages[other] = said({ client_id: app, client_name: 'Quill', redirect_uris: ['https://elsewhere.example/cb'] })
  expect((await s.web('POST', '/me/apps/ask', s.ask({ client_id: other, redirect_uri: 'https://elsewhere.example/cb' }))).body).toEqual({ error: 'back' })
  s.pages['https://json.example/moved'] = () => new Response(null, { status: 302, headers: { location: PLUME } })
  expect((await s.web('POST', '/me/apps/ask', s.ask({ client_id: 'https://json.example/moved' }))).body).toEqual({ error: 'back' })
  expect(mayGoBack(appAddress(PLUME)!, { name: null, redirects: ['myapp://back'] }, 'myapp://back')).toBe(true)
})

test('a site that only asks who somebody is: told that, and nothing to post with', async () => {
  const s = await setup(), who = { me: `${PUB}/u/${s.ann.handle}`, profile: { name: s.ann.displayName, url: `${PUB}/u/${s.ann.handle}` } }
  // As IndieLogin does it (events.indieweb.org): scope=profile, and the code at the token address.
  const login = async (scope: string | undefined, body: object = { rights: [], login: true }) => s.codeOf((await s.allow(body, undefined, s.ask({ scope, redirect_uri: 'https://plume.example/redirect/indieauth' }))).body.url)
  const at = (path: string, code: string, over = {}) => s.token({ grant_type: 'authorization_code', code, client_id: PLUME, redirect_uri: 'https://plume.example/redirect/indieauth', code_verifier: VERIFIER, ...over }, path)
  expect((await s.web('POST', '/me/apps/ask', s.ask({ scope: 'profile' }))).body).toMatchObject({ rights: [], place: 'plume.example/app' })
  expect(await at('/indieauth/token', await login('profile'))).toMatchObject({ status: 200, body: who })
  // Others ask for nothing, and take it where they asked.
  for (const scope of ['', undefined, 'profile email']) expect((await at('/indieauth/auth', await login(scope))).body).toEqual(who)
  expect((await s.web('GET', '/me/apps')).body.apps).toEqual([])
  const once = await login('profile')
  expect((await at('/indieauth/auth', once, { code_verifier: 'wrong' })).status).toBe(400)
  expect((await at('/indieauth/auth', once)).status).toBe(400)
  // Not without a yes, and a code for posting gives no name there.
  expect(await login('profile', { rights: ['create'] })).toBeNull()
  expect((await s.token({ grant_type: 'authorization_code', code: s.codeOf((await s.allow()).body.url), client_id: PLUME, redirect_uri: BACK, code_verifier: VERIFIER }, '/indieauth/auth')).status).toBe(400)
  const go = await s.app.request('/indieauth/auth?scope=profile&state=a%26b')
  expect([go.status, go.headers.get('location')]).toEqual([302, `${PUB}/apps/allow?scope=profile&state=a%26b`])
})

test('without an h-app the name is the page\'s title, up to its dash', async () => {
  const s = await setup()
  s.pages[PLUME] = '<html><head><title> Plume — Micropub for browsers</title></head></html>'
  expect((await s.web('POST', '/me/apps/ask', s.ask({ redirect_uri: 'https://plume.example/back' }))).body.name).toBe('Plume')
})

test('guests and people who wait cannot allow anything', async () => {
  const s = await setup(), eve = await s.member('eve', false), guest = { cookie: await s.guest() }
  for (const who of [eve, guest] as never[]) for (const path of ['/me/apps/ask', '/me/apps/allow']) expect((await s.web('POST', path, { asked: s.ask(), ...s.ask() }, who)).status).toBe(403)
  expect((await s.web('POST', '/me/apps/allow', {}, { cookie: '' })).status).toBe(401)
})

test('a removed app, a revoked key and a banned member post no more; another member removes nothing', async () => {
  const s = await setup(), key = await s.connect(), bob = await s.member('bob')
  const [{ id }] = (await s.web('GET', '/me/apps')).body.apps
  expect((await s.web('DELETE', `/me/apps/${id}`, undefined, bob)).status).toBe(404)
  expect((await s.make(key, { content: ['still'] })).status).toBe(201)
  expect((await s.web('DELETE', `/me/apps/${id}`)).status).toBe(200)
  expect(await s.make(key, { content: ['no'] })).toMatchObject({ status: 401, body: { error: 'invalid_token' } })
  for (const path of ['/indieauth/revoke', '/indieauth/token']) {
    const next = await s.connect()
    expect((await s.token({ action: 'revoke', token: next }, path)).status).toBe(200)
    expect((await s.make(next, { content: ['no'] })).status).toBe(401)
  }
  expect((await s.token({ token: 'nonsense' }, '/indieauth/revoke')).status).toBe(200)
  const last = await s.connect()
  s.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(s.ann.id)
  expect((await s.make(last, { content: ['no'] })).status).toBe(403)
})

// ---- posting ---------------------------------------------------------------------------

test('each type becomes what New makes', async () => {
  const s = await setup(), key = await s.connect(), far = await feedItem(s, 'https://bob.example/feed.xml', 'https://bob.example/1')
  const note = await s.make(key, { content: ['Hello *there*'], 'mp-slug': ['x'] })
  expect(note).toMatchObject({ status: 201, at: `${PUB}/post/${note.id}` })
  expect(s.item(note.id)).toMatchObject({ content: 'Hello *there*', title: null, selectedAuthor: { id: s.ann.id } })
  const kind = async (p: object) => s.item((await s.make(key, p)).id)
  expect(await kind({ name: ['Maps'], content: ['Forty.'] })).toMatchObject({ postKind: 'article', title: 'Maps', content: 'Forty.' })
  expect(await kind({ name: ['Only a name'] })).toMatchObject({ title: null, content: 'Only a name' })
  expect(await kind({ content: [{ html: '<p>Fish &amp; <b>chips</b> <a href="https://far.example/a_(b)">at [the] sea</a>, https://far.example/x</p><script>x</script><ul><li>one</li><li>&lt;b&gt;</li></ul>', value: 'Fish' }] }))
    .toMatchObject({ content: 'Fish & **chips** [at \\[the\\] sea](https://far.example/a_%28b%29), https://far.example/x\n\n- one\n- \\<b>' })
  expect(await kind({ content: ['Yes'], 'in-reply-to': ['https://bob.example/1'] })).toMatchObject({ postKind: 'reply', parentLogicalItemId: far })
  expect(await kind({ content: ['Yes'], 'in-reply-to': [`${PUB}/post/${note.id}`] })).toMatchObject({ parentLogicalItemId: note.id })
  expect(await kind({ content: ['Yes'], 'in-reply-to': [{ type: ['h-cite'], properties: { url: ['https://far.example/1'], name: ['x'] } }] })).toMatchObject({ postKind: 'reply', replyAddress: 'https://far.example/1', pageCard: { title: 'Far away' } })
  for (const [name, does] of [['like-of', 'like'], ['repost-of', 'repost'], ['bookmark-of', 'bookmark']]) {
    // Plume sends the title of the page as the name.
    const { id } = await s.make(key, { [name]: ['https://bob.example/1'], name: ['The page'] })
    expect(s.item(id)).toMatchObject({ postKind: does, content: '', title: null, act: { does, words: false, item: { id: far } } })
    expect(await s.make(key, { [name]: ['https://bob.example/1'] })).toMatchObject({ status: 201, id })
  }
  expect(await kind({ content: ['Look'], 'quotation-of': ['https://far.example/1'], 'in-reply-to': ['https://far.example/1'] })).toMatchObject({ postKind: 'quote', act: { url: 'https://far.example/1' } })
  expect(await kind({ content: ['Listen'], audio: ['https://far.example/a.mp3'] })).toMatchObject({ content: 'Listen\n\nhttps://far.example/a.mp3' })
})

test('an RSVP, changed by sending another, and what its app reads back', async () => {
  const s = await setup(), key = await s.connect(), send = (rsvp: string, more: object = {}) => s.make(key, { rsvp: [rsvp], 'in-reply-to': ['https://far.example/1'], ...more })
  s.link('site')
  const { status, id, at } = await send('yes', { name: ['The event'] })
  expect([status, s.item(id)!.act]).toMatchObject([201, { does: 'rsvp', answer: 'yes', url: 'https://far.example/1', words: false }])
  expect(await send('No')).toMatchObject({ status: 201, id })
  expect(s.item(id)!.act).toMatchObject({ answer: 'no' })
  expect(s.editCopies).toHaveBeenCalledTimes(1)
  expect(await send('maybe', { content: ['If the train runs'] })).toMatchObject({ id })
  expect(s.item(id)).toMatchObject({ content: 'If the train runs', act: { answer: 'maybe', words: true } })
  expect((await s.mp(key, undefined, `/micropub?q=source&url=${encodeURIComponent(at!)}`)).body.properties).toMatchObject({ rsvp: ['maybe'], 'in-reply-to': ['https://far.example/1'] })
  expect((await s.mp(key, { action: 'update', url: at, replace: { rsvp: ['no'] } })).body.error_description).toContain('again')
})

test('categories are hashtags at the end of the text: made, changed and read back', async () => {
  const s = await setup(), key = await s.connect()
  const { id, at } = await s.make(key, { content: ['Low tide'], category: ['tidepools', 'web design', { type: ['h-card'] }] })
  expect(s.item(id)).toMatchObject({ content: 'Low tide\n\n#tidepools #webdesign', tags: [{ name: 'tidepools' }, { name: 'webdesign' }] })
  const source = async () => (await s.mp(key, undefined, `/micropub?q=source&url=${encodeURIComponent(at!)}`)).body.properties
  const change = async (body: object) => { expect((await s.mp(key, { action: 'update', url: at, ...body })).status).toBe(204); return s.item(id)!.content }
  expect(await source()).toMatchObject({ content: ['Low tide'], category: ['tidepools', 'webdesign'] })
  expect(await change({ replace: { content: ['High tide'] } })).toBe('High tide\n\n#tidepools #webdesign') // the words alone
  expect(await change({ add: { category: ['sea', 'TidePools'] } })).toBe('High tide\n\n#tidepools #webdesign #sea')
  expect(await change({ delete: { category: ['web design'] } })).toBe('High tide\n\n#tidepools #sea')
  expect(await change({ replace: { category: ['one'] } })).toBe('High tide\n\n#one')
  expect(await change({ delete: ['category'] })).toBe('High tide')
  expect(await source()).not.toHaveProperty('category')
  expect(await change({ replace: { content: ['In the #text'] }, add: { category: ['text'] } })).toBe('In the #text')
  // What is not about the text leaves it alone, letter for letter.
  for (const content of ['Low #tide today\n\n#tide #sea', '#one\n#two', 'x\n\n#a\n\n#b']) {
    const own = await s.make(key, { name: ['T'], content: [content] })
    expect((await s.mp(key, { action: 'update', url: own.at, replace: { name: ['New'] } })).status).toBe(204)
    expect(s.item(own.id)).toMatchObject({ title: 'New', content })
  }
  const mark = await s.make(key, { 'bookmark-of': ['https://far.example/1'], category: ['read later'] })
  expect(s.item(mark.id)).toMatchObject({ content: '#readlater', act: { does: 'bookmark', words: true } })
})

test('an event, by JSON or a form, changed and read back', async () => {
  const s = await setup(), key = await s.connect()
  const { id, at, status } = await s.make(key, { name: ['Low-tide walk'], start: ['2099-01-23T10:00:00+0100'], end: ['12:30'], location: [{ type: ['h-card'], properties: { name: ['The old steps'], 'street-address': ['1 Quay'], locality: ['Ghent'] } }] }, 'h-event')
  expect([status, s.item(id)]).toMatchObject([201, { postKind: 'event', title: 'Low-tide walk', content: '', event: { start: '2099-01-23T10:00+01:00', end: '2099-01-23T12:30+01:00', place: 'The old steps, Ghent' } }])
  const change = (body: object) => s.mp(key, { action: 'update', url: at, ...body })
  expect((await change({ replace: { start: ['2099-01-22T10:00+01:00'] } })).status).toBe(204)
  expect(s.item(id)!.event).toMatchObject({ start: '2099-01-22T10:00+01:00', end: '2099-01-23T12:30+01:00', place: 'The old steps, Ghent' })
  expect((await change({ delete: ['end', 'location'], replace: { content: ['Bring boots.'] } })).status).toBe(204)
  expect(s.item(id)).toMatchObject({ content: 'Bring boots.', event: { end: null, place: null } })
  expect((await change({ delete: ['start'] })).status).toBe(400)
  expect((await s.mp(key, undefined, `/micropub?q=source&url=${encodeURIComponent(at!)}`)).body).toMatchObject({ type: ['h-event'], properties: { name: ['Low-tide walk'], start: ['2099-01-22T10:00+01:00'] } })
  const note = await s.make(key, { content: ['x'] })
  expect((await s.mp(key, { action: 'update', url: note.at, replace: { start: ['2099-01-23'] } })).body.error_description).toContain('Only an event')
})

test('what would come out as something else is refused, with a sentence', async () => {
  const s = await setup(), key = await s.connect()
  const no = async (body: object) => { const r = await s.mp(key, body); expect(r.status, JSON.stringify(body)).toBe(400); return r.body.error_description as string }
  const p = (properties: object, type = 'h-entry') => ({ type: [type], properties })
  expect(await no(p({ name: ['Party'], start: ['2027'] }, 'h-event'))).toContain('needs its start')
  expect(await no(p({ start: ['2099-01-23'], content: ['x'] }, 'h-event'))).toContain('needs a name')
  expect(await no(p({ name: ['Party'], start: ['2099-01-23'], end: ['2099-01-22'] }, 'h-event'))).toContain('before the start')
  expect(await no(p({ name: ['Party'], start: ['2099-01-23'], 'like-of': ['https://a.example/'] }, 'h-event'))).toContain('no other page')
  expect(await no(p({ content: ['x'] }, 'h-recipe'))).toContain('h-entry')
  expect(await no(p({ rsvp: ['perhaps'], 'in-reply-to': ['https://far.example/1'] }))).toContain('yes, no, maybe')
  expect(await no(p({ rsvp: ['yes'] }))).toContain('address of its event')
  expect(await no(p({ content: ['x'], 'post-status': ['draft'] }))).toContain('no drafts')
  expect(await no(p({ content: ['x'], visibility: ['private'] }))).toContain('public')
  expect(await no(p({ content: ['x'], 'like-of': ['https://a.example/'], 'repost-of': ['https://a.example/'] }))).toContain('one page')
  for (const body of [p({}), p({ content: ['  '] }), p({ 'in-reply-to': ['https://far.example/1'] }), p({ 'like-of': ['javascript:x'] }), p({ content: 'no list' }), p({ 'quotation-of': ['https://far.example/1'] }), { type: ['h-entry'] }, { action: 'dance' }, { action: 'undelete', url: 'x' }, []]) await no(body)
  expect(s.raw.prepare('SELECT count(*) FROM posts').pluck().get()).toBe(0)
  // Refused ones use up nothing of the limit for posts.
  for (let i = 0; i < 30; i++) expect((await s.make(key, { content: [`n${i}`] })).status).toBe(201)
  expect((await s.make(key, { content: ['too many'] })).status).toBe(429)
})

test('forms, with the key in the header or in the form, and pictures in them', async () => {
  const s = await setup(), key = await s.connect()
  const a = await s.mp(key, new URLSearchParams([['h', 'entry'], ['content', 'By form'], ['category[]', 'a'], ['category[]', 'b']]))
  expect(s.item(a.id)).toMatchObject({ content: 'By form\n\n#a #b' })
  const b = await s.mp('', new URLSearchParams({ access_token: key, 'like-of': `${PUB}/post/${a.id}` }))
  expect(s.item(b.id)).toMatchObject({ postKind: 'like', act: { item: { id: a.id } } })
  expect((await s.mp(key, new URLSearchParams({ access_token: key, content: 'x' }))).status).toBe(400)
  expect(await s.mp('', new URLSearchParams({ content: 'x' }))).toMatchObject({ status: 401, body: { error: 'unauthorized' } })
  const form = new FormData()
  form.set('photo', new Blob([new Uint8Array(smallPicture)], { type: 'image/jpeg' }), 'a.jpg')
  form.set('mp-photo-alt', 'A square')
  const c = await s.mp(key, form)
  expect(s.item(c.id)).toMatchObject({ postKind: 'photo', content: '', enclosures: [{ title: 'A square' }] })
  expect((await s.mp(key, new URLSearchParams({ action: 'delete', url: `${PUB}/post/${a.id}` }))).status).toBe(204)
  expect(s.item(a.id)?.postKind).not.toBe('note')
})

test('pictures: uploaded first, from elsewhere, and only one\'s own', async () => {
  const s = await setup(), key = await s.connect(), bob = await s.connect({}, await s.member('bob'))
  const upload = async (k: string, bytes: Buffer = smallPicture) => { const f = new FormData(); f.set('file', new Blob([new Uint8Array(bytes)]), 'x.jpg'); return s.mp(k, f, '/micropub/media') }
  const up = await upload(key)
  expect(up).toMatchObject({ status: 201, at: expect.stringMatching(/^https:\/\/rsc\.test\/pictures\/[\w-]+\.jpg$/) })
  const { id } = await s.make(key, { content: ['two'], photo: [{ value: up.at, alt: 'mine' }, 'https://far.example/a.jpg'] })
  expect(s.item(id)!.enclosures).toMatchObject([{ url: up.at, title: 'mine' }, { url: expect.stringContaining(`${PUB}/pictures/`) }])
  expect((await s.make(bob, { content: ['x'], photo: [(await upload(key)).at] })).status).toBe(400)
  expect((await s.make(key, { content: ['x'], photo: ['https://far.example/none.jpg'] })).body.error_description).toContain('could not be fetched')
  expect((await upload(key, Buffer.from('no picture'))).status).toBe(400)
  expect((await s.mp(key, undefined, '/micropub/media?q=source')).body.items.map((i: any) => i.url)).toContain(up.at)
  expect((await s.mp(bob, undefined, '/micropub/media?q=source')).body.items).toEqual([])
  // Without a good key nothing large is read; with one it is.
  const large = Buffer.concat([smallPicture, Buffer.alloc(1024 * 1024 + 1)])
  expect((await upload('', large)).status).toBe(413)
  expect((await upload('rsc_app_no', large)).status).toBe(401)
  expect((await upload(key, large)).status).toBe(201)
  expect((await s.mp(key, { type: ['h-entry'], properties: { content: ['x'.repeat(1024 * 1024)] } })).status).toBe(413)
})

test('what was not allowed is refused', async () => {
  const s = await setup(), full = await s.connect(), key = await s.connect({ rights: ['create'] }), { id, at } = await s.make(full, { content: ['mine'] })
  for (const body of [{ action: 'update', url: at, replace: { content: ['x'] } }, { action: 'delete', url: at }]) expect(await s.mp(key, body)).toMatchObject({ status: 401, body: { error: 'insufficient_scope' } })
  expect((await s.mp(key, new FormData(), '/micropub/media')).status).toBe(401)
  expect((await s.make(await s.connect({ rights: ['media'] }), { content: ['x'] })).status).toBe(401)
  expect(s.item(id)).toMatchObject({ content: 'mine' })
})

test('changing: replace, add and delete; only one\'s own posts, and an article keeps its title', async () => {
  const s = await setup(), key = await s.connect(), bob = await s.connect({}, await s.member('bob'))
  const { id, at } = await s.make(key, { name: ['Maps'], content: ['one'], photo: [{ value: 'https://far.example/a.jpg', alt: 'A map' }] })
  const change = (body: object, k = key) => s.mp(k, { action: 'update', url: at, ...body })
  expect((await change({ replace: { content: ['two'], name: ['New maps'] } })).status).toBe(204)
  expect(s.item(id)).toMatchObject({ title: 'New maps', content: 'two', enclosures: [{ title: 'A map' }] })
  await change({ add: { photo: ['https://far.example/a.jpg'] } })
  expect(s.item(id)!.enclosures.map((e) => e.title)).toEqual(['A map', null])
  const [first] = s.item(id)!.enclosures
  await change({ delete: { photo: [first.url] } })
  expect(s.item(id)!.enclosures).toHaveLength(1)
  await change({ delete: ['photo'] })
  expect(s.item(id)).toMatchObject({ content: 'two', enclosures: [] })
  expect((await change({ replace: { 'mp-slug': ['x'] } })).status).toBe(204)
  for (const [body, k] of [[{ replace: { content: ['x'] } }, bob], [{ delete: ['name'] }, key], [{ replace: { content: 'x' } }, key], [{ replace: { 'post-status': ['draft'] } }, key], [{ delete: ['content'] }, key], [{ url: 'https://far.example/1', replace: { content: ['x'] } }, key]] as const) expect((await change(body, k)).status, JSON.stringify(body)).toBe(400)
  expect((await s.mp(bob, { action: 'delete', url: at })).status).toBe(400)
  const like = await s.make(key, { 'like-of': ['https://far.example/1'] })
  expect((await s.mp(key, { action: 'update', url: like.at, replace: { content: ['x'] } })).status).toBe(400)
  expect((await s.mp(key, { action: 'delete', url: like.at })).status).toBe(204)
})

test('questions: what RSC takes, and one\'s own posts', async () => {
  const s = await setup(), key = await s.connect(), q = async (query: string) => (await s.mp(key, undefined, `/micropub?${query}`))
  const { at } = await s.make(key, { name: ['Maps'], content: ['one'] })
  await s.make(key, { 'bookmark-of': ['https://far.example/1'] })
  expect((await q('q=config')).body).toMatchObject({ 'media-endpoint': `${PUB}/micropub/media`, 'syndicate-to': [], 'post-types': expect.arrayContaining([{ type: 'quote', name: 'Quote', properties: expect.arrayContaining(['quotation-of']) }]) })
  expect((await q('q=category')).body).toEqual({ categories: [] })
  expect((await q(`q=source&url=${encodeURIComponent(at!)}`)).body).toMatchObject({ type: ['h-entry'], properties: { name: ['Maps'], content: ['one'], url: [at] } })
  expect((await q(`q=source&url=${encodeURIComponent(at!)}&properties[]=name&properties[]=category`)).body).toEqual({ properties: { name: ['Maps'] } })
  expect((await q('q=source')).body.items.map((i: any) => i.properties['bookmark-of']?.[0] ?? i.properties.name[0])).toEqual(['https://far.example/1', 'Maps'])
  expect((await q('q=other')).status).toBe(400)
  expect((await s.mp('', undefined, '/micropub?q=config')).status).toBe(401)
  expect((await s.mp('', undefined, `/micropub?q=config&access_token=${key}`)).status).toBe(401) // never in an address
})

// ---- posting on --------------------------------------------------------------------------

test('an app that may post on is a device: it opens the connections, RSC alone does not, and removing it ends that', async () => {
  const s = await setup()
  s.link('site'); s.link('mastodon')
  const key = await s.connect(), without = await s.connect({ networks: false })
  expect((await s.mp(key, undefined, '/micropub?q=syndicate-to')).body).toEqual({ 'syndicate-to': [{ uid: 'site', name: 'ann.example' }, { uid: 'mastodon', name: 'Mastodon' }] })
  expect((await s.mp(without, undefined, '/micropub?q=syndicate-to')).body).toEqual({ 'syndicate-to': [] })
  const { id } = await s.make(key, { content: ['x'], 'mp-syndicate-to': ['site', 'bluesky', 'nonsense'] })
  expect(s.sendCopies.mock.calls.map(([post, , open]) => [post, open.map((o: any) => [o.link.network, o.keys.token])])).toEqual([[id, [['site', 'T-site']]]])
  s.sendCopies.mockClear()
  await s.make(key, { 'like-of': ['https://far.example/1'], 'mp-syndicate-to': ['site', 'mastodon'] })
  expect(s.sendCopies.mock.calls[0][2].map((o: any) => o.link.network)).toEqual(['site'])
  s.sendCopies.mockClear()
  await s.make(without, { content: ['x'], 'mp-syndicate-to': ['site'] })
  await s.make(key, { content: ['nowhere else'] })
  expect(s.sendCopies).not.toHaveBeenCalled()
  // The member's own ticks stay as they were, and the list of devices has no apps.
  expect(s.net.mine(s.ann.id, s.raw.prepare('SELECT browser FROM network_links LIMIT 1').pluck().get() as string).every((l) => !l.ticked)).toBe(true)
  expect((await s.web('GET', '/me/networks')).body.devices.map((d: any) => d.name)).toEqual(['PC'])
  const stored = JSON.stringify(s.raw.prepare('SELECT * FROM network_devices').all(), (_k, v) => (v?.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v))
  expect(stored).not.toContain(key.slice(8))
  await s.web('DELETE', `/me/apps/${s.raw.prepare('SELECT id FROM apps WHERE device IS NOT NULL').pluck().get()}`)
  expect(s.raw.prepare('SELECT count(*) FROM network_devices').pluck().get()).toBe(1)
  expect((await s.web('GET', '/me/networks')).body.networks[0].here).not.toBeNull()
})

// ---- found in the review of 31 December -------------------------------------------------------

test('a stranger\'s form costs no time, and a broken one is an answer', async () => {
  const s = await setup()
  const send = (type: string, body: string) => s.app.request('/micropub', { method: 'POST', headers: { 'content-type': type }, body })
  const from = performance.now()
  expect((await send('application/x-www-form-urlencoded', 'a&'.repeat(500_000))).status).toBe(400)
  expect(performance.now() - from).toBeLessThan(500) // it was 2000
  for (const path of ['/micropub', '/micropub/media']) {
    const res = await s.app.request(path, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x', authorization: `Bearer ${await s.connect()}` }, body: 'nonsense' })
    expect(res.status, path).toBe(400)
  }
})

test('a device that allowed an app keeps its connections when it joins another; the app has to be allowed again', async () => {
  const s = await setup()
  s.link('mastodon')
  const key = await s.connect(), desk = { ...s.ann, unlock: randomBytes(32).toString('base64url') }
  s.link('bluesky', desk)
  const { body: { code } } = await s.web('POST', '/me/networks/devices/code', undefined, desk)
  expect((await s.web('POST', '/me/networks/devices', { code })).status).toBe(200)
  for (const who of [s.ann, desk]) expect((await s.web('GET', '/me/networks', undefined, who)).body.networks.filter((n: any) => n.here).map((n: any) => n.network).sort()).toEqual(['bluesky', 'mastodon'])
  expect((await s.mp(key, undefined, '/micropub?q=syndicate-to')).body).toEqual({ 'syndicate-to': [] })
  expect((await s.web('GET', '/me/apps')).body.apps[0]).toMatchObject({ networks: false })
  expect((await s.make(key, { content: ['still posts here'] })).status).toBe(201)
})

test('a code asked for by a login that has ended gives no key', async () => {
  const s = await setup(), { url } = (await s.allow()).body
  s.raw.prepare('DELETE FROM session').run()
  expect((await s.redeem(s.codeOf(url))).body.error).toBe('invalid_grant')
})

test('deleting one value takes only that value', async () => {
  const s = await setup(), key = await s.connect(), { id, at } = await s.make(key, { content: ['keep me'], photo: ['https://far.example/a.jpg'] })
  const drop = (content: string) => s.mp(key, { action: 'update', url: at, delete: { content: [content] } })
  expect((await drop('something else')).status).toBe(204)
  expect(s.item(id)!.content).toBe('keep me')
  expect((await drop('keep me')).status).toBe(204)
  expect(s.item(id)!.content).toBe('')
})

test('what is refused fetches and stores nothing, and photos from elsewhere have a limit', async () => {
  const s = await setup(), key = await s.connect(), photo = ['https://far.example/a.jpg'], stored = () => s.raw.prepare('SELECT count(*) FROM post_pictures').pluck().get()
  for (const p of [{ 'in-reply-to': ['https://far.example/1'] }, { 'quotation-of': ['https://far.example/1'] }, { 'like-of': ['https://far.example/1'] }, { content: ['x'], 'in-reply-to': ['https://rsc.test/about'] }]) expect((await s.make(key, { ...p, photo })).status).toBe(400)
  expect(stored()).toBe(0)
  const got = new Set<number>()
  for (let i = 0; i < 45; i++) got.add((await s.make(key, { content: ['x'], photo: [`https://far.example/none${i}`] })).status)
  expect([...got]).toEqual([400, 429])
})

test('a post for later is refused, and nonsense in a list is no failure after the post is out', async () => {
  const s = await setup(), key = await s.connect(), in_ = (ms: number) => [new Date(Date.now() + ms).toISOString()]
  expect((await s.make(key, { content: ['later'], published: in_(3_600_000) }))).toMatchObject({ status: 400, body: { error_description: expect.stringContaining('at once') } })
  for (const published of [in_(0), in_(-3_600_000), in_(60_000)]) expect((await s.make(key, { content: ['now'], published })).status).toBe(201)
  for (const published of [['nonsense'], [''], [5], ['-000001-01-01T00:00:00Z'], ['+020000-01-01T00:00:00Z']]) expect((await s.make(key, { content: ['now'], published })).status, String(published)).toBe(400)
  expect((await s.make(key, { content: ['x'], 'mp-syndicate-to': [{ toString: 1 }], 'post-type': [{ toString: 1 }] })).status).toBe(201)
})

test('pictures inside an article become its pictures; others stay where they are', async () => {
  const s = await setup(), key = await s.connect(), bob = await s.connect({}, await s.member('bob'))
  const upload = async (k = key) => { const f = new FormData(); f.set('file', new Blob([new Uint8Array(smallPicture)]), 'x.jpg'); return (await s.mp(k, f, '/micropub/media')).at! }
  const a = await upload(), b = await upload(), c = await upload(), far = 'https://far.example/a.jpg'
  const html = await s.make(key, { name: ['T'], content: [{ html: `<p>Hello</p><p><img alt="A [wall]" src="${a}"></p><p>End</p><p><a href="${a}"><img src="${b}"></a></p><p><img alt="far" src="${far}"></p>` }], photo: [b] })
  expect(s.item(html.id)).toMatchObject({ title: 'T', content: `Hello\n\nEnd\n\n![far](${far})`, enclosures: [{ url: b }, { url: a, title: 'A [wall]' }] })
  expect((await s.app.request(new URL(a).pathname.replace('.jpg', ''))).status).toBe(200)
  // Changed: a new one comes to those that are there. An app that sends its own text again shows none twice. A stranger's stays in the text.
  const theirs = await upload(bob), change = (content: unknown) => s.mp(key, { action: 'update', url: html.at, replace: { content: [content] } })
  expect((await change(`New ![C [d]](${c} 't') words ![A](${a}) ![x](${theirs})\n\n- ![A](${a})\n\n\`\`\`\n![A](${a})\n\n\n\`\`\``)).status).toBe(204)
  expect(s.item(html.id)).toMatchObject({ content: `New  words  ![x](${theirs})\n\n\`\`\`\n![A](${a})\n\n\n\`\`\``, enclosures: [{ url: b }, { url: a, title: 'A [wall]' }, { url: c, title: 'C [d]' }] })
  expect((await change({ html: `<p>Hi fixed</p><p><em><img src="${a}"></em></p><ul><li>a</li><li><a href="https://far.example/1"><b><img src="${b}" alt="B"></b></a></li></ul><h2><img src="${a}"></h2><p>End</p>` })).status).toBe(204)
  expect(s.item(html.id)).toMatchObject({ content: 'Hi fixed\n\n- a\n\nEnd', enclosures: [{ url: b, title: 'B' }, { url: a, title: 'A [wall]' }, { url: c }] })
  // One that another post has already stays where it is.
  expect(s.item((await s.make(key, { content: [`see ![A](${a})`] })).id)).toMatchObject({ content: `see ![A](${a})`, enclosures: [] })
  // The words for who cannot see it, from either place.
  const d = await upload(), e = await upload()
  const both = await s.make(key, { content: [{ html: `<p>Hi</p><img src="${d}" alt="A red wall"><img src="${e}" alt="in the text">` }], photo: [d, e], 'mp-photo-alt': ['', 'said apart'] })
  expect(s.item(both.id)!.enclosures).toMatchObject([{ title: 'A red wall' }, { title: 'said apart' }])
  // Too long is refused, not cut.
  expect((await s.make(key, { content: [{ html: `<img src="${await upload()}" alt="${'x'.repeat(500)}">${'<b>a<br>a<br>'.repeat(8300)}<p>THE END</p>` }] })).status).toBe(413)
  const start = performance.now(), prefix = a.slice(0, a.lastIndexOf('/') + 1)
  for (const text of ['![', '[![', `![](${prefix}x.jpg "`, `![](${prefix}x.jpg `, '![\\']) await s.make(key, { content: [text.repeat(99_000 / text.length)] })
  await s.make(key, { content: [`![](${prefix}x.jpg${' '.repeat(98_000)}x`] })
  expect(performance.now() - start).toBeLessThan(6000)
})

test('what RSC cannot do is said, not passed over', async () => {
  const s = await setup(), key = await s.connect(), { id, at } = await s.make(key, { content: ['one'] }), film = (name: string, words?: string) => { const f = new FormData(); if (words) f.set('content', words); f.set(name, new Blob(['abc'], { type: 'video/mp4' }), 'a.mp4'); return f }
  for (const name of ['video', 'audio[]']) expect(await s.mp(key, film(name, 'my film'))).toMatchObject({ status: 400, body: { error_description: expect.stringContaining('no video or sound') } })
  expect((await s.mp(key, film('unknown', 'words'))).status).toBe(201)
  const change = (body: object) => s.mp(key, { action: 'update', url: at, ...body })
  for (const body of [{}, { replace: {} }, { add: { syndication: ['https://x.example/'] } }, { replace: { published: ['2020-01-01'] } }, { delete: ['visibility'] }]) expect((await change(body)).status, JSON.stringify(body)).toBe(400)
  expect((await s.mp(key, new URLSearchParams({ action: 'update', url: at!, content: 'x' }))).status).toBe(400)
  for (const body of [{ replace: { 'post-status': ['published'] } }, { replace: { content: ['two'], published: ['2020-01-01'] } }]) expect((await change(body)).status).toBe(204)
  expect(s.item(id)!.content).toBe('two')
  // The member sees all that was asked for.
  expect((await s.web('POST', '/me/apps/ask', s.ask({ scope: 'create profile draft read email' }))).body).toMatchObject({ rights: ['create', 'read'], other: ['draft', 'email'] })
})

test('an app reads back the tags, the addresses of the copies, and all posts', async () => {
  const s = await setup(), key = await s.connect(), bob = await s.connect({}, await s.member('bob')), q = async (query: string, k = key) => s.mp(k, undefined, `/micropub?${query}`)
  const ids: string[] = []
  for (let i = 0; i < 5; i++) ids.push((await s.make(key, { content: [`post ${i} #Sea`], category: i ? [] : ['Harbour'] })).id)
  await s.make(bob, { content: ['#other'] })
  expect((await q('q=category')).body).toEqual({ categories: ['Sea', 'Harbour'] })
  expect((await q('q=category&limit=1')).body).toEqual({ categories: ['Sea'] })
  const seen: string[] = []
  for (let after = ''; ; ) {
    const { items, paging } = (await q(`q=source&limit=2${after && `&after=${encodeURIComponent(after)}`}`)).body
    seen.push(...items.map((i: any) => i.properties.url[0].split('/').at(-1)))
    if (!paging) break
    after = paging.after
  }
  expect(seen).toEqual([...ids].reverse())
  expect((await q('q=source&after=nonsense')).status).toBe(400)
  s.link('mastodon')
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, url, sent_at) VALUES (?, 'mastodon', ?, 'f', '1', 'https://m.example', 'sent', 'https://m.example/@ann/1', ?)`).run(ids[0], s.ann.id, new Date().toISOString())
  expect((await q(`q=source&url=${PUB}/post/${ids[0]}`)).body.properties).toMatchObject({ syndication: ['https://m.example/@ann/1'], category: ['Sea', 'Harbour'] })
  expect((await q(`q=source&url=${PUB}/post/${ids[1]}`)).body.properties).not.toHaveProperty('syndication')
})

test('a post keeps the date it was written, and still comes as new to whom it is for', async () => {
  const s = await setup(), key = await s.connect(), bob = await s.member('bob'), bobs = await s.connect({}, bob), old = '2026-12-01T09:00:00.000Z'
  const first = await s.make(key, { content: ['first'] }), start = Date.now()
  const past = await s.make(key, { content: ['Written on the train #sea'], published: ['2026-12-01T10:00:00+01:00'] })
  expect(s.item(past.id)).toMatchObject({ publishedAt: old, updatedAt: null })
  const list = async (path: string) => ((await (await s.app.request(path)).json()) as any).timeline.map((i: any) => i.id)
  expect(await list('/timeline')).toEqual([first.id, past.id])
  expect(await (await s.app.request(`/users/${s.ann.handle}/feed.xml`)).text()).toContain('<pubDate>Tue, 01 Dec 2026 09:00:00 GMT</pubDate>')
  expect((await s.mp(key, undefined, `/micropub?q=source&url=${past.at}`)).body.properties.published).toEqual([old])
  // Not later than now, where the clock of the app is a little fast.
  expect(Date.parse(s.item((await s.make(key, { content: ['x'], published: [new Date(Date.now() + 120_000).toISOString()] })).id)!.publishedAt)).toBeLessThanOrEqual(Date.now())
  const like = await s.make(key, { 'like-of': ['https://far.example/1'], published: [old] })
  expect(s.item(like.id)!.publishedAt).toBe(old)
  // Bob is told of an answer and a mention when they come, not when they were written.
  const his = await s.make(bobs, { content: ['a question'] })
  const reply = await s.make(key, { content: ['an answer'], 'in-reply-to': [his.at], published: [old] }), named = await s.make(key, { content: [`hello @${bob.handle}`], published: [old] })
  const forYou = (await s.web('GET', '/me/for-you', undefined, bob)).body.entries
  expect(forYou.map((e: any) => e.item.id).sort()).toEqual([reply.id, named.id].sort())
  for (const e of forYou) expect(Date.parse(e.arrivedAt)).toBeGreaterThanOrEqual(start)
  // An edit leaves the date.
  await s.mp(key, { action: 'update', url: past.at, replace: { content: ['Corrected'] } })
  expect(s.item(past.id)).toMatchObject({ publishedAt: old, content: 'Corrected' })
})

test('nobody allows without end', async () => {
  const s = await setup(), got = []
  for (let i = 0; i < 61; i++) got.push((await s.allow({ networks: false })).status)
  expect([got[59], got[60]]).toEqual([200, 400])
})
