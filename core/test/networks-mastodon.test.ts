import { test, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createMastodon, domainOf, mastodonServer } from '../src/networks/mastodon.ts'
import { createAsk, createSafeFetch, RequestError } from '../src/networks/request.ts'
import type { Outgoing, Session } from '../src/networks/types.ts'

const HERE = 'https://social.example'
const BACK = 'https://rsc.example/connect/mastodon/social.example'
const SECRETS = ['the-token', 'the-secret', 'the-code']

interface Asked { route: string; url: URL; key: string | null; headers: Headers; body: any }
type Handler = (a: Asked) => Response | Promise<Response>
const json = (body: unknown, status = 200) => Response.json(body, { status })
const noConnection = (code: string) => Object.assign(new TypeError('fetch failed the-token'), { cause: { code } })

// A Mastodon server. `over` replaces the answer of one route.
function server(over: Record<string, Handler> = {}) {
  const asked: Asked[] = []
  let media = 0
  const routes: Record<string, Handler> = {
    'GET /.well-known/oauth-authorization-server': () => json({ scopes_supported: ['read', 'profile', 'write:media'] }),
    'GET /api/v2/instance': () => json({ version: '5.0.4', configuration: { statuses: { max_characters: 777 } } }),
    'POST /api/v1/apps': () => json({ client_id: 'the-id', client_secret: 'the-secret' }),
    'POST /oauth/token': () => json({ access_token: 'the-token', token_type: 'Bearer' }),
    'POST /oauth/revoke': () => json({}),
    'GET /api/v1/accounts/verify_credentials': () => json({ id: '42', username: 'mia', acct: 'mia' }),
    'GET /api/v2/search': () => json({ statuses: [] }),
    'POST /api/v2/media': () => json({ id: String(++media), url: 'https://files.example/a.jpg' }),
    'POST /api/v1/statuses': () => json({ id: '900', url: `${HERE}/@mia/900` }),
    'GET /api/v1/statuses/900': () => json({ id: '900', in_reply_to_id: null, sensitive: false, spoiler_text: '' }),
    'PUT /api/v1/statuses/900': () => json({ id: '900', url: `${HERE}/@mia/900` }),
    'DELETE /api/v1/statuses/900': () => json({ id: '900' }),
    ...over,
  }
  const fetchFn = (async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    expect(init.redirect).toBe('manual')
    expect(url.origin).toBe(HERE)
    const type = headers.get('content-type') ?? ''
    const raw = new Response(init.body as BodyInit, { headers: { 'content-type': type } })
    const body = !init.body ? null : type.includes('json') ? await raw.json() : await raw.formData()
    const a: Asked = { route: `${init.method} ${url.pathname}`, url, key: headers.get('authorization'), headers, body }
    asked.push(a)
    return (routes[a.route] ?? (() => json({ error: 'Record not found' }, 404)))(a)
  }) as unknown as typeof fetch
  const client = createMastodon({ fetchFn, lookupFn: async () => [{ address: '93.184.216.34' }], deadlineMs: 60, waitMs: 0 })
  const of = (route: string) => asked.filter((a) => a.route === route)
  return { client, asked, of }
}

function session(): Session {
  return {
    link: { memberId: 'm', network: 'mastodon', browser: 'b', accountId: '42', address: 'mia@social.example', server: HERE, limit: 500, ticked: true },
    keys: { token: 'the-token', clientId: 'the-id', clientSecret: 'the-secret', repeats: true }, save: vi.fn(), over: vi.fn(),
  }
}
const post = (over: Partial<Outgoing> = {}): Outgoing => ({
  key: 'post-1', createdAt: '2026-12-30T10:00:00.000Z', url: 'https://rsc.example/posts/post-1', html: '<p>Hi</p>', answers: null, replyTo: null, pictures: [], card: null, ...over,
})
const SENT = { remoteId: '900', url: `${HERE}/@mia/900` }
const picture = (alt: string) => ({ jpeg: Buffer.from('jpeg-bytes'), alt })
const never: Handler = () => new Promise(() => {})
const throws = (code: string): Handler => () => { throw noConnection(code) }

// ---- the guarded request ----

const guarded = (fetchFn: any, address = '93.184.216.34', deadlineMs = 50) => ({ fetchFn: fetchFn as typeof fetch, lookupFn: async () => [{ address }], deadlineMs })

test('a request goes only to https and never to a private address', async () => {
  const fetchFn = vi.fn()
  await expect(createAsk(guarded(fetchFn))('http://social.example/')).rejects.toMatchObject({ sent: false })
  await expect(createAsk(guarded(fetchFn, '10.0.0.1'))('https://social.example/')).rejects.toMatchObject({ sent: false })
  await expect(createAsk(guarded(fetchFn))('https://u:p@social.example/')).rejects.toMatchObject({ sent: false })
  expect(fetchFn).not.toHaveBeenCalled()
})

test('a redirect is handed back, not followed, and throws where that was asked for', async () => {
  const fetchFn = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))
  expect((await createAsk(guarded(fetchFn))('https://social.example/', { key: 'the-token' })).status).toBe(302)
  await expect(createSafeFetch(guarded(fetchFn))('https://social.example/', { redirect: 'error' })).rejects.toBeInstanceOf(RequestError)
  expect(fetchFn).toHaveBeenCalledTimes(2)
})

test('a request says whether it was sent, and never what was in it', async () => {
  const failing = async (work: () => unknown, deps = {}) => {
    const err = await createAsk({ ...guarded(async () => work()), ...deps })('https://social.example/', { key: 'the-token' }).then(() => null, (e: unknown) => e as RequestError)
    expect(err).toBeInstanceOf(RequestError)
    expect(err!.cause).toBeUndefined()
    expect(`${err!.message}${err!.stack}`).not.toContain('the-token')
    return err!.sent
  }
  for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']) expect(await failing(() => { throw noConnection(code) }), code).toBe(false)
  for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT']) expect(await failing(() => { throw noConnection(code) }), code).toBe(true)
  expect(await failing(() => new Promise(() => {}))).toBe(true) // too slow
  expect(await failing(() => null, { lookupFn: () => new Promise(() => {}) })).toBe(false) // too slow before it was sent
  expect(await failing(() => new Response(new Uint8Array(6 * 1024 * 1024)))).toBe(true) // too large
})

test('the fetch-shaped variant takes a Request and gives back a readable Response', async () => {
  const fetchFn = vi.fn(async (_url: string, init: RequestInit) => new Response(init.body as BodyInit, { status: 201, headers: { 'dpop-nonce': 'n' } }))
  const res = await createSafeFetch(guarded(fetchFn))(new Request('https://pds.example/x', { method: 'POST', body: 'hello', headers: { dpop: 'p' } }))
  expect([res.status, res.headers.get('dpop-nonce'), await res.text()]).toEqual([201, 'n', 'hello'])
  expect(new Headers(fetchFn.mock.calls[0]![1].headers).get('dpop')).toBe('p')
})

// ---- connecting ----

test('a typed server becomes its origin', () => {
  expect(mastodonServer(' Social.example ')).toBe(HERE)
  expect(mastodonServer('https://social.example/@mia')).toBe(HERE)
  for (const bad of ['', 'localhost', '127.0.0.1', 'https://a:b@social.example', 'social.example:8443', null]) expect(mastodonServer(bad)).toBeNull()
})

test('connecting registers an app for this connection and asks for the least access', async () => {
  const t = server()
  const pending = await t.client.begin(HERE, BACK)
  expect(t.of('POST /api/v1/apps')[0]!.body).toMatchObject({ redirect_uris: BACK, scopes: 'profile write:statuses write:media read:search' })
  const u = new URL(pending.url)
  expect(u.origin + u.pathname).toBe(`${HERE}/oauth/authorize`)
  expect(Object.fromEntries(u.searchParams)).toEqual({
    response_type: 'code', client_id: 'the-id', redirect_uri: BACK, scope: 'profile write:statuses write:media read:search',
    state: pending.state, code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'), code_challenge_method: 'S256',
  })
  expect(pending.url).not.toContain('the-secret')
  const again = await t.client.begin(HERE, BACK)
  expect(again.state).not.toBe(pending.state)
  expect(t.of('POST /api/v1/apps')).toHaveLength(2)

  const { account, keys } = await t.client.finish(pending, 'the-code')
  expect(account).toEqual({ accountId: '42', address: 'mia@social.example', server: HERE, limit: 777 })
  expect(keys).toEqual({ token: 'the-token', clientId: 'the-id', clientSecret: 'the-secret', repeats: true })
  expect(Object.fromEntries(t.of('POST /oauth/token')[0]!.body)).toEqual({
    grant_type: 'authorization_code', code: 'the-code', client_id: 'the-id', client_secret: 'the-secret', redirect_uri: BACK, code_verifier: pending.verifier,
  })
  expect(t.of('GET /api/v1/accounts/verify_credentials')[0]!.key).toBe('Bearer the-token')
})

test('its people carry the domain the server says, not the address it stands at', async () => {
  const t = server({ 'GET /api/v2/instance': () => json({ version: '5.0.4', domain: 'example.com' }) })
  const { account } = await t.client.finish(await t.client.begin(HERE, BACK), 'the-code')
  expect(account).toMatchObject({ address: 'mia@example.com', server: HERE })
  const tom = server({ 'GET /api/v2/search': () => json({ statuses: [{ id: '5', url: BO, account: { id: '8', acct: 'tom' } }] }) }), s = session()
  s.link.address = 'mia@example.com'
  await tom.client.send(s, post({ replyTo: BO }))
  expect(tom.of('POST /api/v1/statuses')[0]!.body.status).toMatch(/^@tom@example\.com Hi/)
  for (const domain of ['a b', 'x/y', 5, '']) expect(domainOf(HERE, { domain })).toBe('social.example')
})

test('a server that does not know `profile` is asked for read:accounts, and without a limit it is 500', async () => {
  for (const meta of [() => json({}, 404), () => json({ scopes_supported: ['read'] })] as Handler[]) {
    const t = server({ 'GET /.well-known/oauth-authorization-server': meta, 'GET /api/v2/instance': () => json({}, 404) })
    const pending = await t.client.begin(HERE, BACK)
    expect(new URL(pending.url).searchParams.get('scope')).toBe('read:accounts write:statuses write:media read:search')
    expect((await t.client.finish(pending, 'the-code')).account.limit).toBe(500)
  }
})

test('only real Mastodon counts as remembering the key of a post', async () => {
  const versions: [string | undefined, boolean][] = [
    ['5.0.4', true], ['4.3.0-alpha.3', true], ['4.5.2+glitch', true], ['4.2.1+hometown-1.1.1', true],
    ['3.5.3 (compatible; Pixelfed 0.16.0)', false], ['4.2.1 (compatible; Sharkey 2025.1)', false], ['3.5.3+0.19.1-git-abc', false], ['0.19.1+git-abc', false], [undefined, false],
  ]
  for (const [version, real] of versions) {
    const t = server({ 'GET /api/v2/instance': () => json({ version }) })
    const { keys } = await t.client.finish(await t.client.begin(HERE, BACK), 'the-code')
    expect(t.client.mayRepeat({ ...session(), keys }), version).toBe(real)
  }
})

test('a login that fails says why with a code only', async () => {
  const code = async (over: Record<string, Handler>) => {
    const t = server(over)
    const err = await (async () => t.client.finish(await t.client.begin(HERE, BACK), 'the-code'))().then(() => null, (e: unknown) => e as Error & { code: string })
    for (const s of SECRETS) expect(`${err!.message}${err!.stack}${JSON.stringify(err)}`).not.toContain(s)
    return [err!.code, t.of('POST /oauth/revoke').length]
  }
  expect(await code({ 'POST /api/v1/apps': () => json({}, 404) })).toEqual(['no-mastodon', 0])
  expect(await code({ 'POST /api/v1/apps': () => new Response('<html>') })).toEqual(['no-mastodon', 0])
  expect(await code({ 'POST /api/v1/apps': () => json({}, 429) })).toEqual(['unreachable', 0])
  expect(await code({ 'GET /api/v2/instance': throws('ECONNREFUSED') })).toEqual(['unreachable', 0])
  expect(await code({ 'POST /oauth/token': () => json({ error: 'invalid_grant the-code' }, 400) })).toEqual(['refused', 0])
  expect(await code({ 'POST /oauth/token': throws('ECONNRESET') })).toEqual(['unreachable', 0])
  // The access that was given is of no use: it goes back.
  expect(await code({ 'GET /api/v1/accounts/verify_credentials': () => json({}, 403) })).toEqual(['refused', 1])
  expect(await code({ 'GET /api/v1/accounts/verify_credentials': () => json({ id: '../7', username: 'mia' }) })).toEqual(['refused', 1])
})

// ---- sending ----

test('a post is sent in public, with the same key on each attempt', async () => {
  const t = server()
  expect(await t.client.send(session(), post())).toEqual({ ok: SENT })
  await t.client.send(session(), post())
  const [a, b] = t.of('POST /api/v1/statuses')
  expect(a!.body).toEqual({ status: 'Hi\n\nhttps://rsc.example/posts/post-1', visibility: 'public', media_ids: [] })
  expect(a!.key).toBe('Bearer the-token')
  expect([a!.headers.get('idempotency-key'), b!.headers.get('idempotency-key')]).toEqual(['post-1', 'post-1'])
})

test('a long text is cut at the limit of the server', async () => {
  const t = server()
  const s = session()
  await t.client.send({ ...s, link: { ...s.link, limit: 100 } }, post({ html: `<p>${'word '.repeat(100)}</p>` }))
  expect(t.of('POST /api/v1/statuses')[0]!.body.status).toMatch(/^word [^]{40,100}…\s+https:\/\/rsc\.example\/posts\/post-1$/)
})

test('pictures go first, in order, with their descriptions, and are waited for', async () => {
  let asks = 0
  const t = server({
    'POST /api/v2/media': (a) => json({ id: a.body.get('description') === 'one' ? '11' : '12', url: null }, a.body.get('description') === 'one' ? 202 : 200),
    'GET /api/v1/media/11': () => json({ id: '11' }, ++asks < 3 ? 206 : 200),
  })
  expect(await t.client.send(session(), post({ pictures: [picture('one'), picture('two')] }))).toEqual({ ok: SENT })
  const file = t.of('POST /api/v2/media')[0]!.body.get('file') as File
  expect([file.type, await file.text()]).toEqual(['image/jpeg', 'jpeg-bytes'])
  expect(asks).toBe(3)
  expect(t.of('POST /api/v1/statuses')[0]!.body.media_ids).toEqual(['11', '12'])
})

test('nothing is published while a picture is not ready or was not taken', async () => {
  const cases: [Record<string, Handler>, string][] = [
    [{ 'POST /api/v2/media': () => json({ id: '1' }, 202), 'GET /api/v1/media/1': () => json({ id: '1' }, 206) }, 'later'],
    [{ 'POST /api/v2/media': () => json({}, 500) }, 'later'],
    [{ 'POST /api/v2/media': never }, 'later'],
    [{ 'POST /api/v2/media': () => json({}, 422) }, 'refused'],
  ]
  for (const [over, kind] of cases) {
    const t = server(over)
    expect(Object.keys(await t.client.send(session(), post({ pictures: [picture('')] })))).toEqual([kind])
    expect(t.of('POST /api/v1/statuses')).toHaveLength(0)
  }
})

test('what an answer means', async () => {
  const cases: [string, Handler, string][] = [
    ['not found by name', throws('ENOTFOUND'), 'later'], ['connection refused', throws('ECONNREFUSED'), 'later'], ['too many', () => json({}, 429), 'later'],
    ['too slow', never, 'unclear'], ['dropped', throws('UND_ERR_SOCKET'), 'unclear'], ['500', () => json({}, 500), 'unclear'], ['503', () => json({}, 503), 'unclear'],
    ['published, but where?', () => new Response('ok'), 'unclear'], ['an address that is none', () => json({ id: '1', url: 'javascript:alert(1)' }), 'unclear'],
    ['422', () => json({ error: 'the-token is wrong' }, 422), 'refused'], ['403', () => json({}, 403), 'refused'],
    ['redirect', () => new Response(null, { status: 307, headers: { location: 'https://evil.example/' } }), 'refused'],
  ]
  for (const [name, answer, kind] of cases) {
    const s = session()
    const got = await server({ 'POST /api/v1/statuses': answer }).client.send(s, post())
    expect(Object.keys(got), name).toEqual([kind])
    for (const secret of SECRETS) expect(JSON.stringify(got)).not.toContain(secret)
    expect(s.over).not.toHaveBeenCalled()
  }
})

test('a private address is asked nothing and may be tried again', async () => {
  const fetchFn = vi.fn()
  const client = createMastodon({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn: async () => [{ address: '127.0.0.1' }] })
  expect(Object.keys(await client.send(session(), post()))).toEqual(['later'])
  expect(fetchFn).not.toHaveBeenCalled()
})

test('a 401 ends the connection, whichever request got it', async () => {
  const no: Handler = () => json({ error: 'The access token was revoked' }, 401)
  const cases: [Record<string, Handler>, (c: ReturnType<typeof server>['client'], s: Session) => Promise<object>][] = [
    [{ 'POST /api/v1/statuses': no }, (c, s) => c.send(s, post())],
    [{ 'POST /api/v2/media': no }, (c, s) => c.send(s, post({ pictures: [picture('')] }))],
    [{ 'GET /api/v2/search': no }, (c, s) => c.send(s, post({ replyTo: 'https://other.example/@bo/1' }))],
    [{ 'PUT /api/v1/statuses/900': no }, (c, s) => c.edit(s, SENT, post())],
    [{ 'DELETE /api/v1/statuses/900': no }, (c, s) => c.remove(s, SENT)],
  ]
  for (const [over, act] of cases) {
    const s = session()
    expect(Object.keys(await act(server(over).client, s))).toEqual(['refused'])
    expect(s.over).toHaveBeenCalledTimes(1)
  }
})

// ---- replies ----

const BO = 'https://other.example/@bo/1'
test('a reply is a real one only if the server knows exactly that address', async () => {
  const found = (statuses: unknown) => server({ 'GET /api/v2/search': () => json({ statuses }) })
  const answering = post({ answers: BO, replyTo: BO })
  const sent = async (t: ReturnType<typeof server>) => {
    expect(await t.client.send(session(), answering)).toEqual({ ok: SENT })
    const { status, in_reply_to_id } = t.of('POST /api/v1/statuses')[0]!.body
    return [in_reply_to_id, status.startsWith(BO)]
  }
  const t = found([{ id: '6', url: `${BO}2` }, { id: '7', url: BO }])
  expect(await sent(t)).toEqual(['7', false])
  expect(Object.fromEntries(t.of('GET /api/v2/search')[0]!.url.searchParams)).toEqual({ q: BO, type: 'statuses', resolve: 'true' })
  expect(await sent(found([{ id: '8', uri: BO, url: 'https://other.example/x' }]))).toEqual(['8', false])
  expect(await sent(found([{ id: '6', url: `${BO}2` }]))).toEqual([undefined, true])
  expect(await sent(found([]))).toEqual([undefined, true])
  expect(await sent(found('nonsense'))).toEqual([undefined, true])
  expect(await sent(server({ 'GET /api/v2/search': () => json({}, 403) }))).toEqual([undefined, true])
})

test('while it is not known whether a real reply is possible, nothing is sent', async () => {
  for (const answer of [never, () => json({}, 503), () => json({}, 429)] as Handler[]) {
    const t = server({ 'GET /api/v2/search': answer })
    expect(Object.keys(await t.client.send(session(), post({ replyTo: BO })))).toEqual(['later'])
    expect(t.of('POST /api/v1/statuses')).toHaveLength(0)
  }
})

test('without a post there to answer, the answered page is the first link and nothing is looked up', async () => {
  const t = server()
  await t.client.send(session(), post({ answers: BO }))
  expect(t.of('GET /api/v2/search')).toHaveLength(0)
  expect(t.of('POST /api/v1/statuses')[0]!.body.status.startsWith(BO)).toBe(true)
})

test('a real reply names the person first, or they would not hear of it', async () => {
  const sent = async (account: unknown, limit = 500, html = '<p>Hi</p>') => {
    const t = server({ 'GET /api/v2/search': () => json({ statuses: [{ id: '7', url: BO, account }] }) })
    const s = session()
    await t.client.send({ ...s, link: { ...s.link, limit } }, post({ replyTo: BO, html }))
    expect(t.of('POST /api/v1/statuses')[0]!.body.in_reply_to_id).toBe('7')
    return t.of('POST /api/v1/statuses')[0]!.body.status as string
  }
  expect(await sent({ id: '8', acct: 'bo@other.example' })).toBe('@bo@other.example Hi\n\nhttps://rsc.example/posts/post-1')
  expect(await sent({ id: '8', acct: 'bo' })).toMatch(/^@bo@social\.example Hi/)
  expect(await sent({ id: '42', acct: 'mia' })).toMatch(/^Hi/) // the member's own post
  for (const acct of ['bo @eve', 'bo@a@b', '@bo', 'bo\n#x', '', null]) expect(await sent({ id: '8', acct })).toMatch(/^Hi/)
  // Mastodon counts "@bo " only: the text gets exactly as much room as with a limit 4 lower.
  const long = `<p>${'a '.repeat(300)}</p>`
  expect(await sent({ id: '8', acct: 'bo@other.example' }, 104, long)).toBe(`@bo@other.example ${await sent({ id: '42', acct: 'mia' }, 100, long)}`)
})

// ---- changing and deleting ----

test('an edit sends the text and the pictures of now', async () => {
  const t = server()
  expect(await t.client.edit(session(), SENT, post({ pictures: [picture('one')] }))).toEqual({ ok: SENT })
  expect(t.of('PUT /api/v1/statuses/900')[0]!.body).toMatchObject({ status: 'Hi\n\nhttps://rsc.example/posts/post-1', media_ids: ['1'] })
  await t.client.edit(session(), SENT, post())
  expect(t.of('PUT /api/v1/statuses/900')[1]!.body.media_ids).toEqual([])
})

test('an edit keeps the warning set there, and a real reply stays without the link', async () => {
  const t = server({ 'GET /api/v1/statuses/900': () => json({ id: '900', in_reply_to_id: '7', sensitive: true, spoiler_text: 'Spiders' }) })
  await t.client.edit(session(), SENT, post({ answers: BO, replyTo: BO }))
  expect(t.of('PUT /api/v1/statuses/900')[0]!.body).toMatchObject({ status: 'Hi\n\nhttps://rsc.example/posts/post-1', sensitive: true, spoiler_text: 'Spiders' })
  // Asked in public: the access does not cover reading.
  expect(t.of('GET /api/v1/statuses/900')[0]!.key).toBeNull()

  const plain = server()
  await plain.client.edit(session(), SENT, post({ answers: BO, replyTo: BO }))
  expect(plain.of('PUT /api/v1/statuses/900')[0]!.body.status.startsWith(BO)).toBe(true)
})

test('an edit keeps the name of the person it answers', async () => {
  const edited = async (mentions: unknown, answered = '8') => {
    const t = server({ 'GET /api/v1/statuses/900': () => json({ id: '900', in_reply_to_id: '7', in_reply_to_account_id: answered, mentions }) })
    await t.client.edit(session(), SENT, post({ answers: BO, replyTo: BO }))
    return t.of('PUT /api/v1/statuses/900')[0]!.body.status as string
  }
  expect(await edited([{ id: '9', acct: 'eve@evil.example' }, { id: '8', acct: 'bo@other.example' }])).toMatch(/^@bo@other\.example Hi/)
  expect(await edited([{ id: '8', acct: 'bo' }])).toMatch(/^@bo@social\.example Hi/)
  expect(await edited([{ id: '42', acct: 'mia' }], '42')).toMatch(/^Hi/)
  expect(await edited('nonsense')).toMatch(/^Hi/)
})

test('a warning set there counts towards the limit', async () => {
  const t = server({ 'GET /api/v1/statuses/900': () => json({ id: '900', spoiler_text: 'x'.repeat(200) }) })
  await t.client.edit(session(), SENT, post({ html: `<p>${'a '.repeat(400)}</p>` }))
  expect(t.of('PUT /api/v1/statuses/900')[0]!.body.status.replace(/https:.*/, 'x'.repeat(23)).length).toBeLessThanOrEqual(300)
})

test('an edit of a copy that is gone is refused, one without an answer is unclear', async () => {
  const kind = async (answer: Handler) => Object.keys(await server({ 'PUT /api/v1/statuses/900': answer }).client.edit(session(), SENT, post()))
  expect(await kind(() => json({}, 404))).toEqual(['refused'])
  expect(await kind(never)).toEqual(['unclear'])
  expect(await kind(throws('ECONNREFUSED'))).toEqual(['later'])
})

test('an edit waits until it knows what it would overwrite', async () => {
  for (const [status, end] of [[503, 'later'], [429, 'later'], [404, 'refused'], [410, 'refused'], [401, 'refused']] as const) {
    const t = server({ 'GET /api/v1/statuses/900': () => json({}, status) }), s = session()
    expect(Object.keys(await t.client.edit(s, SENT, post()))).toEqual([end])
    expect(t.of('PUT /api/v1/statuses/900')).toEqual([])
    expect(s.over).not.toHaveBeenCalled() // it was asked without the key
  }
})

test('deleting takes the pictures along, and what is gone already is deleted', async () => {
  const t = server()
  expect(await t.client.remove(session(), SENT)).toEqual({ ok: null })
  expect(t.of('DELETE /api/v1/statuses/900')[0]!.url.search).toBe('?delete_media=true')
  const kind = async (answer: Handler) => server({ 'DELETE /api/v1/statuses/900': answer }).client.remove(session(), SENT)
  expect(await kind(() => json({}, 404))).toEqual({ ok: null })
  expect(await kind(() => json({}, 410))).toEqual({ ok: null })
  expect(Object.keys(await kind(() => json({}, 500)))).toEqual(['unclear'])
  expect(Object.keys(await kind(() => json({}, 403)))).toEqual(['refused'])
})

test('disconnecting gives the access back and never throws', async () => {
  const t = server()
  await t.client.signOut(session())
  expect(Object.fromEntries(t.of('POST /oauth/revoke')[0]!.body)).toEqual({ client_id: 'the-id', client_secret: 'the-secret', token: 'the-token' })
  const s = session()
  await server({ 'POST /oauth/revoke': throws('ECONNREFUSED') }).client.signOut(s)
  await server({ 'POST /oauth/revoke': () => json({}, 401) }).client.signOut(s)
  expect(s.over).not.toHaveBeenCalled()
})
