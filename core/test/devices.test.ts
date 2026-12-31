// Devices that share a member's connections (plan 2026-12-31-own-site): connect once, add, remove.
import { randomBytes } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { createApp } from '../src/api/app.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { browserOf, open } from '../src/networks/keys.ts'
import { NetworkStore } from '../src/networks/store.ts'
import type { Network, Session } from '../src/networks/types.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { uniqueIp } from './auth-helper.ts'

const cookieOf = () => randomBytes(32).toString('base64url')

async function setup() {
  const t = await makeTestApp(), raw = t.repo.raw
  const net = new NetworkStore(raw)
  const signOut = vi.fn(async (_s: Session) => {}), disconnect = vi.fn(async (m: string, n: Network, _s: Session | null) => net.drop(m, n))
  const app = createApp({
    service: t.service, token: 'secret', auth: t.auth, users: t.repo, feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false },
    sources: { service: createSourceService(t.repo, PUB), repo: t.repo.sources }, logical: { store: t.store, acquisition: createAcquisition({ db: t.db }) },
    networks: { store: net, on: { publicUrl: PUB, mastodon: { signOut }, bluesky: { signOut, clientMetadata: () => ({}) }, worker: { disconnect, sendCopies: vi.fn() } } as never },
  })
  const member = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, new Date().toISOString())
    return { id: user.id, cookie, email: `${name}@x.test` }
  }
  const ann = await member('ann')
  // Another device of the same person: a login and a cookie of its own.
  const device = async (name: string, who = ann) => {
    const auth = raw.prepare('SELECT auth_user_id FROM users WHERE id = ?').pluck().get(who.id)
    const res = await t.app.request('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp() }, body: JSON.stringify({ email: who.email, password: 'password123' }) })
    if (!res.ok) throw new Error(`login: ${res.status}`)
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), session = raw.prepare('SELECT id FROM session WHERE userId = ? ORDER BY rowid DESC').pluck().get(auth) as string
    const unlock = cookieOf()
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, { method, headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), cookie, 'x-rsc-unlock': unlock, 'x-rsc-device': name }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      return { status: res.status, body: await res.json() as any }
    }
    const here = async () => (await call('GET', '/me/networks')).body.networks.filter((n: any) => n.here).map((n: any) => n.network)
    const key = () => net.devices.key(who.id, unlock, { name, session }, true)!
    const connect = (network: Network, token = `${name} ${network}`) => net.put(key(), link(network, who.id), { token })
    const join = (code: string) => call('POST', '/me/networks/devices', { code })
    const devices = async () => (await call('GET', '/me/networks')).body.devices as { id: string; name: string; here: boolean; together: boolean; connected: boolean }[]
    return { name, unlock, cookie, call, here, key, connect, join, devices, code: async () => (await call('POST', '/me/networks/devices/code')).body.code as string }
  }
  const link = (network: Network, memberId = ann.id) => ({ memberId, network, accountId: '1', address: 'ann@m.example', server: 'https://m.example', limit: 500 })
  const token = (d: { key(): string }, network: Network) => net.openSession(ann.id, network, d.key())?.keys.token
  return { ...t, raw, net, app, ann, member, device, link, token, signOut, disconnect }
}

test('connect once, show a code, and the other device has the same connections; what one connects later the other has too', async () => {
  const s = await setup()
  const pc = await s.device('Chrome on Windows'), phone = await s.device('Firefox on Android')
  pc.connect('mastodon')
  expect(await phone.here()).toEqual([])
  const code = await pc.code()
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/)
  expect(await phone.join(` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `)).toEqual({ status: 200, body: { ok: true } })
  expect(await phone.here()).toEqual(['mastodon'])
  phone.connect('bluesky')
  expect(await pc.here()).toEqual(['mastodon', 'bluesky'])
  expect([s.token(phone, 'mastodon'), s.token(pc, 'bluesky')]).toEqual(['Chrome on Windows mastodon', 'Firefox on Android bluesky'])
  // Keys that work once: what one device saves, the other reads.
  s.net.openSession(s.ann.id, 'bluesky', phone.key())!.save({ token: 'next' })
  expect(s.token(pc, 'bluesky')).toBe('next')
  expect(await phone.devices()).toMatchObject([{ name: 'Firefox on Android', here: true, together: true }, { name: 'Chrome on Windows', here: false, together: true }])
})

test('a code works once, for ten minutes, for five tries, for the same member only, and the newest only', async () => {
  const s = await setup()
  const pc = await s.device('A'), phone = await s.device('B'), bob = await s.device('C', await s.member('bob'))
  expect(await pc.call('POST', '/me/networks/devices/code')).toEqual({ status: 409, body: { error: 'not-connected' } })
  pc.connect('mastodon')
  const no = { status: 400, body: { error: 'code' } }
  const first = await pc.code(), code = await pc.code()
  expect(await phone.join(first)).toEqual(no)
  expect(await bob.join(code)).toEqual(no)
  for (const bad of ['', 'x'.repeat(41)]) expect(await phone.join(bad)).toEqual(no) // no code at all: no try
  for (let i = 0; i < 3; i++) expect(await phone.join('AAAAAAAA')).toEqual(no)
  expect((await phone.join(code)).status).toBe(200)
  expect(await (await s.device('D')).join(code)).toEqual(no)
  const again = await pc.code()
  for (let i = 0; i < 5; i++) await phone.join('AAAAAAAA')
  expect(await phone.join(again)).toEqual(no)
  const { code: late } = s.net.devices.code(s.ann.id, pc.key(), Date.now() - 10 * 60_000)
  expect(await phone.join(late)).toEqual(no)
})

test('a removed device opens nothing and is logged out; the others go on', async () => {
  const s = await setup()
  const pc = await s.device('PC'), phone = await s.device('Phone')
  pc.connect('mastodon')
  await phone.join(await pc.code())
  const waiting = await phone.code()
  const { id } = (await pc.devices()).find((d) => d.name === 'Phone')!
  expect((await phone.call('DELETE', `/me/networks/devices/${id}`)).status).toBe(404) // not itself
  const bob = await s.device('Bob', await s.member('bob'))
  expect((await bob.call('DELETE', `/me/networks/devices/${id}`)).status).toBe(404)
  expect((await pc.call('DELETE', `/me/networks/devices/${id}`)).status).toBe(200)
  expect((await phone.call('GET', '/me')).status).toBe(401)
  expect((await pc.call('GET', '/me')).status).toBe(200)
  expect(await pc.here()).toEqual(['mastodon'])
  expect(s.net.devices.key(s.ann.id, phone.unlock, { name: '', session: 'x' })).toBeNull()
  expect(await (await s.device('Third')).join(waiting)).toMatchObject({ status: 400 }) // a code it asked for
  expect(s.disconnect).not.toHaveBeenCalled()
})

test('removing a device that had its connections alone ends them', async () => {
  const s = await setup()
  const pc = await s.device('PC'), lost = await s.device('Lost')
  pc.connect('mastodon')
  lost.connect('mastodon')
  lost.connect('bluesky')
  expect(await pc.devices()).toMatchObject([{ here: true, together: true }, { name: 'Lost', together: false }])
  await pc.call('DELETE', `/me/networks/devices/${browserOf(lost.unlock, s.ann.id)}`)
  expect(s.disconnect.mock.calls.map(([, n]) => n)).toEqual(['bluesky'])
  expect(await pc.here()).toEqual(['mastodon'])
})

test('a device that joins brings what the others lack, and gives back what they have', async () => {
  const s = await setup()
  const pc = await s.device('PC'), phone = await s.device('Phone')
  pc.connect('mastodon')
  phone.connect('mastodon')
  phone.connect('bluesky')
  await phone.join(await pc.code())
  expect(s.signOut.mock.calls.map(([x]) => [x.link.network, x.keys.token])).toEqual([['mastodon', 'Phone mastodon']])
  expect(await pc.here()).toEqual(['mastodon', 'bluesky'])
  expect([s.token(phone, 'mastodon'), s.token(pc, 'bluesky')]).toEqual(['PC mastodon', 'Phone bluesky'])
  // Its own code changes nothing.
  await pc.join(await pc.code())
  expect(await pc.here()).toEqual(['mastodon', 'bluesky'])
  expect(s.signOut).toHaveBeenCalledTimes(1)
})

test('what was connected before there were devices goes on by itself, and the cookie alone opens it no more', async () => {
  const s = await setup()
  const pc = await s.device('PC')
  s.net.put(pc.unlock, s.link('mastodon'), { token: 'old' }) // sealed with the cookie itself
  expect(await pc.here()).toEqual(['mastodon'])
  expect(s.token(pc, 'mastodon')).toBe('old')
  expect(await pc.devices()).toMatchObject([{ name: 'PC', here: true }])
  const row = s.raw.prepare('SELECT sealed, browser FROM network_links').get() as { sealed: Buffer; browser: string }
  expect(row.browser).not.toBe(browserOf(pc.unlock, s.ann.id))
  expect(open(pc.unlock, { memberId: s.ann.id, network: 'mastodon' }, row.sealed)).toBeNull()
})

test('the database holds no key and no code in the open, and a disconnect forgets the devices', async () => {
  const s = await setup()
  const pc = await s.device('PC'), phone = await s.device('Phone')
  pc.connect('mastodon')
  const code = await pc.code()
  await phone.join(code)
  const all = JSON.stringify(s.raw.prepare('SELECT * FROM network_devices').all(), (_k, v) => (v?.type === 'Buffer' ? Buffer.from(v.data).toString('latin1') : v))
  for (const secret of [pc.unlock, phone.unlock, pc.key(), code]) expect(all).not.toContain(secret)
  expect((await pc.call('DELETE', '/me/networks/mastodon')).status).toBe(200)
  // They stay in the list, to be removed, but get nothing that is connected later.
  expect(await pc.devices()).toMatchObject([{ here: true, connected: false }, { name: 'Phone', connected: false, together: false }])
  pc.connect('bluesky')
  expect([await pc.here(), await phone.here()]).toEqual([['bluesky'], []])
  const { id } = (await pc.devices()).find((d) => d.name === 'Phone')!
  expect((await pc.call('DELETE', `/me/networks/devices/${id}`)).status).toBe(200)
  expect((await phone.call('GET', '/me')).status).toBe(401)
})

test('a session that is open while its device joins goes on: with its own keys if they moved, else with those of the others', async () => {
  const s = await setup()
  const pc = await s.device('PC'), phone = await s.device('Phone')
  pc.connect('mastodon')
  phone.connect('mastodon')
  phone.connect('bluesky')
  const [m, b] = (['mastodon', 'bluesky'] as const).map((n) => s.net.openSession(s.ann.id, n, phone.key())!)
  await phone.join(await pc.code())
  // Bluesky gave new keys to a request that was on its way: the group has them.
  b.save({ token: 'next' })
  expect([s.token(pc, 'bluesky'), b.keys.token]).toEqual(['next', 'next'])
  // Its own access to Mastodon is given back: nothing of it reaches the row of the others.
  m.save({ token: 'dead' })
  m.over()
  expect([s.token(pc, 'mastodon'), m.keys.token]).toEqual(['PC mastodon', 'PC mastodon'])
  // A copy that waits for its next try finds the connection.
  const post = s.store.createLocalPost({ author: { ...(await s.repo.getUser(s.ann.id))! }, content: 'hi', replyToId: null, now: new Date().toISOString(), publicUrl: PUB }).id
  s.net.begin({ postId: post, memberId: s.ann.id, browser: m.link.browser, form: 'f', networks: ['mastodon'], replyTo: null, answers: null })
  expect(s.net.claim(post, m.link)).toMatchObject({ state: 'sending' })
})

test('removing an old entry of this very login does not log it out, and a device removed while it connects gets nothing', async () => {
  const s = await setup()
  const pc = await s.device('PC')
  pc.connect('mastodon')
  await pc.here()
  const old = (await pc.devices())[0].id
  // The cookie was lost, the login not.
  const res = await s.app.request(`/me/networks/devices/${old}`, { method: 'DELETE', headers: { cookie: pc.cookie, origin: 'http://web.test', 'x-rsc-unlock': cookieOf() } })
  expect(res.status).toBe(200)
  expect((await pc.call('GET', '/me')).status).toBe(200)
  expect(s.net.devices.loggedIn('gone')).toBe(false)
})
