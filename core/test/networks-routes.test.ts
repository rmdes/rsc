import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../src/api/app.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { BlueskyLoginError, blueskyClientKey, createBluesky } from '../src/networks/bluesky.ts'
import { browserOf } from '../src/networks/keys.ts'
import { MastodonLoginError, type MastodonPending } from '../src/networks/mastodon.ts'
import { createOut } from '../src/networks/out.ts'
import { NetworkStore, type Found } from '../src/networks/store.ts'
import type { FromNetworks, Network, Outcome, Outgoing, Sealed, Sent, Session } from '../src/networks/types.ts'
import { createAnswers, type NetworkAnswer } from '../src/networks/answers.ts'
import { createNetworkWorker } from '../src/networks/worker.ts'
import { feedItem, makeTestApp, PUB } from './approval-helper.ts'
import { uniqueIp } from './auth-helper.ts'

const SERVER = 'https://m.example'
const DID = 'did:plc:annannannannannannannann'
const newKey = () => randomBytes(32).toString('base64url')

const said: unknown[] = []
beforeEach(() => {
  said.length = 0
  for (const how of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, how).mockImplementation((...a) => void said.push(a.map((x) => (x instanceof Error ? `${x.stack} ${JSON.stringify(x)}` : JSON.stringify(x))).join()))
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function fakeClient(sent: Sent) {
  return {
    send: vi.fn(async (_s: Session, _p: Outgoing): Promise<Outcome<Sent>> => ({ ok: sent })),
    edit: vi.fn(async (_s: Session, at: Sent, _p: Outgoing): Promise<Outcome<Sent>> => ({ ok: at })),
    remove: vi.fn(async (_s: Session, _at: Sent): Promise<Outcome<null>> => ({ ok: null })),
    signOut: vi.fn(async (_s: Session) => {}),
  }
}

async function setup({ on = true } = {}) {
  const t = await makeTestApp()
  const net = new NetworkStore(t.repo.raw)
  let nth = 0
  const mastodon = {
    ...fakeClient({ remoteId: '7', url: `${SERVER}/@ann/7` }),
    begin: vi.fn(async (server: string, redirectUri: string): Promise<MastodonPending> => {
      const state = `state-${++nth}`
      return { url: `${server}/oauth/authorize?state=${state}`, state, server, redirectUri, clientId: 'c', clientSecret: 'APP-SECRET', verifier: 'VERIFIER', domain: 'm.example', limit: 500, repeats: true }
    }),
    finish: vi.fn(async (_p: MastodonPending, _code: string): Promise<{ account: { accountId: string; address: string; server: string; limit: number }; keys: Sealed }> =>
      ({ account: { accountId: '1', address: 'ann@m.example', server: SERVER, limit: 500 }, keys: { token: 'TOKEN' } })),
  }
  // Compares the mark as the real one does (networks-bluesky.test.ts).
  const waiting = new Map<string, string>()
  const bluesky = {
    ...fakeClient({ remoteId: `at://${DID}/app.bsky.feed.post/3k`, url: `https://bsky.app/profile/${DID}/post/3k` }),
    clientMetadata: createBluesky({ publicUrl: PUB, clientKey: blueskyClientKey() }).clientMetadata,
    begin: vi.fn(async (_handle: string, state: string) => { waiting.set(`theirs-${++nth}`, state); return `https://login.example/?state=theirs-${nth}` }),
    finish: vi.fn(async (params: URLSearchParams, state: string) => {
      const id = params.get('state') ?? ''
      if (waiting.get(id) !== state) throw new BlueskyLoginError('expired')
      waiting.delete(id)
      return { account: { accountId: DID, address: 'ann.example', server: 'https://pds.example', limit: 300 }, keys: { token: 'TOKEN' } as Sealed }
    }),
  }
  const out = createOut({
    raw: t.repo.raw, publicUrl: PUB, itemOf: (id) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null })), copiesOf: (ids) => net.of(ids),
    readLink: async () => null, loadPhoto: async () => null, cards: { get: async () => 'busy' }, siteName: async () => 'RSC',
  })
  const worker = createNetworkWorker({ store: net, out, clients: { mastodon, bluesky }, answers: createAnswers() })
  const app = createApp({
    service: t.service, token: 'secret', auth: t.auth, users: t.repo, adminEmails: new Set(['boss@x.test']),
    feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false },
    sources: { service: createSourceService(t.repo, PUB), repo: t.repo.sources },
    logical: { store: t.store, acquisition: createAcquisition({ db: t.db }) },
    networks: { store: net, on: on ? { publicUrl: PUB, mastodon, bluesky, site: { begin: vi.fn(), finish: vi.fn(), signOut: vi.fn() }, worker } : null },
    webmentions: { store: t.webmentions, publicUrl: PUB, wake: () => {} },
  })
  const call = async (method: string, path: string, who: { cookie?: string; unlock?: string; key?: string }, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: {
        'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(),
        ...(who.cookie ? { cookie: who.cookie } : {}), ...(who.unlock ? { 'x-rsc-unlock': who.unlock } : {}), ...(who.key ? { 'x-api-key': who.key } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, text, body: text.startsWith('{') ? JSON.parse(text) : text }
  }
  const person = async (email: string, approved = true) => {
    const cookie = await t.register(email)
    const { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, new Date().toISOString())
    return { cookie, id: user.id, unlock: newKey() }
  }
  const ann = await person('ann@x.test')
  type Who = Awaited<ReturnType<typeof person>>
  const keyOf = (who: Who): string => net.devices.key(who.id, who.unlock, { name: 'Test', session: '' }, true)!
  const connect = (network: Network, who: Who = ann, over = {}) =>
    net.put(keyOf(who), { memberId: who.id, network, accountId: network === 'bluesky' ? DID : '1', address: network === 'bluesky' ? 'ann.example' : 'ann@m.example', server: network === 'bluesky' ? 'https://pds.example' : SERVER, limit: 500, ...over }, { token: 'TOKEN' })
  const settled = () => new Promise((r) => setTimeout(r, 30))
  let form = 0
  const publish = async (to: Network[] | undefined, who: Who = ann, over = {}) => {
    const res = await call('POST', '/posts', who, { content: 'Hello *there*', ...(to ? { copies: { to, form: `form-${++form}`, member: who.id, ...over } } : {}) })
    await settled()
    return { ...res, id: res.body.post?.id as string }
  }
  const rows = (id: string) => Object.fromEntries(net.copiesOf(id).map((c) => [c.network, c.state]))
  return { ...t, app, net, mastodon, bluesky, worker, call, person, ann, keyOf, connect, settled, publish, rows }
}
type S = Awaited<ReturnType<typeof setup>>
type Who = S['ann']

const startMastodon = async (s: S, who: Who = s.ann) => {
  const { body } = await s.call('POST', '/me/networks/mastodon/start', who, { server: 'M.example/@ann' })
  return { state: body.state as string, server: s.mastodon.begin.mock.lastCall![1].split('/').at(-1)! }
}
const startBluesky = async (s: S, who: Who = s.ann) => {
  const { body } = await s.call('POST', '/me/networks/bluesky/start', who, { handle: 'ann.example' })
  return { state: body.state as string, params: `?code=c&iss=i&${new URL(body.url).searchParams}` }
}

// ---- connecting ----------------------------------------------------------------

test('connect Mastodon: there and back, then this browser is connected and another one is not', async () => {
  const s = await setup()
  const start = await s.call('POST', '/me/networks/mastodon/start', s.ann, { server: ' M.example/@ann ' })
  expect(start).toMatchObject({ status: 200, body: { url: `${SERVER}/oauth/authorize?state=state-1`, state: 'state-1' } })
  const [server, back] = s.mastodon.begin.mock.lastCall!
  expect([server, back]).toEqual([SERVER, expect.stringMatching(/^https:\/\/rsc\.test\/connect\/mastodon\/[0-9a-f]{32}$/)])
  const finish = { server: back.split('/').at(-1), state: 'state-1', returned: 'state-1', code: 'CODE' }
  expect(await s.call('POST', '/me/networks/mastodon/finish', s.ann, finish)).toMatchObject({ status: 200, body: { address: 'ann@m.example' } })
  expect(s.mastodon.finish).toHaveBeenCalledWith(expect.objectContaining({ verifier: 'VERIFIER' }), 'CODE')
  const site = { network: 'site', here: null, elsewhere: null }, none = { network: 'bluesky', here: null, elsewhere: null }
  expect((await s.call('GET', '/me/networks', s.ann)).body).toEqual({ available: true, acts: null, knownSite: null, networks: [site, { network: 'mastodon', here: { address: 'ann@m.example', ticked: false }, elsewhere: null }, none], open: [], devices: [expect.objectContaining({ here: true })] })
  for (const unlock of [undefined, 'short', newKey()]) {
    expect((await s.call('GET', '/me/networks', { ...s.ann, unlock })).body.networks).toEqual([site, { network: 'mastodon', here: null, elsewhere: 'ann@m.example' }, none])
  }
  // Without the cookie too, so that a device that is not connected can say so.
  expect((await s.call('GET', '/me', { ...s.ann, unlock: undefined })).body.networks).toEqual(['mastodon'])
  // Used once.
  expect(await s.call('POST', '/me/networks/mastodon/finish', s.ann, finish)).toMatchObject({ status: 400, body: { error: 'expired' } })
})

test('connect Bluesky: there and back', async () => {
  const s = await setup()
  const back = await startBluesky(s)
  expect(back.state).toMatch(/^[\w-]{32}$/)
  expect(await s.call('POST', '/me/networks/bluesky/finish', s.ann, back)).toMatchObject({ status: 200, body: { address: 'ann.example' } })
  expect(s.net.mine(s.ann.id, browserOf(s.keyOf(s.ann), s.ann.id))).toMatchObject([{ network: 'bluesky', accountId: DID }])
})

test('a login begun by another member, or finished with another state, connects nothing', async () => {
  const s = await setup()
  const eve = await s.person('eve@x.test')
  const m = await startMastodon(s, eve), b = await startBluesky(s, eve), own = await startMastodon(s), ownB = await startBluesky(s)
  const mastodon = (body: object, who = s.ann) => s.call('POST', '/me/networks/mastodon/finish', who, { code: 'c', ...body })
  const bluesky = (body: object, who = s.ann) => s.call('POST', '/me/networks/bluesky/finish', who, body)
  const expired = { status: 400, body: { error: 'expired' } }
  // Eve's own link, whole; Eve's link with Ann's cookie; no cookie at all.
  expect(await mastodon({ ...m, returned: m.state })).toMatchObject(expired)
  expect(await mastodon({ server: m.server, state: own.state, returned: m.state })).toMatchObject(expired)
  expect(await mastodon({ server: m.server, returned: m.state })).toMatchObject(expired)
  expect(await bluesky(b)).toMatchObject(expired)
  expect(await bluesky({ params: b.params, state: ownB.state })).toMatchObject(expired)
  expect(await bluesky({ params: b.params })).toMatchObject(expired)
  // Without the key of a browser nothing can be kept, so no code is used up either.
  expect(await mastodon({ ...own, returned: own.state }, { ...s.ann, unlock: '' })).toMatchObject(expired)
  // Another server's way back.
  expect(await mastodon({ ...own, server: 'x', returned: own.state })).toMatchObject({ status: 400, body: { error: 'refused' } })
  expect(s.mastodon.finish).not.toHaveBeenCalled()
  expect(s.repo.raw.prepare('SELECT count(*) FROM network_links').pluck().get()).toBe(0)
  // Eve's logins were not used up by it.
  expect((await mastodon({ ...m, returned: m.state }, eve)).status).toBe(200)
  expect((await bluesky(b, eve)).status).toBe(200)
})

test('a login waits ten minutes, and somebody who says no is told so', async () => {
  const s = await setup()
  const no = await startMastodon(s)
  expect(await s.call('POST', '/me/networks/mastodon/finish', s.ann, { ...no, returned: no.state })).toMatchObject({ status: 400, body: { error: 'refused' } })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const late = await startMastodon(s)
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect((await s.call('POST', '/me/networks/mastodon/finish', s.ann, { ...late, returned: late.state, code: 'c' })).body).toEqual({ error: 'expired' })
})

test('what goes wrong is a code, and ten starts an hour are all', async () => {
  const s = await setup()
  const start = (network: Network, body: object, who = s.ann) => s.call('POST', `/me/networks/${network}/start`, who, body)
  expect(await start('mastodon', { server: 'no server' })).toMatchObject({ status: 400, body: { error: 'address' } })
  s.mastodon.begin.mockRejectedValueOnce(new MastodonLoginError('no-mastodon'))
  expect(await start('mastodon', { server: 'm.example' })).toMatchObject({ status: 400, body: { error: 'no-mastodon' } })
  s.bluesky.begin.mockRejectedValueOnce(new BlueskyLoginError('unreachable'))
  expect(await start('bluesky', { handle: 'ann.example' })).toMatchObject({ status: 400, body: { error: 'unreachable' } })
  s.bluesky.begin.mockRejectedValueOnce(Object.assign(new Error('SECRET'), { request: { key: 'SECRET' } }))
  expect(await start('bluesky', { handle: 'ann.example' })).toMatchObject({ status: 500, body: { error: 'internal error' } })
  expect(said.length).toBe(1)
  expect(String(said)).not.toContain('SECRET')
  for (let i = 0; i < 7; i++) expect((await start('mastodon', { server: 'm.example' })).status).toBe(200)
  expect(await start('bluesky', { handle: 'ann.example' })).toMatchObject({ status: 429, body: { error: 'too-many' } })
  expect((await start('mastodon', { server: 'm.example' }, await s.person('eve@x.test'))).status).toBe(200)
})

test('an access that cannot be kept is given back at once', async () => {
  const s = await setup()
  s.connect('mastodon', s.ann, { accountId: '2' })
  const one = await startMastodon(s)
  expect(await s.call('POST', '/me/networks/mastodon/finish', s.ann, { ...one, returned: one.state, code: 'c' })).toMatchObject({ status: 400, body: { error: 'other-account' } })
  expect(s.mastodon.signOut).toHaveBeenCalledTimes(1)
  expect(s.mastodon.signOut.mock.calls[0][0]).toMatchObject({ link: { accountId: '1', server: SERVER }, keys: { token: 'TOKEN' } })
  // Blocked while the login was on its way.
  const bob = await s.person('bob@x.test')
  const two = await startBluesky(s, bob)
  s.bluesky.finish.mockImplementationOnce(async () => {
    s.repo.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(bob.id)
    return { account: { accountId: DID, address: 'ann.example', server: 'https://pds.example', limit: 300 }, keys: { token: 'TOKEN' } }
  })
  expect((await s.call('POST', '/me/networks/bluesky/finish', bob, two)).status).toBe(403)
  expect(s.bluesky.signOut).toHaveBeenCalledTimes(1)
})

test('disconnect gives the access back and ends it in all browsers', async () => {
  const s = await setup()
  s.connect('mastodon')
  s.connect('mastodon', { ...s.ann, unlock: newKey() })
  expect(await s.call('DELETE', '/me/networks/mastodon', s.ann)).toMatchObject({ status: 200, body: { ok: true } })
  expect(s.mastodon.signOut.mock.calls[0][0].keys).toEqual({ token: 'TOKEN' })
  expect(s.repo.raw.prepare('SELECT count(*) FROM network_links').pluck().get()).toBe(0)
  expect((await s.call('DELETE', '/me/networks/other', s.ann)).status).toBe(404)
})

test('who may do it: registered, and approved where something is connected or copied', async () => {
  const s = await setup()
  const guest = { cookie: await s.guest(), unlock: newKey() }, waits = await s.person('new@x.test', false)
  const connecting = [['POST', '/me/networks/mastodon/start'], ['POST', '/me/networks/bluesky/start'], ['POST', '/me/networks/mastodon/finish'], ['POST', '/me/networks/bluesky/finish']]
  const all = [...connecting, ['GET', '/me/networks'], ['DELETE', '/me/networks/mastodon'], ['POST', '/me/copies/x/mastodon'], ['GET', '/me/posts/x/copies'],
    ['GET', '/me/networks/answers'], ['POST', '/me/networks/answers/x'], ['PUT', '/me/networks/mode'], ['DELETE', '/me/networks/blocks/1']]
  for (const [method, path] of all) {
    const body = method === 'POST' ? { do: 'again', server: 'm.example', handle: 'ann.example' } : undefined
    expect((await s.call(method, path, {}, body)).status, path).toBe(401)
    expect((await s.call(method, path, guest, body)).status, path).toBe(403)
  }
  for (const [method, path] of connecting) expect(await s.call(method, path, waits, { server: 'm.example', handle: 'ann.example' })).toMatchObject({ status: 403, body: { error: 'available once your account is approved' } })
  for (const [method, path] of all.slice(-4)) expect((await s.call(method, path, waits, method === 'GET' ? undefined : {})).status, path).toBe(403)
  expect((await s.call('GET', '/me/networks', waits)).status).toBe(200)
  expect([s.mastodon.begin, s.bluesky.begin].some((f) => f.mock.calls.length)).toBe(false)
})

test('Bluesky reads who this site is without a session, and only the public part of the key', async () => {
  const s = await setup()
  const { status, body } = await s.call('GET', '/bluesky-client.json', {})
  expect([status, body.client_id, body.redirect_uris]).toEqual([200, `${PUB}/bluesky-client.json`, [`${PUB}/connect/bluesky`]])
  expect(body.jwks.keys[0]).not.toHaveProperty('d')
})

test('without a public address nothing is available, and posts go on as before', async () => {
  const s = await setup({ on: false })
  expect((await s.call('GET', '/me/networks', s.ann)).body).toMatchObject({ available: false, open: [] })
  expect((await s.call('GET', '/bluesky-client.json', {})).status).toBe(404)
  expect((await s.call('POST', '/me/networks/mastodon/start', s.ann, { server: 'm.example' })).status).toBe(404)
  const post = await s.publish(['mastodon'])
  expect(post.status).toBe(201)
  expect((await s.call('PATCH', `/posts/${post.id}`, s.ann, { content: 'two' })).status).toBe(200)
  expect((await s.call('DELETE', `/posts/${post.id}`, s.ann)).body).toEqual({ ok: true, left: [] })
})

// ---- posting, editing, deleting -------------------------------------------------

test('a post goes where the ticks say, and the choice is kept also when it is empty', async () => {
  const s = await setup()
  s.connect('mastodon'); s.connect('bluesky')
  const ticks = async () => (await s.call('GET', '/me/networks', s.ann)).body.networks.slice(1).map((n: { here: { ticked: boolean } }) => n.here.ticked)
  const open = vi.spyOn(s.net, 'openSession')
  const post = await s.publish(['mastodon'])
  expect(post.status).toBe(201)
  expect([Object.keys(post.body), post.body.missed]).toEqual([['post', 'missed'], []])
  expect(s.rows(post.id)).toEqual({ mastodon: 'sent' })
  expect(open.mock.calls.map((c) => c[1])).toEqual(['mastodon'])
  expect(await ticks()).toEqual([true, false])
  await s.publish(undefined) // no ticks were shown
  expect(await ticks()).toEqual([true, false])
  const none = await s.publish([])
  expect([s.rows(none.id), await ticks()]).toEqual([{}, [false, false]])
})

test('nothing is copied for guests, for those who wait, or for a form begun as somebody else', async () => {
  const s = await setup()
  s.connect('mastodon')
  const eve = await s.person('eve@x.test')
  expect((await s.publish(['mastodon'], s.ann, { member: eve.id })).status).toBe(201)
  const waits = await s.person('new@x.test', false)
  expect((await s.publish(['mastodon'], waits)).status).toBe(202)
  const cookie = await s.guest()
  const guest = { cookie, id: (await s.me(cookie)).user.id, unlock: newKey() }
  expect((await s.publish(['mastodon'], guest)).status).toBe(202)
  await s.service.setSetting('approval', 'off') // guests' posts go out at once now
  expect((await s.publish(['mastodon'], guest)).status).toBe(201)
  for (const unlock of ['', 'x'.repeat(42), newKey()]) expect((await s.publish(['mastodon'], { ...s.ann, unlock })).status).toBe(201)
  for (const copies of [null, 'x', { to: 'mastodon', form: 'f', member: s.ann.id }, { to: ['mastodon'], member: s.ann.id }, { to: ['x'], form: 'f', member: s.ann.id }]) {
    expect((await s.call('POST', '/posts', s.ann, { content: 'x', copies })).status).toBe(201)
  }
  await s.settled()
  expect(s.mastodon.send).not.toHaveBeenCalled()
  expect(s.repo.raw.prepare('SELECT count(*) FROM post_copies').pluck().get()).toBe(0)
  expect((await s.call('GET', '/me/networks', s.ann)).body.networks[1].here.ticked).toBe(false)
})

test('whatever breaks about networks, a post is published, changed and deleted', async () => {
  const s = await setup()
  s.connect('mastodon')
  const post = await s.publish(['mastodon'])
  for (const f of ['tick', 'openSession', 'copiesOf'] as const) vi.spyOn(s.net, f).mockImplementation(() => { throw Object.assign(new Error('SECRET'), { unlock: s.ann.unlock }) })
  expect((await s.publish(['mastodon'])).status).toBe(201)
  expect((await s.call('PATCH', `/posts/${post.id}`, s.ann, { content: 'two' })).body.post.content).toBe('two')
  expect((await s.call('DELETE', `/posts/${post.id}`, s.ann)).status).toBe(200)
  expect(await s.service.getPost(post.id)).toBeUndefined()
  expect(said.length).toBe(3)
  expect(String(said)).not.toMatch(new RegExp(`SECRET|${s.ann.unlock}`))
})

test('an edit goes to the copies that are there', async () => {
  const s = await setup()
  s.connect('mastodon'); s.connect('bluesky')
  const post = await s.publish(['mastodon'])
  const open = vi.spyOn(s.net, 'openSession')
  expect((await s.call('PATCH', `/posts/${post.id}`, s.ann, { content: 'two' })).status).toBe(200)
  await s.settled()
  expect(s.mastodon.edit.mock.calls.map((c) => c[2].html)).toEqual([expect.stringContaining('two')])
  expect(open.mock.calls.map((c) => c[1])).toEqual(['mastodon'])
})

test('deleting a post deletes its copies, and says what is left', async () => {
  const s = await setup()
  s.connect('mastodon'); s.connect('bluesky')
  const post = await s.publish(['mastodon', 'bluesky'])
  s.bluesky.remove.mockResolvedValue({ later: 'busy' })
  // Not somebody else's.
  const eve = await s.person('eve@x.test')
  expect((await s.call('DELETE', `/posts/${post.id}`, eve)).status).toBe(403)
  expect(s.mastodon.remove).not.toHaveBeenCalled()
  const url = `https://bsky.app/profile/${DID}/post/3k`
  expect((await s.call('DELETE', `/posts/${post.id}`, s.ann)).body).toEqual({ ok: true, left: [{ network: 'bluesky', url, state: 'sent' }] })
  expect(await s.service.getPost(post.id)).toBeUndefined()
  expect((await s.call('GET', '/me/networks', s.ann)).body.open).toEqual([
    { postId: post.id, network: 'bluesky', server: 'https://pds.example', url, state: 'sent', why: null, postGone: true, text: null, here: true },
  ])
  const act = (what: string, who: { cookie?: string; unlock?: string } = s.ann, network = 'bluesky') => s.call('POST', `/me/copies/${post.id}/${network}`, who, { do: what })
  expect(await act('delete', eve)).toMatchObject({ status: 404 })
  expect(await act('forget', eve)).toMatchObject({ status: 404 })
  expect(await act('delete', { cookie: s.ann.cookie })).toMatchObject({ status: 409, body: { error: 'not-connected' } })
  expect(await act('again')).toMatchObject({ status: 409, body: { error: 'nothing-to-do' } })
  expect(await act('delete')).toMatchObject({ status: 409, body: { error: 'still-there' } })
  s.bluesky.remove.mockResolvedValue({ ok: null })
  expect(await act('delete')).toMatchObject({ status: 200, body: { ok: true } })
  expect(await act('delete')).toMatchObject({ status: 404 })
  expect(await act('other')).toMatchObject({ status: 400 })
})

test('an admin, and a key of the member, leave the copies to the member', async () => {
  const s = await setup()
  s.connect('mastodon')
  const one = await s.publish(['mastodon']), two = await s.publish(['mastodon'])
  const boss = { cookie: await s.admin(), unlock: s.ann.unlock }
  expect((await s.call('DELETE', `/admin/posts/${one.id}`, boss, { category: 'spam' })).body).toEqual({ ok: true })
  const made = await s.call('POST', '/me/api-keys', s.ann, { name: 'k', permissions: { posts: ['write'] } })
  const key = { key: made.body.key as string, unlock: s.ann.unlock }
  expect((await s.call('POST', '/me/posts', key, { content: 'x', copies: { to: ['mastodon'], form: 'f', member: s.ann.id } })).status).toBe(201)
  expect((await s.call('PATCH', `/me/posts/${two.id}`, key, { content: 'two' })).status).toBe(200)
  expect((await s.call('DELETE', `/me/posts/${two.id}`, key)).body).toEqual({ ok: true })
  await s.settled()
  expect([s.mastodon.send.mock.calls.length, s.mastodon.edit.mock.calls.length, s.mastodon.remove.mock.calls.length]).toEqual([2, 0, 0])
  expect((await s.call('GET', '/me/networks', s.ann)).body.open.map((o: { postId: string; postGone: boolean }) => [o.postId, o.postGone])).toEqual([[two.id, true], [one.id, true]])
})

// ---- what the author and everybody see -----------------------------------------------

test('a copy that failed can be tried again or forgotten; one that is there cannot be forgotten', async () => {
  const s = await setup()
  s.connect('mastodon')
  s.mastodon.send.mockResolvedValueOnce({ refused: 'too long' })
  const post = await s.publish(['mastodon'])
  expect((await s.call('GET', '/me/networks', s.ann)).body.open).toEqual([
    { postId: post.id, network: 'mastodon', server: SERVER, url: null, state: 'refused', why: 'too long', postGone: false, text: 'Hello there', here: true },
  ])
  const act = (what: string, who: { cookie?: string; unlock?: string } = s.ann) => s.call('POST', `/me/copies/${post.id}/mastodon`, who, { do: what })
  expect(await act('delete')).toMatchObject({ status: 409, body: { error: 'nothing-to-do' } })
  expect(await act('again', { cookie: s.ann.cookie })).toMatchObject({ status: 409, body: { error: 'not-connected' } })
  s.repo.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(s.ann.id)
  expect((await act('again')).status).toBe(403)
  s.repo.people.stampApproved(s.ann.id, new Date().toISOString())
  expect(await act('again')).toMatchObject({ status: 200, body: { ok: true } })
  await s.settled()
  expect(s.rows(post.id)).toEqual({ mastodon: 'sent' })
  expect((await act('forget')).status).toBe(404)
  s.mastodon.send.mockResolvedValueOnce({ refused: 'no' })
  const other = await s.publish(['mastodon'])
  expect((await s.call('POST', `/me/copies/${other.id}/mastodon`, s.ann, { do: 'forget' })).body).toEqual({ ok: true })
  expect(s.rows(other.id)).toEqual({})
})

test('the author sees every copy of a post, and what an edit will do to it', async () => {
  const s = await setup()
  s.connect('mastodon'); s.connect('bluesky')
  const post = await s.publish(['mastodon', 'bluesky'])
  const of = async (who: { cookie?: string; unlock?: string } = s.ann) => (await s.call('GET', `/me/posts/${post.id}/copies`, who)).body.copies
  const until = new Date(Date.parse(post.body.post.publishedAt) + 5 * 60_000).toISOString()
  const base = { state: 'sent', why: null, here: true }
  const m = { ...base, network: 'mastodon', url: `${SERVER}/@ann/7`, edit: 'follows', until: null }
  const b = { ...base, network: 'bluesky', url: `https://bsky.app/profile/${DID}/post/3k`, edit: 'follows', until }
  expect(await of()).toEqual([m, b])
  expect(await of({ cookie: s.ann.cookie })).toEqual([{ ...m, here: false, edit: 'not-connected' }, { ...b, here: false, edit: 'not-connected', until: null }])
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(until) + 1 })
  expect(await of()).toEqual([m, { ...b, edit: 'no', until: null }])
  vi.useRealTimers()
  s.net.claimEdit(post.id, 'bluesky') // the one change is used up
  expect((await of())[1]).toMatchObject({ edit: 'no' })
  const eve = await s.person('eve@x.test')
  expect((await s.call('GET', `/me/posts/${post.id}/copies`, eve)).status).toBe(404)
})

test('everybody sees where a post is too, with one question for a whole list, and feeds do not say it', async () => {
  const s = await setup()
  s.connect('mastodon')
  const post = await s.publish(['mastodon'])
  s.mastodon.send.mockResolvedValueOnce({ unclear: 'no answer' })
  const unclear = await s.publish(['mastodon'])
  const plain = await s.publish(undefined)
  const remote = await feedItem(s, 'https://feed.test/rss', 'https://feed.test/1')
  const asked = vi.spyOn(s.net, 'of')
  const copies = [{ network: 'mastodon', url: `${SERVER}/@ann/7` }]
  const { timeline } = (await s.call('GET', '/timeline', {})).body as { timeline: { id: string; copies?: object[] }[] }
  expect(Object.fromEntries(timeline.map((i) => [i.id, i.copies]))).toEqual({ [post.id]: copies, [unclear.id]: undefined, [plain.id]: undefined, [remote]: undefined })
  expect(asked).toHaveBeenCalledTimes(1)
  const { nodes } = (await s.call('GET', `/post/${post.id}/thread`, {})).body
  expect(nodes[0].item.copies).toEqual(copies)
  for (const path of ['/users/rss.xml', `/post/${post.id}/comments.xml`]) expect((await s.call('GET', path, {})).text).not.toContain('m.example')
})

// ---- what comes back -----------------------------------------------------------------

const mia = { person: 'mia@fern.example', name: 'Mia', handle: 'Mia@fern.example', profile: 'https://fern.example/@Mia' }
const tom = { person: 'tom@m.example', name: 'Tom', handle: 'tom@m.example', profile: `${SERVER}/@tom` }
const answer = (id: string, over: Partial<NetworkAnswer> = {}): NetworkAnswer =>
  ({ id, parentId: '7', ...mia, text: `text ${id}`, url: `https://fern.example/@Mia/${id}`, publishedAt: '2026-12-30T00:00:00.000Z', ...over })
const NOBODY = { cookie: '' }

async function withAnswers() {
  const s = await setup()
  s.connect('mastodon')
  const { id } = await s.publish(['mastodon'])
  const save = (found: Partial<Found>, postId = id) => {
    s.repo.raw.prepare(`INSERT OR IGNORE INTO network_reads (post_id, network, due_at) VALUES (?, 'mastodon', '')`).run(postId)
    return s.net.saveRead({ postId, network: 'mastodon', accountId: '1', server: SERVER, remoteId: '7', likes: 0, shares: 0 }, { answers: [], gone: [], ...found }, new Date().toISOString())
  }
  const boss = { cookie: await s.admin() }
  const thread = async (postId = id) => (await s.call('GET', `/post/${postId}/thread`, NOBODY)).body
  const below = async (postId = id) => (await thread(postId)).fromNetworks as FromNetworks | null
  const texts = async () => (await below())?.answers.map((a) => a.text) ?? []
  const key = (remote: string, kind = 'answer') => s.net.cameBack(id).items.find((a) => a.id === remote && a.kind === kind)!.key
  const act = (what: string, remote: string, who: { cookie?: string } = s.ann, kind?: string) =>
    s.call('POST', `${who === boss ? '/admin' : '/me'}/networks/answers/${key(remote, kind)}`, who, { do: what })
  const lists = async () => (await s.call('GET', '/me/networks/answers', s.ann)).body
  const adminLists = async (query = '') => (await s.call('GET', `/admin/networks${query}`, boss)).body
  return { ...s, id, save, boss, thread, below, texts, key, act, lists, adminLists }
}
const OK = { status: 200, body: { ok: true } }
const no = (error: string, status = 409) => ({ status, body: { error } })

test('below the post: likes and shares in rows, and answers, for everybody; in no feed, timeline or number', async () => {
  const s = await withAnswers()
  expect(await s.below()).toBeNull()
  const people = Array.from({ length: 7 }, (_, i) => ({ ...tom, person: `p${i}@x`, name: `P${i}` }))
  s.save({ answers: [answer('1')], likes: { count: 9, people }, shares: { count: 1, people: [tom] } })
  const key = s.key('1')
  const row = (name: string) => ({ name, from: 'mastodon', handle: '@tom@m.example', site: null, url: tom.profile, picture: null })
  expect((await s.thread()).rows).toEqual([{ kind: 'like', count: 9, people: people.map((p) => row(p.name)) }, { kind: 'repost', count: 1, people: [row('Tom')] }])
  expect(await s.below()).toEqual({
    answers: [{ key, network: 'mastodon', parentKey: null, name: 'Mia', handle: mia.handle, profile: mia.profile, text: 'text 1', url: 'https://fern.example/@Mia/1', publishedAt: '2026-12-30T00:00:00.000Z', picture: null, postId: s.id }],
  })
  const reply = (await s.call('POST', '/posts', s.ann, { content: 'x', inReplyTo: s.id })).body.post.id
  expect(await s.below(reply)).toEqual(await s.below()) // the whole conversation on each page of it
  expect((await s.thread()).nodes[0].item.directReplyCount).toBe(1)
  for (const path of ['/timeline', `/post/${s.id}`, '/users/rss.xml', `/post/${s.id}/comments.xml`]) expect((await s.call('GET', path, NOBODY)).text).not.toContain('text 1')
  expect((await s.call('GET', `/post/${await feedItem(s, 'https://feed.test/rss', 'https://feed.test/1')}/thread`, NOBODY)).body.fromNetworks).toBeNull()
})

test('an answer to a reply stands on the pages that have that reply, not on that of the one beside it', async () => {
  const s = await withAnswers(), reply = async (content: string) => (await s.call('POST', '/posts', s.ann, { content, inReplyTo: s.id })).body.post.id as string
  const one = await reply('one'), two = await reply('two')
  s.repo.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) SELECT ?, network, member_id, 'g', account_id, server, 'sent', '8', 'https://m.example/8', sent_at FROM post_copies WHERE post_id = ?`).run(one, s.id)
  s.save({ answers: [answer('1'), answer('2', { parentId: '8' }), answer('3', { parentId: '2' })] })
  const on = async (id: string) => (await s.below(id))!.answers.map((a) => a.text).sort()
  expect([await on(s.id), await on(one), await on(two)]).toEqual([['text 1', 'text 2', 'text 3'], ['text 1', 'text 2', 'text 3'], ['text 1']])
})

test('if it cannot be read, the page is shown without it', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1')] })
  vi.spyOn(s.net, 'fromNetworks').mockImplementation(() => { throw new Error('no') })
  expect(await s.thread()).toMatchObject({ fromNetworks: null, requestedLogicalItemId: s.id })
})

test('a deleted post, a member nobody sees and "off" show nothing', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1')], likes: { count: 1, people: [tom] } })
  const reply = await s.publish(undefined, s.ann)
  s.repo.raw.prepare(`INSERT INTO network_replies VALUES (?, ?)`).run(reply.id, s.key('1'))
  const label = () => s.net.answersThere([reply.id]).size
  const mode = (m: string) => s.call('PUT', '/me/networks/mode', s.ann, { mode: m })
  expect(await mode('never')).toMatchObject({ status: 400 })
  expect(await mode('off')).toMatchObject(OK)
  expect([await s.below(), label(), (await s.lists()).mode]).toEqual([null, 0, 'off'])
  await mode('show')
  expect([await s.texts(), label()]).toEqual([['text 1'], 1])
  s.repo.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(s.ann.id)
  expect([s.net.fromNetworks(s.id), label()]).toEqual([null, 0])
  s.repo.people.stampApproved(s.ann.id, new Date().toISOString())
  await s.call('DELETE', `/posts/${s.id}`, s.ann)
  expect([s.net.fromNetworks(s.id), label()]).toEqual([null, 0])
})

test('a member removes, shows again and blocks on own posts only', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1'), answer('2', { parentId: '1', ...tom })], likes: { count: 3, people: [mia, tom] } })
  const eve = await s.person('eve@x.test')
  expect(await s.act('remove', '1', eve)).toMatchObject(no('unknown answer', 404))
  expect((await s.act('hide', '1')).status).toBe(400)
  expect(await s.act('remove', '1')).toMatchObject(OK)
  expect((await s.below())!.answers).toMatchObject([{ text: 'text 2', parentKey: null }])
  const { postId, postText, byAdmin, kind } = (await s.lists()).removed[0]
  expect([postId, postText, byAdmin, kind]).toEqual([s.id, 'Hello there', false, 'answer'])
  expect(await s.act('show', '1')).toMatchObject(OK)
  expect((await s.below())!.answers).toMatchObject([{ text: 'text 1' }, { text: 'text 2', parentKey: s.key('1') }])
  // Also likes. The number goes down with them.
  expect(await s.act('block', '1')).toMatchObject(OK)
  expect(await s.texts()).toEqual(['text 2'])
  expect((await s.thread()).rows).toMatchObject([{ count: 2, people: [{ name: 'Tom' }] }])
  const lists = await s.lists()
  expect(lists.removed.map((a: { kind: string; text: string | null; url: string | null }) => [a.kind, a.text, a.url]).sort()).toEqual([['answer', 'text 1', 'https://fern.example/@Mia/1'], ['like', null, null]])
  expect(lists.blocked).toMatchObject([{ network: 'mastodon', person: mia.person, name: 'Mia' }])
  expect(await s.act('show', '1')).toMatchObject(no('blocked'))
  const lift = (who: { cookie?: string }) => s.call('DELETE', `/me/networks/blocks/${lists.blocked[0].id}`, who)
  expect(await lift(eve)).toMatchObject(no('unknown block', 404))
  expect(await lift(s.ann)).toMatchObject(OK)
  expect(await s.texts()).toEqual(['text 2']) // shows nothing by itself
  expect(await s.act('show', '1')).toMatchObject(OK)
  expect(await s.texts()).toEqual(['text 1', 'text 2'])
})

test('the member\'s lists: what is shown, waits and was removed, newest first, at most 100 of each, of own posts', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1')], likes: { count: 1, people: [mia] }, shares: { count: 1, people: [tom] } })
  const kinds = async () => { const l = await s.lists(); return ['shown', 'waiting', 'removed'].map((k) => l[k].map((a: { kind: string }) => a.kind)) }
  expect(await kinds()).toEqual([['share', 'like', 'answer'], [], []])
  expect((await s.lists()).shown[0]).toEqual({
    key: s.key(tom.person, 'share'), network: 'mastodon', kind: 'share', name: 'Tom', handle: tom.handle, profile: tom.profile, text: null, url: null,
    picture: null, publishedAt: expect.any(String), postId: s.id, postText: 'Hello there', start: null, byAdmin: false,
  })
  await s.act('remove', mia.person, s.boss, 'like') // the member's side still says shown
  expect(await kinds()).toEqual([['share', 'answer'], [], ['like']])
  await s.act('block', tom.person, s.ann, 'share') // somebody who only shared
  expect(await kinds()).toEqual([['answer'], [], ['share', 'like']])
  expect((await s.call('GET', '/me/networks/answers', await s.person('eve@x.test'))).body).toEqual({ mode: 'show', count: 0, shown: [], waiting: [], removed: [], blocked: [] })
  s.save({ answers: Array.from({ length: 120 }, (_, i) => answer(`n${i}`)) })
  expect((await kinds()).map((k) => k.length)).toEqual([100, 0, 2])
})

test('on hold nothing is seen before the member shows it, not even the number', async () => {
  const s = await withAnswers()
  await s.call('PUT', '/me/networks/mode', s.ann, { mode: 'hold' })
  s.save({ answers: [answer('1')], likes: { count: 3, people: [mia, tom] } })
  expect([await s.below(), (await s.lists()).waiting.length]).toEqual([null, 3])
  expect(await s.act('show', '1', s.boss)).toMatchObject(no('by-member'))
  await s.act('show', '1'); await s.act('show', tom.person, s.ann, 'like')
  expect(await s.below()).toMatchObject({ answers: [{ text: 'text 1' }] })
  expect((await s.thread()).rows).toMatchObject([{ count: 1, people: [{ name: 'Tom' }] }])
  // An admin's removal and its end leave the member's choice as it was.
  await s.act('remove', mia.person, s.boss, 'like')
  expect((await s.lists()).waiting).toHaveLength(0)
  await s.act('show', mia.person, s.boss, 'like')
  expect((await s.lists()).waiting).toHaveLength(1)
})

test('the number in the menu counts what waits, from websites and from there', async () => {
  const s = await withAnswers(), { raw } = s.repo
  const number = async (who: { cookie?: string } = s.ann) => (await s.call('GET', '/me', who)).body.waitingResponses
  const mode = (m: string) => s.call('PUT', '/me/networks/mode', s.ann, { mode: m })
  await mode('hold')
  s.save({ answers: [answer('1'), answer('2')], likes: { count: 1, people: [mia] } })
  raw.prepare(`INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state) VALUES ('w', ?, 'https://a.test/1', 'https://a.test/1', 'a.test', 'like', 'Greg', '', '', '2026-12-30', '2026-12-30', 'waiting')`).run(s.id)
  expect([await number(), await number(await s.person('eve@x.test'))]).toEqual([4, 0])
  await s.act('show', '1'); await s.act('remove', '2')
  expect(await number()).toBe(2)
  // The list ends at 100, the number does not.
  s.save({ answers: Array.from({ length: 120 }, (_, i) => answer(`n${i}`)) })
  expect([await number(), (await s.lists()).count, (await s.lists()).waiting.length]).toEqual([122, 121, 100])
  raw.prepare(`DELETE FROM network_answers WHERE remote_id LIKE 'n%'`).run()
  // Without its words it is in no list.
  raw.prepare(`UPDATE network_answers SET state = 'waiting', text = NULL WHERE kind = 'answer'`).run()
  expect([await number(), (await s.lists()).waiting.length]).toEqual([2, 1])
  await mode('off')
  expect([await number(), (await s.lists()).count]).toEqual([1, 0])
  await mode('show') // what was held still waits
  expect(await number()).toBe(2)
  raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(s.ann.id)
  expect(await number()).toBe(1)
  s.repo.people.stampApproved(s.ann.id, new Date().toISOString())
  vi.spyOn(s.net, 'countWaiting').mockImplementation(() => { throw new Error('no') })
  expect(await s.call('GET', '/me', s.ann)).toMatchObject({ status: 200, body: { waitingResponses: 1 } })
})

test('what an admin removed the member cannot show; what the member removed an admin cannot', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1'), answer('2')] })
  expect(await s.act('remove', '1', s.boss)).toMatchObject(OK)
  expect((await s.lists()).removed).toMatchObject([{ byAdmin: true }])
  expect(await s.act('show', '1')).toMatchObject(no('by-admin'))
  await s.act('remove', '2')
  expect(await s.act('show', '2', s.boss)).toMatchObject(no('by-member'))
  // Both: the admin's end leaves the member's.
  await s.act('remove', '1')
  expect(await s.act('show', '1', s.boss)).toMatchObject(OK)
  expect((await s.lists()).removed.map((a: { byAdmin: boolean }) => a.byAdmin)).toEqual([false, false])
  expect(await s.texts()).toEqual([])
  await s.act('show', '1'); await s.act('show', '2')
  expect(await s.texts()).toEqual(['text 1', 'text 2'])
})

test('an admin blocks a person on all posts; with both blocks, lifting one leaves the other', async () => {
  const s = await withAnswers()
  const eve = await s.person('eve@x.test')
  s.connect('mastodon', eve, { accountId: '9' })
  const other = await s.publish(['mastodon'], eve)
  s.save({ answers: [answer('1')] }); s.save({ answers: [answer('5')] }, other.id)
  expect(await s.act('block', '1')).toMatchObject(OK) // Ann's own
  expect((await s.below(other.id))!.answers).toHaveLength(1)
  expect(await s.act('block', '1', s.boss)).toMatchObject(OK)
  expect(await s.act('block', '1', s.boss)).toMatchObject(OK)
  expect(await s.below(other.id)).toBeNull()
  s.save({ answers: [answer('6')] }, other.id)
  expect(await s.below(other.id)).toBeNull()
  const { blocked: [block] } = await s.adminLists(), { blocked: [own] } = await s.lists()
  expect((await s.lists()).blocked).toHaveLength(1)
  expect(await s.act('show', '1', s.boss)).toMatchObject(no('blocked'))
  expect((await s.call('DELETE', `/me/networks/blocks/${block.id}`, s.ann)).status).toBe(404)
  expect((await s.call('DELETE', `/admin/networks/blocks/${own.id}`, s.boss)).status).toBe(404)
  expect(await s.call('DELETE', `/admin/networks/blocks/${block.id}`, s.boss)).toMatchObject(OK)
  expect(await s.act('show', '1')).toMatchObject(no('by-admin'))
  expect(await s.act('show', '1', s.boss)).toMatchObject(OK)
  expect(await s.act('show', '1')).toMatchObject(no('blocked'))
  s.save({ answers: [answer('1')] })
  expect([await s.texts(), await s.below(other.id)]).toEqual([[], null])
})

test('the admins see everything, 50 at a time, and nobody else does', async () => {
  const s = await withAnswers()
  s.save({ answers: Array.from({ length: 60 }, (_, i) => answer(`${i}`)) })
  await s.act('remove', '58')
  const first = await s.adminLists()
  expect([first.answers.length, first.answers[0].text, first.answers[1]]).toMatchObject([50, 'text 59', { state: 'removed', byAdmin: false, owner: (await s.me(s.ann.cookie)).user.handle, postText: 'Hello there', kind: 'answer' }])
  expect(Object.keys(first.answers[0])).not.toContain('content')
  const second = await s.adminLists(`?before=${first.nextCursor}`)
  expect([second.answers.map((a: { text: string }) => a.text), second.nextCursor]).toEqual([Array.from({ length: 10 }, (_, i) => `text ${9 - i}`), null])
  expect((await s.call('GET', '/admin/networks?before=x', s.boss)).status).toBe(400)
  for (const [method, path] of [['GET', '/admin/networks'], ['POST', '/admin/networks/answers/x'], ['DELETE', '/admin/networks/blocks/1']]) expect((await s.call(method, path, s.ann, method === 'GET' ? undefined : {})).status).toBe(403)
})

test('without its words a removed answer is in no list and cannot be shown', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1'), answer('2')] })
  await s.act('remove', '1'); await s.act('remove', '2', s.boss)
  s.save({ gone: ['1', '2'] })
  // A like that is taken back keeps an admin's decision too.
  s.save({ likes: { count: 1, people: [tom] } })
  await s.act('remove', tom.person, s.boss, 'like')
  s.save({ likes: { count: 0, people: [] } })
  expect(s.net.cameBack(s.id).items.map((a) => a.state)).toEqual(['removed', 'removed', 'removed'])
  s.repo.raw.prepare(`DELETE FROM network_answers WHERE kind = 'like'`).run()
  expect([(await s.lists()).removed, (await s.adminLists()).answers]).toEqual([[], []])
  expect(await s.act('show', '1')).toMatchObject(no('unknown answer', 404))
  expect(await s.act('show', '2', s.boss)).toMatchObject(no('unknown answer', 404))
  s.save({ answers: [answer('1'), answer('2')] }) // back again: still removed
  expect([(await s.lists()).removed.length, await s.texts()]).toEqual([2, []])
})

test('a reply to an answer from there says so, and its copy is a real reply to it', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1'), answer('2')] })
  await s.act('remove', '2')
  const { id: elsewhere } = await s.publish(undefined)
  const reply = async (answerThere: unknown, inReplyTo: string | undefined = s.id) => {
    const res = await s.call('POST', '/posts', s.ann, { content: 'yes', inReplyTo, answerThere, copies: { to: ['mastodon'], form: crypto.randomUUID(), member: s.ann.id } })
    await s.settled()
    expect(res.status).toBe(201)
    return [s.net.answersThere([res.body.post.id]).size, s.mastodon.send.mock.lastCall![1].replyTo, res.body.post.id]
  }
  const own = `${SERVER}/@ann/7`, there = { network: 'mastodon', name: 'Mia', url: 'https://fern.example/@Mia/1' }
  const [size, replyTo, id] = await reply(s.key('1'))
  expect([size, replyTo]).toEqual([1, there.url])
  // Unknown, not shown, of another post, no key at all.
  for (const key of ['x', s.key('2'), 5, null]) expect((await reply(key)).slice(0, 2)).toEqual([0, own])
  expect((await reply(s.key('1'), elsewhere))[0]).toBe(0)
  const asked = vi.spyOn(s.net, 'answersThere')
  const items = async () => Object.fromEntries((await s.thread()).nodes.map((n: { item: { id: string; answersThere: unknown } }) => [n.item.id, n.item.answersThere]))
  expect(await items()).toMatchObject({ [id as string]: there, [s.id]: null })
  expect(asked).toHaveBeenCalledTimes(1)
  await s.act('remove', '1')
  expect((await items())[id as string]).toBeNull()
})

test('a reply that waits for approval still knows whom it answers, if that is shown when it is approved', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1'), answer('2')] })
  const cy = await s.person('cy@x.test', false)
  for (const id of ['1', '2']) expect((await s.call('POST', '/posts', cy, { content: `to ${id}`, inReplyTo: s.id, answerThere: s.key(id) })).status).toBe(202)
  await s.act('remove', '2')
  const [{ id, handle, displayName, posts, profile }] = (await s.call('GET', '/admin/review', s.boss)).body.items
  expect(await s.call('POST', `/admin/review/${id}/approve`, s.boss, { handle, displayName, postIds: posts.map((p: { id: string }) => p.id), profileUpdatedAt: profile?.updatedAt ?? null })).toMatchObject({ status: 200, body: { published: 2 } })
  const items = (await s.thread()).nodes.map((n: { item: { contentMarkdown: string | null; content: string; answersThere: { url: string } | null } }) => n.item)
  const to = (text: string) => items.find((i: { content: string }) => i.content.includes(text))!.answersThere
  expect([to('to 1')?.url, to('to 2')]).toEqual(['https://fern.example/@Mia/1', null])
})

test('the post does not wait for its note, and says which ticked network is not connected any more', async () => {
  const s = await withAnswers()
  s.save({ answers: [answer('1')] })
  s.connect('bluesky')
  expect((await s.publish(['mastodon', 'bluesky'])).body.missed).toEqual([])
  s.net.drop(s.ann.id, 'mastodon')
  expect((await s.publish(['mastodon', 'bluesky'])).body.missed).toEqual(['mastodon'])
  expect((await s.publish(['bluesky'], { ...s.ann, unlock: '' })).body.missed).toEqual(['bluesky'])
  vi.spyOn(s.net, 'noteAnswer').mockImplementation(() => { throw new Error('SECRET') })
  const res = await s.call('POST', '/posts', s.ann, { content: 'x', inReplyTo: s.id, answerThere: s.key('1'), copies: { to: ['bluesky'], form: 'last', member: s.ann.id } })
  await s.settled()
  expect([res.status, res.body.missed, s.rows(res.body.post.id)]).toEqual([201, [], { bluesky: 'sent' }])
  expect(String(said)).not.toContain('SECRET')
})

// ---- the unlocking key ----------------------------------------------------------

test('the unlocking key and the opened keys are in no answer, no log and no row', async () => {
  const s = await setup()
  const back = await startMastodon(s), b = await startBluesky(s)
  const seen: string[] = []
  const call = async (method: string, path: string, body?: unknown) => { const r = await s.call(method, path, s.ann, body); seen.push(r.text); return r }
  await call('POST', '/me/networks/mastodon/finish', { ...back, returned: back.state, code: 'CODE' })
  await call('POST', '/me/networks/bluesky/finish', b)
  const copies = { to: ['mastodon', 'bluesky'], form: 'f', member: s.ann.id }
  const { id } = (await call('POST', '/posts', { content: 'one', copies })).body.post
  await s.settled()
  await call('PATCH', `/posts/${id}`, { content: 'two' })
  await s.settled()
  await call('GET', `/me/posts/${id}/copies`)
  await call('GET', '/me/networks')
  s.mastodon.remove.mockRejectedValue(new Error('TOKEN'))
  await call('DELETE', `/posts/${id}`)
  await call('POST', `/me/copies/${id}/mastodon`, { do: 'delete' })
  vi.spyOn(s.net, 'openOnes').mockImplementation(() => { throw new Error(`TOKEN ${s.ann.unlock}`) })
  expect((await call('GET', '/me/networks')).status).toBe(500)
  await call('DELETE', '/me/networks/bluesky')
  expect(said.length).toBeGreaterThan(0)
  const db = s.repo.raw.serialize()
  for (const secret of [s.ann.unlock, 'TOKEN', 'APP-SECRET', 'VERIFIER']) {
    expect(seen.join() + String(said)).not.toContain(secret)
    expect(db.includes(secret)).toBe(false)
  }
})
