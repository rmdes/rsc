import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { inspect } from 'node:util'
import { blueskyClientKey, createBluesky } from '../src/networks/bluesky.ts'
import type { Outgoing, Sealed, Session } from '../src/networks/types.ts'

const WEB = 'https://rsc.example'
const DID = 'did:plc:annannannannannannannann'
const BOB = 'did:plc:bobbobbobbobbobbobbobbob'
const ISS = 'https://login.example'
const PDS = 'https://pds.example'
const PUBLIC = 'https://public.api.bsky.app'
const T = '2026-12-30T10:00:00.123Z'
const KEY = blueskyClientKey()
const CONNECT = { refused: 'Bluesky no longer accepts this connection. Connect it again.' }

const said: unknown[] = []
beforeEach(() => {
  said.length = 0
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(T) })
  for (const how of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, how).mockImplementation((...a) => void said.push(a))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  expect(said).toEqual([])
})

const sha = (s: string) => createHash('sha256').update(s).digest('base64url')
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())
const jpeg = (width: number, height: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xd9])

type Fault = (req: Request, body: string) => Response | Promise<Response> | undefined
type Rec = { cid: string; value: Record<string, any> }

// Bluesky: the public lookups, the list of accounts, a login server and a PDS.
function world() {
  const w = {
    asked: [] as { name: string; url: string; auth: string | null; type: string | null; body: string }[],
    secrets: new Set<string>(),
    faults: {} as Record<string, Fault>,
    records: new Map<string, Rec>(),
    posts: [] as { uri: string; cid: string; record: object }[], // at the public address
    lifetime: 3600,
    login: {} as object, // what the login server says otherwise
    refresh: '', access: '', revoked: false, refreshes: 0,
    names: { 'ann.example': DID, 'bob.example': BOB } as Record<string, string>,
    times: (name: string) => w.asked.filter((a) => a.name === name).length,
    // Fails this many times, then works.
    fail: (name: string, fault: Fault, times = Infinity) => { w.faults[name] = (req, body) => (times-- > 0 ? fault(req, body) : undefined) },
  }
  const pushed = new Map<string, URLSearchParams>()
  const codes = new Map<string, URLSearchParams>()
  let made = 0
  const secret = (kind: string) => { const s = `SECRET-${kind}-${randomUUID()}`; w.secrets.add(s); return s }
  const tokens = () => {
    w.access = secret('access'); w.refresh = secret('refresh')
    return Response.json({ access_token: w.access, refresh_token: w.refresh, token_type: 'DPoP', expires_in: w.lifetime, scope: 'atproto', sub: DID })
  }
  const errorOf = (error: string, status = 400) => Response.json({ error, message: error }, { status })
  const put = (key: string, value: Rec['value']) => { const rec = { cid: `cid-${++made}`, value }; w.records.set(key, rec); return Response.json({ uri: `at://${key}`, cid: rec.cid }) }
  const pds: Record<string, (req: Request, body: string) => Response> = {
    createRecord: (_req, body) => {
      const b = JSON.parse(body)
      const key = `${b.repo}/${b.collection}/${b.rkey}`
      return w.records.has(key) ? errorOf('InternalServerError', 500) : put(key, b.record)
    },
    putRecord: (_req, body) => {
      const b = JSON.parse(body)
      const key = `${b.repo}/${b.collection}/${b.rkey}`
      return w.records.get(key)?.cid === b.swapRecord ? put(key, b.record) : errorOf('InvalidSwap')
    },
    deleteRecord: (_req, body) => { const b = JSON.parse(body); w.records.delete(`${b.repo}/${b.collection}/${b.rkey}`); return Response.json({}) },
    uploadBlob: (req, body) => Response.json({ blob: { $type: 'blob', ref: { $link: `blob-${++made}` }, mimeType: req.headers.get('content-type'), size: body.length } }),
  }
  const answer = (name: string, url: URL, req: Request, body: string): Response => {
    if (url.origin === PUBLIC) {
      if (name === 'resolveHandle') { const did = w.names[url.searchParams.get('handle')!]; return did ? Response.json({ did }) : Response.json({ error: 'InvalidRequest', message: 'Unable to resolve handle' }, { status: 400 }) }
      if (name === 'getPosts') return Response.json({ posts: w.posts.filter((p) => url.searchParams.getAll('uris').includes(p.uri)) })
    }
    if (url.origin === 'https://plc.directory') return Response.json({ id: decodeURIComponent(url.pathname.slice(1)), alsoKnownAs: ['at://ann.example'], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] })
    if (url.origin === ISS) {
      const form = new URLSearchParams(body)
      if (name === 'oauth-authorization-server') return Response.json({
        issuer: ISS, authorization_endpoint: `${ISS}/authorize`, token_endpoint: `${ISS}/token`, revocation_endpoint: `${ISS}/revoke`, pushed_authorization_request_endpoint: `${ISS}/par`,
        require_pushed_authorization_requests: true, client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_signing_alg_values_supported: ['ES256'], dpop_signing_alg_values_supported: ['ES256'], ...w.login,
      })
      if (claims(form.get('client_assertion') ?? 'x.e30').iss !== `${WEB}/bluesky-client.json`) return errorOf('invalid_client', 401)
      if (name === 'par') { const uri = `urn:x:${pushed.size}`; pushed.set(uri, form); return Response.json({ request_uri: uri, expires_in: 60 }, { status: 201 }) }
      if (name === 'revoke') { w.revoked = true; return Response.json({}) }
      if (name === 'token' && form.get('grant_type') === 'authorization_code') {
        const asked = codes.get(form.get('code')!)
        codes.delete(form.get('code')!)
        return asked && asked.get('code_challenge') === sha(form.get('code_verifier')!) && asked.get('redirect_uri') === form.get('redirect_uri') ? tokens() : errorOf('invalid_grant')
      }
      if (name === 'token') {
        // A key used twice ends the access, as there.
        if (w.revoked || form.get('refresh_token') !== w.refresh) { w.revoked = true; return errorOf('invalid_grant') }
        w.refreshes++
        return tokens()
      }
    }
    if (url.origin === PDS) {
      if (name === 'oauth-protected-resource') return Response.json({ resource: PDS, authorization_servers: [ISS] })
      if (name === 'getRecord') {
        const rec = w.records.get(['repo', 'collection', 'rkey'].map((k) => url.searchParams.get(k)).join('/'))
        return rec ? Response.json(rec) : errorOf('RecordNotFound')
      }
      if (pds[name]) {
        const auth = req.headers.get('authorization')
        if (w.revoked || auth !== `DPoP ${w.access}` || claims(req.headers.get('dpop')!).ath !== sha(w.access)) {
          return Response.json({ error: 'invalid_token' }, { status: 401, headers: { 'www-authenticate': 'DPoP error="invalid_token"' } })
        }
        return pds[name](req, body)
      }
    }
    return new Response('', { status: 404 })
  }
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input as string, init)
    const url = new URL(req.url)
    const name = url.origin === 'https://plc.directory' ? 'plc' : url.pathname.split('/').pop()!.split('.').pop()!
    const body = Buffer.from(await req.arrayBuffer()).toString('latin1')
    w.asked.push({ name, url: req.url, auth: req.headers.get('authorization'), type: req.headers.get('content-type'), body })
    return (await w.faults[name]?.(req, body)) ?? answer(name, url, req, body)
  }) as typeof fetch
  const lookupFn = async (host: string) => [{ address: host === 'inside.example' ? '10.0.0.1' : '93.184.216.34' }]
  const bluesky = createBluesky({ publicUrl: WEB, clientKey: KEY, fetchFn, lookupFn })
  // The person says yes at the login server. Gives what the browser brings back.
  const yes = (address: string) => {
    const form = pushed.get(new URL(address).searchParams.get('request_uri')!)!
    const code = secret('code')
    codes.set(code, form)
    return new URLSearchParams({ iss: ISS, state: form.get('state')!, code })
  }
  const login = async () => bluesky.finish(yes(await bluesky.begin('ann.example', 'mine')), 'mine')
  // One row, as the store keeps it: sealed, and read anew each time.
  const connected = async () => {
    const { account, keys } = await login()
    const row = { sealed: JSON.stringify(keys) as string | null, saves: 0, overs: 0 }
    const session = (): Session => ({
      link: { memberId: 'ann', network: 'bluesky', browser: 'b', ticked: true, ...account },
      get keys() { return JSON.parse(row.sealed!) as Sealed },
      save: (k) => { row.saves++; row.sealed = JSON.stringify(k) },
      over: () => { row.overs++ },
    })
    w.secrets.add(JSON.parse(row.sealed!).dpopJwk.d)
    w.asked.length = 0
    return { row, session, account }
  }
  return { w, bluesky, pushed, yes, login, connected, errorOf }
}

const post = (over: Partial<Outgoing> = {}): Outgoing => ({
  key: 'post-1', createdAt: T, url: `${WEB}/post/post-1`, html: '<p>Hello <a href="https://a.example/x">there</a> #tag</p>', answers: null, replyTo: null, pictures: [], card: null, ...over,
})
const recordOf = (w: ReturnType<typeof world>['w']) => [...w.records.values()][0].value
const code = async (p: Promise<unknown>) => p.then(() => 'fine', (err) => err.code)

test('what RSC says of itself has the public key and never the private one', () => {
  const { bluesky } = world()
  const said = bluesky.clientMetadata()
  expect(said).toMatchObject({
    client_id: `${WEB}/bluesky-client.json`, client_uri: WEB, redirect_uris: [`${WEB}/connect/bluesky`], scope: 'atproto repo:app.bsky.feed.post blob:image/*',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], application_type: 'web', dpop_bound_access_tokens: true,
    token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_signing_alg: 'ES256',
  })
  const { d, ...open } = JSON.parse(KEY)
  expect(said.jwks).toEqual({ keys: [{ ...open, use: 'sig' }] })
  expect(JSON.stringify(said)).not.toContain(d)
})

test('login: asks only for what is needed and gives the account and its keys', async () => {
  const { w, bluesky, pushed, yes } = world()
  const address = await bluesky.begin(' @ann.example ', 'mine')
  expect(address).toMatch(/^https:\/\/login\.example\/authorize\?/)
  expect([...pushed.values()][0].get('scope')).toBe('atproto repo:app.bsky.feed.post blob:image/*')
  const { account, keys } = await bluesky.finish(yes(address), 'mine')
  expect(account).toEqual({ accountId: DID, address: 'ann.example', server: PDS, limit: 300 })
  expect(JSON.parse(JSON.stringify(keys))).toEqual(keys)
  expect(keys).toMatchObject({ tokenSet: { sub: DID, access_token: w.access } })
  expect(w.revoked).toBe(false)
})

test('login: a second one for the same account leaves the first alone', async () => {
  const { w, login } = world()
  await login()
  await login()
  expect(w.times('revoke')).toBe(0)
})

test('login: used once, for ten minutes, and only by who began it', async () => {
  const { w, bluesky, yes } = world()
  const back = yes(await bluesky.begin('ann.example', 'mine'))
  expect(await code(bluesky.finish(back, 'theirs'))).toBe('expired')
  expect(w.times('token')).toBe(0) // the code of a stranger is not even redeemed
  await bluesky.finish(back, 'mine')
  expect(await code(bluesky.finish(back, 'mine'))).toBe('expired')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const late = yes(await bluesky.begin('ann.example', 'mine'))
  vi.advanceTimersByTime(10 * 60_000)
  expect(await code(bluesky.finish(late, 'mine'))).toBe('expired')
  expect(await code(bluesky.finish(new URLSearchParams(), 'mine'))).toBe('expired')
})

test('login: only so many wait at once, the oldest goes first', async () => {
  const { bluesky, yes } = world()
  const first = yes(await bluesky.begin('ann.example', 'mine'))
  let last = first
  for (let i = 0; i < 200; i++) last = yes(await bluesky.begin('ann.example', 'mine'))
  expect(await code(bluesky.finish(first, 'mine'))).toBe('expired')
  expect(await code(bluesky.finish(last, 'mine'))).toBe('fine')
})

test('login: another server in the answer, none, a no, or a wrong code connect nothing', async () => {
  const { w, bluesky, yes } = world()
  const back = async (change: (p: URLSearchParams) => void) => { const p = yes(await bluesky.begin('ann.example', 'mine')); change(p); return code(bluesky.finish(p, 'mine')) }
  expect(await back((p) => p.set('iss', 'https://evil.example'))).toBe('refused')
  expect(await back((p) => p.delete('iss'))).toBe('refused')
  expect(await back((p) => { p.delete('code'); p.set('error', 'access_denied') })).toBe('refused')
  expect(w.times('token')).toBe(0)
  expect(await back((p) => p.set('code', 'wrong'))).toBe('refused')
  w.fail('token', () => new Response('', { status: 503 }))
  expect(await back(() => {})).toBe('unreachable')
})

test('login: what is not a handle or leads nowhere, and a private address', async () => {
  const { w, bluesky } = world()
  for (const typed of ['', 'ann', 'https://pds.example', DID, 'nobody.example', 'a b.example']) expect(await code(bluesky.begin(typed, 'mine'))).toBe('address')
  expect(w.asked.every((a) => a.name === 'resolveHandle')).toBe(true)
  w.fail('plc', () => Response.json({ id: DID, alsoKnownAs: ['at://ann.example'], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://inside.example' }] }))
  expect(await code(bluesky.begin('ann.example', 'mine'))).toBe('unreachable')
  expect(w.asked.some((a) => a.url.includes('inside.example'))).toBe(false)
})

test('login: a server that promises no name must still give it, and its page is https', async () => {
  const { w, bluesky, yes } = world()
  w.login = { authorization_response_iss_parameter_supported: false }
  const back = yes(await bluesky.begin('ann.example', 'mine'))
  back.delete('iss')
  expect(await code(bluesky.finish(back, 'mine'))).toBe('refused')
  w.login = { authorization_endpoint: 'http://localhost/authorize' }
  expect(await code(bluesky.begin('ann.example', 'mine'))).toBe('unreachable')
})

test('a post: text with links and tags, its own time, an id that is always the same', async () => {
  const { w, bluesky, connected } = world()
  const { session, row } = await connected()
  const sent = await bluesky.send(session(), post())
  const rkey = [...w.records.keys()][0].split('/')[2]
  expect(rkey).toMatch(/^[2-7a-j][2-7a-z]{12}$/)
  expect(sent).toEqual({ ok: { remoteId: `at://${DID}/app.bsky.feed.post/${rkey}`, url: `https://bsky.app/profile/${DID}/post/${rkey}` } })
  const record = recordOf(w)
  expect(record).toMatchObject({ $type: 'app.bsky.feed.post', createdAt: T })
  const bytes = Buffer.from(record.text)
  const words = record.facets.map((f: any) => [bytes.subarray(f.index.byteStart, f.index.byteEnd).toString(), f.features[0]])
  expect(words[0]).toEqual(['there', { $type: 'app.bsky.richtext.facet#link', uri: 'https://a.example/x' }])
  expect(words).toContainEqual(['#tag', { $type: 'app.bsky.richtext.facet#tag', tag: 'tag' }])
  expect(words.map((x: any) => x[1].uri)).toContain(`${WEB}/post/post-1`) // no card, so the text has the link
  expect(record).not.toHaveProperty('embed')
  // Sorted by the time of the post, and another post gets another id.
  await bluesky.send(session(), post({ key: 'post-2', createdAt: '2026-12-30T10:00:00.124Z' }))
  await bluesky.send(session(), post({ key: 'post-3' }))
  const ids = [...w.records.keys()].map((k) => k.split('/')[2])
  expect(new Set(ids).size).toBe(3)
  expect(ids[1] > ids[0]).toBe(true)
  expect(row).toMatchObject({ saves: 0, overs: 0 })
})

test('a card is sent along; the text has the link to RSC unless the card is the RSC post', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const card = { url: 'https://a.example/x', title: 'A page', description: 'About', picture: jpeg(1200, 630) }
  await bluesky.send(session(), post({ card }))
  expect(recordOf(w).embed).toEqual({ $type: 'app.bsky.embed.external', external: { uri: card.url, title: 'A page', description: 'About', thumb: expect.objectContaining({ $type: 'blob', mimeType: 'image/jpeg' }) } })
  expect(JSON.stringify(recordOf(w).facets)).toContain(`${WEB}/post/post-1`)
  w.records.clear()
  await bluesky.send(session(), post({ card: { ...card, url: `${WEB}/post/post-1`, picture: null } }))
  expect(recordOf(w).embed.external).not.toHaveProperty('thumb')
  expect(JSON.stringify(recordOf(w).facets)).not.toContain(`${WEB}/post/post-1`)
})

test('a quote: the card says what is quoted, or its address does; an edit keeps that', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const answers = 'https://garden.example/ferns', html = '<p>Yes</p>'
  const card = { url: answers, title: 'On ferns', description: '', picture: null }
  const textAfter = async (over: Partial<Outgoing>, changed: Partial<Outgoing>) => {
    w.records.clear()
    const { ok: sent } = await bluesky.send(session(), post({ html, answers, quotes: true, ...over })) as { ok: { remoteId: string; url: string } }
    const first = recordOf(w).text
    expect(await bluesky.edit(session(), sent, post({ html: '<p>No</p>', answers, quotes: true, ...changed }))).toHaveProperty('ok')
    return [first, recordOf(w).text, recordOf(w).embed?.external?.uri]
  }
  expect(await textAfter({ card }, {})).toEqual([expect.stringMatching(/^Yes\n\n/), expect.stringMatching(/^No\n\n/), answers])
  expect(await textAfter({}, {})).toEqual([expect.stringMatching(/^garden\.example\/ferns\n\nYes\n\n/), expect.stringMatching(/^garden\.example\/ferns\n\nNo\n\n/), undefined])
})

test('a card whose picture is too big or refused goes without it', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const card = { url: 'https://a.example/x', title: 'A page', description: '', picture: Buffer.alloc(1_000_001) }
  expect(await bluesky.send(session(), post({ card }))).toHaveProperty('ok')
  expect(w.times('uploadBlob')).toBe(0)
  w.records.clear()
  w.fail('uploadBlob', () => new Response('', { status: 400 }))
  expect(await bluesky.send(session(), post({ card: { ...card, picture: jpeg(2, 1) } }))).toHaveProperty('ok')
  expect(recordOf(w).embed.external).not.toHaveProperty('thumb')
})

test('pictures: with description and shape, instead of the card, and the text has the link', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const pictures = [{ jpeg: jpeg(800, 600), alt: 'A boat' }, { jpeg: Buffer.from('not measured'), alt: '' }]
  await bluesky.send(session(), post({ pictures, card: { url: `${WEB}/post/post-1`, title: 't', description: '', picture: jpeg(2, 1) } }))
  expect(recordOf(w).embed).toEqual({ $type: 'app.bsky.embed.images', images: [
    { alt: 'A boat', aspectRatio: { width: 800, height: 600 }, image: expect.objectContaining({ $type: 'blob' }) },
    { alt: '', image: expect.objectContaining({ $type: 'blob' }) },
  ] })
  expect(w.asked.filter((a) => a.name === 'uploadBlob').map((a) => a.type)).toEqual(['image/jpeg', 'image/jpeg'])
  expect(JSON.stringify(recordOf(w).facets)).toContain(`${WEB}/post/post-1`)
})

test('a picture that does not get there: again later, or refused, and no post', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const pictures = [{ jpeg: jpeg(8, 6), alt: '' }]
  for (const [status, kind] of [[429, 'later'], [502, 'later'], [413, 'refused']] as const) {
    w.fail('uploadBlob', () => new Response('', { status }))
    expect(Object.keys(await bluesky.send(session(), post({ pictures })))).toEqual([kind])
  }
  w.fail('uploadBlob', () => { throw new TypeError('fetch failed') })
  expect(await bluesky.send(session(), post({ pictures }))).toHaveProperty('later')
  expect(w.times('createRecord')).toBe(0)
})

test('a real reply names the post and the first of its thread', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const root = { uri: `at://${DID}/app.bsky.feed.post/3aaa`, cid: 'c-root' }
  const uri = `at://${BOB}/app.bsky.feed.post/3bbb`
  w.posts.push({ uri, cid: 'c-bob', record: { reply: { root, parent: root } } }, { uri: `at://${BOB}/app.bsky.feed.post/3ccc`, cid: 'c-top', record: {} })
  const answers = 'https://bsky.app/profile/bob.example/post/3bbb'
  await bluesky.send(session(), post({ replyTo: answers, answers }))
  expect(recordOf(w).reply).toEqual({ root, parent: { uri, cid: 'c-bob' } })
  expect(JSON.stringify(recordOf(w))).not.toContain(answers)
  w.records.clear()
  await bluesky.send(session(), post({ replyTo: `https://bsky.app/profile/${BOB}/post/3ccc` }))
  const top = { uri: `at://${BOB}/app.bsky.feed.post/3ccc`, cid: 'c-top' }
  expect(recordOf(w).reply).toEqual({ root: top, parent: top })
  expect(w.asked.filter((a) => a.url.startsWith(PUBLIC)).every((a) => a.auth === null)).toBe(true)
})

test('an answered post that is not there makes an ordinary post with its address', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  for (const answers of [`https://bsky.app/profile/${BOB}/post/3gone`, 'https://bsky.app/profile/nobody.example/post/3bbb', 'https://other.example/x']) {
    w.records.clear()
    expect(await bluesky.send(session(), post({ replyTo: answers, answers }))).toHaveProperty('ok')
    expect(recordOf(w)).not.toHaveProperty('reply')
    expect(JSON.stringify(recordOf(w).facets)).toContain(answers)
  }
  // No answer is not "not there": nothing was sent, so again later.
  w.fail('getPosts', () => new Response('', { status: 502 }))
  expect(await bluesky.send(session(), post({ replyTo: `https://bsky.app/profile/${BOB}/post/3x` }))).toHaveProperty('later')
})

test('never twice: after an unclear answer RSC looks whether the post is there', async () => {
  const { w, bluesky, connected, errorOf } = world()
  const { session } = await connected()
  const first = await bluesky.send(session(), post())
  expect(await bluesky.send(session(), post())).toEqual(first) // the second is an error 500 there
  expect(w.records.size).toBe(1)
  const look = w.asked.find((a) => a.name === 'getRecord')!
  expect([new URL(look.url).origin, look.auth]).toEqual([PDS, null])
  w.records.clear()
  // The connection drops after the post was made.
  w.fail('createRecord', (_req, body) => { const b = JSON.parse(body); w.records.set(`${b.repo}/${b.collection}/${b.rkey}`, { cid: 'c', value: b.record }); throw new TypeError('fetch failed') })
  expect(await bluesky.send(session(), post())).toEqual(first)
  w.records.clear()
  w.fail('createRecord', () => errorOf('InternalServerError', 500))
  expect(await bluesky.send(session(), post())).toHaveProperty('later')
  w.fail('getRecord', () => { throw new TypeError('fetch failed') })
  expect(await bluesky.send(session(), post())).toHaveProperty('unclear')
})

test('a no is for good, "too many" is not', async () => {
  const { w, bluesky, connected, errorOf } = world()
  const { session, row } = await connected()
  w.fail('createRecord', () => errorOf('InvalidRequest', 400))
  expect(await bluesky.send(session(), post())).toHaveProperty('refused')
  w.fail('createRecord', () => errorOf('RateLimitExceeded', 429))
  expect(await bluesky.send(session(), post())).toHaveProperty('later')
  expect(row.overs).toBe(0)
})

test('new keys are saved, and work once: several uses of one row wait for each other', async () => {
  const { w, bluesky, connected } = world()
  w.lifetime = 1
  const { session, row } = await connected()
  w.lifetime = 3600
  const [a, b, c] = [session(), session(), session()]
  const all = await Promise.all([bluesky.send(a, post()), bluesky.send(b, post({ key: 'post-2' })), bluesky.send(c, post({ key: 'post-3' }))])
  expect(all.every((o) => 'ok' in o)).toBe(true)
  expect(w.refreshes).toBe(1)
  expect(row).toMatchObject({ saves: 1, overs: 0 })
  expect(JSON.parse(row.sealed!).tokenSet).toMatchObject({ access_token: w.access, refresh_token: w.refresh })
  expect(w.revoked).toBe(false)
})

test('keys that Bluesky ends before their time are renewed on the way', async () => {
  const { w, bluesky, connected } = world()
  const { session, row } = await connected()
  w.access = 'another'
  expect(await bluesky.send(session(), post())).toHaveProperty('ok')
  expect([w.refreshes, row.saves, row.overs]).toEqual([1, 1, 0])
})

test('when the access is over the row goes, once', async () => {
  for (const lifetime of [1, 3600]) {
    const { w, bluesky, connected } = world()
    w.lifetime = lifetime
    const { session, row } = await connected()
    w.revoked = true
    expect(await bluesky.send(session(), post())).toEqual(CONNECT)
    expect(row.overs).toBe(1)
    expect(w.records.size).toBe(0)
  }
})

test('a login server that is only out of reach does not end the connection', async () => {
  for (const [name, fault] of [
    ['token', () => { throw new TypeError('fetch failed') }], ['token', () => new Response('', { status: 500 })], ['token', () => new Response('<html>')],
    ['oauth-authorization-server', () => { throw new TypeError('fetch failed') }], ['plc', () => new Response('', { status: 502 })],
  ] as [string, Fault][]) {
    const { w, bluesky, connected } = world()
    w.lifetime = 1
    const { session, row } = await connected()
    w.fail(name, fault)
    expect(await bluesky.send(session(), post())).toHaveProperty('later')
    expect(row.overs).toBe(0)
    w.faults = {}
    expect(await bluesky.send(session(), post())).toHaveProperty('ok')
  }
})

// The package checks these answers with zod, which makes a note for every wrong entry of a list: 5 MB of them end core.
test('an answer of a login or a renewal is small, one to a post may be larger', async () => {
  const large = (res: Response) => async () => Response.json({ ...await res.json() as object, more: 'x'.repeat(64 * 1024) })
  const tokens = (w: ReturnType<typeof world>['w']) => Response.json({ access_token: w.access, refresh_token: w.refresh, token_type: 'DPoP', expires_in: 3600, scope: 'atproto', sub: DID })
  {
    const { w, bluesky, yes } = world()
    const back = yes(await bluesky.begin('ann.example', 'mine'))
    w.fail('token', large(tokens(w)), 1)
    expect(await code(bluesky.finish(back, 'mine'))).toBe('unreachable')
  }
  {
    const { w, bluesky, connected } = world()
    w.lifetime = 1
    const { session, row } = await connected()
    w.fail('token', large(tokens(w)), 1)
    expect(await bluesky.send(session(), post())).toHaveProperty('later')
    expect(row.saves).toBe(0)
  }
  {
    const { w, bluesky, connected } = world()
    const { session } = await connected()
    w.fail('createRecord', large(Response.json({ uri: 'at://x', cid: 'c' })))
    expect(await bluesky.send(session(), post())).toHaveProperty('ok')
  }
})

test('an edit changes the text and keeps the rest, within five minutes', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const card = { url: `${WEB}/post/post-1`, title: 't', description: '', picture: jpeg(2, 1) }
  const { ok: sent } = await bluesky.send(session(), post({ card })) as { ok: { remoteId: string; url: string } }
  const before = recordOf(w)
  const changed = post({ html: '<p>Changed</p>' })
  expect(await bluesky.edit(session(), sent, changed)).toEqual({ ok: sent })
  expect(recordOf(w)).toEqual({ $type: before.$type, createdAt: T, embed: before.embed, text: 'Changed' })
  // The same again is done already: no second change there.
  vi.setSystemTime(Date.parse(T) + 6 * 60_000)
  expect(await bluesky.edit(session(), sent, changed)).toEqual({ ok: sent })
  expect(w.times('putRecord')).toBe(1)
  expect(await bluesky.edit(session(), sent, post())).toHaveProperty('refused')
  expect(w.times('putRecord')).toBe(1)
})

test('an edit without a clear answer: RSC looks', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const { ok: sent } = await bluesky.send(session(), post()) as { ok: { remoteId: string; url: string } }
  const changed = post({ html: '<p>Changed</p>' })
  w.fail('putRecord', () => new Response('', { status: 502 }))
  expect(await bluesky.edit(session(), sent, changed)).toHaveProperty('later')
  w.fail('putRecord', (_req, body) => { const b = JSON.parse(body); w.records.set(`${b.repo}/${b.collection}/${b.rkey}`, { cid: 'c', value: b.record }); return new Response('', { status: 502 }) })
  expect(await bluesky.edit(session(), sent, changed)).toEqual({ ok: sent })
  w.records.clear()
  expect(await bluesky.edit(session(), sent, changed)).toHaveProperty('refused')
  w.fail('getRecord', () => new Response('', { status: 502 }))
  expect(await bluesky.edit(session(), sent, changed)).toHaveProperty('later')
})

test('a copy is deleted, also when it is gone already', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  const { ok: sent } = await bluesky.send(session(), post()) as { ok: { remoteId: string; url: string } }
  w.fail('deleteRecord', () => new Response('', { status: 502 }), 1)
  expect(await bluesky.remove(session(), sent)).toHaveProperty('later')
  expect(await bluesky.remove(session(), sent)).toEqual({ ok: null })
  expect(w.records.size).toBe(0)
  w.fail('deleteRecord', () => { throw new TypeError('fetch failed') })
  expect(await bluesky.remove(session(), sent)).toEqual({ ok: null }) // it is not there
  w.fail('getRecord', () => new Response('', { status: 502 }))
  expect(await bluesky.remove(session(), sent)).toHaveProperty('unclear')
})

test('disconnecting gives the access back, never throws and leaves the row to the caller', async () => {
  const { w, bluesky, connected } = world()
  const { session, row } = await connected()
  await bluesky.signOut(session())
  expect(w.revoked).toBe(true)
  w.fail('revoke', () => { throw new TypeError('fetch failed') })
  w.fail('oauth-authorization-server', () => { throw new TypeError('fetch failed') })
  await bluesky.signOut(session())
  await bluesky.signOut({ ...session(), keys: {} })
  expect(row.overs).toBe(0)
})

test('a redirect is never followed, least of all with a key', async () => {
  const { w, bluesky, connected } = world()
  const { session } = await connected()
  w.fail('createRecord', () => new Response(null, { status: 307, headers: { location: 'https://evil.example/' } }))
  expect(await bluesky.send(session(), post())).toHaveProperty('later')
  expect(w.asked.some((a) => a.url.includes('evil.example'))).toBe(false)
})

test('no key, code or token is in an answer, an error or the log, however the servers fail', async () => {
  const everything = (v: unknown) => inspect(v, { depth: Infinity, showHidden: true, maxStringLength: Infinity, maxArrayLength: Infinity })
  // They say back what they were sent, and so do the errors on the way.
  const echo = (req: Request, body: string) => JSON.stringify([...req.headers]) + body
  const faults: Fault[] = [
    (req, body) => new Response(echo(req, body), { status: 500 }),
    (req, body) => Response.json({ error: 'invalid_request', error_description: echo(req, body), message: echo(req, body) }, { status: 400 }),
    (req, body) => Response.json({ error: 'invalid_grant', error_description: echo(req, body) }, { status: 400 }),
    (req, body) => new Response(echo(req, body), { status: 401, headers: { 'www-authenticate': `DPoP error="invalid_token", ${req.headers.get('authorization')}` } }),
    (req, body) => new Response(echo(req, body)),
    (req, body) => { throw Object.assign(new TypeError('fetch failed'), { request: req, body, cause: new Error(echo(req, body)) }) },
  ]
  for (const fault of faults) {
    for (const name of ['par', 'token', 'createRecord', 'putRecord', 'deleteRecord', 'uploadBlob', 'getRecord', 'revoke', 'oauth-authorization-server', 'plc']) {
      const { w, bluesky, connected, yes, login } = world()
      w.lifetime = 1
      const { session } = await connected()
      const got: unknown[] = []
      const back = yes(await bluesky.begin('ann.example', 'mine'))
      const { ok: sent } = await bluesky.send(session(), post()) as { ok: { remoteId: string; url: string } }
      w.fail(name, fault)
      const pictures = [{ jpeg: jpeg(8, 6), alt: '' }]
      for (const work of [
        () => bluesky.send(session(), post({ key: 'other', pictures })), () => bluesky.edit(session(), sent, post({ html: 'x' })), () => bluesky.remove(session(), sent),
        () => bluesky.signOut(session()),
      ]) got.push(await work())
      for (const work of [login, () => bluesky.begin('ann.example', 'mine'), () => bluesky.finish(back, 'mine')]) await work().then(() => {}, (err) => got.push(err, err.stack))
      const seen = everything(got) + everything(said)
      expect(w.secrets.size).toBeGreaterThan(3)
      for (const secret of [...w.secrets, JSON.parse(KEY).d]) expect(seen.includes(secret), `${name}: ${seen}`).toBe(false)
      expect(seen).not.toMatch(/SECRET|DPoP|eyJ/)
    }
  }
}, 30_000) // some sixty logins
