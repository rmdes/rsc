import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../src/api/app.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { BlueskyLoginError, blueskyClientKey, createBluesky } from '../src/networks/bluesky.ts'
import { browserOf } from '../src/networks/keys.ts'
import { MastodonLoginError, type MastodonPending } from '../src/networks/mastodon.ts'
import { createOut } from '../src/networks/out.ts'
import { NetworkStore } from '../src/networks/store.ts'
import type { Network, Outcome, Outgoing, Sealed, Sent, Session } from '../src/networks/types.ts'
import { createAnswers } from '../src/networks/answers.ts'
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
      return { url: `${server}/oauth/authorize?state=${state}`, state, server, redirectUri, clientId: 'c', clientSecret: 'APP-SECRET', verifier: 'VERIFIER', limit: 500, repeats: true }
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
    networks: { store: net, on: on ? { publicUrl: PUB, mastodon, bluesky, worker } : null },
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
  const connect = (network: Network, who: Who = ann, over = {}) =>
    net.put(who.unlock, { memberId: who.id, network, accountId: network === 'bluesky' ? DID : '1', address: network === 'bluesky' ? 'ann.example' : 'ann@m.example', server: network === 'bluesky' ? 'https://pds.example' : SERVER, limit: 500, ...over }, { token: 'TOKEN' })
  const settled = () => new Promise((r) => setTimeout(r, 30))
  let form = 0
  const publish = async (to: Network[] | undefined, who: Who = ann, over = {}) => {
    const res = await call('POST', '/posts', who, { content: 'Hello *there*', ...(to ? { copies: { to, form: `form-${++form}`, member: who.id, ...over } } : {}) })
    await settled()
    return { ...res, id: res.body.post?.id as string }
  }
  const rows = (id: string) => Object.fromEntries(net.copiesOf(id).map((c) => [c.network, c.state]))
  return { ...t, app, net, mastodon, bluesky, worker, call, person, ann, connect, settled, publish, rows }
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
  const none = { network: 'bluesky', here: null, elsewhere: null }
  expect((await s.call('GET', '/me/networks', s.ann)).body).toEqual({ available: true, networks: [{ network: 'mastodon', here: { address: 'ann@m.example', ticked: false }, elsewhere: null }, none], open: [] })
  for (const unlock of [undefined, 'short', newKey()]) {
    expect((await s.call('GET', '/me/networks', { ...s.ann, unlock })).body.networks).toEqual([{ network: 'mastodon', here: null, elsewhere: 'ann@m.example' }, none])
  }
  // Used once.
  expect(await s.call('POST', '/me/networks/mastodon/finish', s.ann, finish)).toMatchObject({ status: 400, body: { error: 'expired' } })
})

test('connect Bluesky: there and back', async () => {
  const s = await setup()
  const back = await startBluesky(s)
  expect(back.state).toMatch(/^[\w-]{32}$/)
  expect(await s.call('POST', '/me/networks/bluesky/finish', s.ann, back)).toMatchObject({ status: 200, body: { address: 'ann.example' } })
  expect(s.net.mine(s.ann.id, browserOf(s.ann.unlock, s.ann.id))).toMatchObject([{ network: 'bluesky', accountId: DID }])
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
  const all = [...connecting, ['GET', '/me/networks'], ['DELETE', '/me/networks/mastodon'], ['POST', '/me/copies/x/mastodon'], ['GET', '/me/posts/x/copies']]
  for (const [method, path] of all) {
    const body = method === 'POST' ? { do: 'again', server: 'm.example', handle: 'ann.example' } : undefined
    expect((await s.call(method, path, {}, body)).status, path).toBe(401)
    expect((await s.call(method, path, guest, body)).status, path).toBe(403)
  }
  for (const [method, path] of connecting) expect(await s.call(method, path, waits, { server: 'm.example', handle: 'ann.example' })).toMatchObject({ status: 403, body: { error: 'available once your account is approved' } })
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
  const ticks = async () => (await s.call('GET', '/me/networks', s.ann)).body.networks.map((n: { here: { ticked: boolean } }) => n.here.ticked)
  const open = vi.spyOn(s.net, 'openSession')
  const post = await s.publish(['mastodon'])
  expect(post.status).toBe(201)
  expect(Object.keys(post.body)).toEqual(['post'])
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
  expect((await s.call('GET', '/me/networks', s.ann)).body.networks[0].here.ticked).toBe(false)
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
