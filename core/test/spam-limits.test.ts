import { test, expect, vi, afterEach } from 'vitest'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createEventBus } from '../src/domain/bus.ts'
import { createService } from '../src/domain/service.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { createApp } from '../src/api/app.ts'
import { makeAuth, anonSession, registeredSession, fakeMailer, uniqueIp } from './auth-helper.ts'

// Spec 2026-12-28-spam-limits.
async function makeApp() {
  const repo = await createSqliteRepository(':memory:')
  await repo.setSetting('approval', 'off') // approval has its own tests (approval.test.ts)
  const bus = createEventBus()
  const db = createDatabaseContext(repo.raw)
  const store = createLogicalStore(db)
  const service = createService(repo, bus, null, store)
  const { sent, mailer } = fakeMailer()
  const auth = makeAuth(repo, mailer)
  const app = createApp({
    service, bus, token: 'secret', auth, users: repo, adminEmails: new Set(['boss@x.test']),
    sources: { service: createSourceService(repo, null), repo: repo.sources },
    logical: { store, acquisition: createAcquisition({ db }) },
  })
  const json = (path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
    app.request(path, { method, headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), ...headers }, body: JSON.stringify(body) })
  const post = async (cookie: string, content = 'hi') => (await json('/posts', { content }, { cookie })).status
  return { app, repo, service, sent, auth, json, post }
}
const many = async (n: number, f: (i: number) => Promise<number>) => {
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push(await f(i))
  return out
}
const count = (xs: number[], x: number) => xs.filter((v) => v === x).length
afterEach(() => { vi.useRealTimers() })

test('a guest gets 5 posts per 10 minutes, then 429, then a fresh allowance', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { app, post } = await makeApp()
  const guest = await anonSession(app)
  expect(await many(7, () => post(guest))).toEqual([201, 201, 201, 201, 201, 429, 429])
  vi.setSystemTime(Date.now() + 10 * 60_000)
  expect(await post(guest)).toBe(201)
})

test('concurrent posts cannot slip past the limit', async () => {
  const { app, post } = await makeApp()
  const guest = await anonSession(app)
  expect(count(await Promise.all(Array.from({ length: 20 }, () => post(guest))), 201)).toBe(5)
})

test('fresh guests share one site-wide allowance; registered accounts are not affected by it', async () => {
  const { app, repo, post } = await makeApp()
  const statuses: number[] = []
  for (let g = 0; g < 8; g++) {
    const guest = await anonSession(app)
    statuses.push(...await many(5, () => post(guest)))
  }
  expect(count(statuses, 201)).toBe(30)
  expect(await post(await registeredSession(app, 'a@x.test', repo))).toBe(201)
})

test('a registered account gets 30 per 10 minutes, shared by posts, edits, cookie and API key', async () => {
  const { app, repo, auth, json, post } = await makeApp()
  const cookie = await registeredSession(app, 'a@x.test', repo)
  const session = await auth.api.getSession({ headers: new Headers({ cookie }) })
  const { key } = await (auth.api as unknown as { createApiKey(i: unknown): Promise<{ key: string }> })
    .createApiKey({ body: { configId: 'user', userId: session!.user.id, permissions: { posts: ['write'] } } })
  const first = await json('/posts', { content: 'one' }, { cookie })
  const id = ((await first.json()) as { post: { id: string } }).post.id
  expect((await json(`/posts/${id}`, { content: 'two' }, { cookie }, 'PATCH')).status).toBe(200)
  expect(count(await many(20, () => post(cookie)), 201)).toBe(20)
  expect(count(await many(10, async () => (await json('/me/posts', { content: 'k' }, { 'x-api-key': key })).status), 201)).toBe(8)
  expect(await post(cookie)).toBe(429)
  expect((await json(`/me/posts/${id}`, { content: 'three' }, { 'x-api-key': key }, 'PATCH')).status).toBe(429)
})

test('a rejected post does not use up the allowance', async () => {
  const { app, post } = await makeApp()
  const guest = await anonSession(app)
  expect(await many(6, () => post(guest, ''))).toEqual([400, 400, 400, 400, 400, 400])
  expect(await post(guest)).toBe(201)
})

// --- mail --------------------------------------------------------------------

test('sign-ups from many addresses send at most 20 mails an hour, and create no account past that', async () => {
  const { repo, sent, json } = await makeApp()
  const s = await many(30, async (i) => (await json('/api/auth/sign-up/email', { email: `v${i}@x.test`, password: 'password123', name: 'v' })).status)
  expect(count(s, 200)).toBe(20)
  expect(s.at(-1)).toBe(429)
  expect(sent).toHaveLength(20)
  expect(repo.raw.prepare('SELECT count(*) FROM user').pluck().get()).toBe(20)
})

test('one address receives at most 3 verification resends and 3 resets an hour, whatever its spelling', async () => {
  const { app, repo, sent, json } = await makeApp()
  await json('/api/auth/sign-up/email', { email: 'victim@x.test', password: 'password123', name: 'v' })
  sent.length = 0
  await many(10, async (i) => (await json('/api/auth/send-verification-email', { email: i % 2 ? 'VICTIM@x.test' : 'victim@x.test' })).status)
  expect(sent).toHaveLength(3)
  await registeredSession(app, 'reg@x.test', repo)
  sent.length = 0
  await many(10, async () => (await json('/api/auth/request-password-reset', { email: 'reg@x.test' })).status)
  expect(sent).toHaveLength(3)
}, 20_000) // better-auth pads reset responses

test('each kind of mail has its own allowance, and one IP cannot drain any of them', async () => {
  const { json } = await makeApp()
  const magic = async (email: string, ip = uniqueIp()) => (await json('/api/auth/sign-in/magic-link', { email }, { 'x-forwarded-for': ip })).status
  const ip = uniqueIp()
  expect(count(await many(12, (i) => magic(`m${i}@x.test`, ip)), 200)).toBe(5)
  expect(await magic('someone@x.test')).toBe(200)
  await many(20, (i) => magic(`n${i}@x.test`)) // drain it from many IPs
  expect(await magic('late@x.test')).toBe(429)
  expect((await json('/api/auth/sign-up/email', { email: 'new@x.test', password: 'password123', name: 'n' })).status).toBe(200)
})

// --- switches ----------------------------------------------------------------

test('guest posting off: guests cannot post or edit, registered accounts can', async () => {
  const { app, repo, service, json, post } = await makeApp()
  const guest = await anonSession(app)
  const res = await json('/posts', { content: 'before' }, { cookie: guest })
  const id = ((await res.json()) as { post: { id: string } }).post.id
  await service.setSetting('guest_posting', 'off')
  expect(await post(guest)).toBe(403)
  expect((await json(`/posts/${id}`, { content: 'spam' }, { cookie: guest }, 'PATCH')).status).toBe(403)
  expect(await post(await registeredSession(app, 'a@x.test', repo))).toBe(201)
})

test('registration closed: no new account by any route, existing accounts still get in, guests still work', async () => {
  const { app, repo, service, sent, json, post } = await makeApp()
  await registeredSession(app, 'old@x.test', repo)
  // a link sent BEFORE closing must not create an account after it
  await json('/api/auth/sign-in/magic-link', { email: 'early@x.test' })
  const early = new URL(/https?:\/\/\S+/.exec(sent.at(-1)!.text)![0])
  await service.setSetting('registration', 'closed')
  sent.length = 0

  expect((await json('/api/auth/sign-up/email', { email: 'new@x.test', password: 'password123', name: 'n' })).status).toBe(403)
  // same answer known or not (no address probing), but only the known one is mailed
  expect((await json('/api/auth/sign-in/magic-link', { email: 'new@x.test' })).status).toBe(200)
  expect((await json('/api/auth/sign-in/magic-link', { email: 'OLD@x.test' })).status).toBe(200)
  expect(sent.map((m) => m.to.toLowerCase())).toEqual(['old@x.test'])
  await app.request(early.pathname + early.search, { headers: { 'x-forwarded-for': uniqueIp() } })
  expect(repo.raw.prepare(`SELECT email FROM user WHERE isAnonymous IS NOT 1`).pluck().all()).toEqual(['old@x.test'])

  const link = new URL(/https?:\/\/\S+/.exec(sent[0].text)![0])
  const login = await app.request(link.pathname + link.search, { headers: { 'x-forwarded-for': uniqueIp() } })
  expect(login.headers.get('set-cookie')).toContain('session_token')
  expect(await post(await anonSession(app))).toBe(201)
})

test('the switches default to open, are set by an admin, and are published to web', async () => {
  const { app, repo, json } = await makeApp()
  const cookie = await registeredSession(app, 'boss@x.test', repo)
  const NUM = { maxSubsPerUser: 500, maxRemoteItemsPerSource: 0, maxRemoteItemAgeDays: 0, feedItemLimit: 50 }
  const config = async () => { const { guestPosting, registrationOpen } = await (await app.request('/instance/config')).json() as Record<string, unknown>; return { guestPosting, registrationOpen } }
  expect(await config()).toEqual({ guestPosting: true, registrationOpen: true })
  expect((await json('/admin/settings', { ...NUM, guestPosting: 'no' }, { cookie }, 'PATCH')).status).toBe(400)
  expect((await json('/admin/settings', { ...NUM, guestPosting: false, registrationOpen: false }, { cookie }, 'PATCH')).status).toBe(200)
  expect(await config()).toEqual({ guestPosting: false, registrationOpen: false })
  // a caller that does not send them leaves them alone
  expect((await json('/admin/settings', NUM, { cookie }, 'PATCH')).status).toBe(200)
  expect(await (await app.request('/admin/settings', { headers: { cookie } })).json()).toMatchObject({ guestPosting: false, registrationOpen: false })
})
