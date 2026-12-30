import { test, expect } from 'vitest'
import { banMatches, bannableDomain, normalizeEmail } from '../src/domain/bans.ts'
import { makeTestApp } from './approval-helper.ts'

type T = Awaited<ReturnType<typeof makeTestApp>>
const signUp = (t: T, email: string) => t.send('POST', '/api/auth/sign-up/email', '', { email, password: 'password123', name: 'n' })
const verify = (t: T, email: string) => t.repo.raw.prepare('UPDATE user SET emailVerified = 1 WHERE email = ?').run(email)

test('variants of one address match; other people do not', () => {
  expect(normalizeEmail('A.B+spam@GoogleMail.com')).toBe('ab@gmail.com')
  expect(normalizeEmail('A.B+spam@Corp.test')).toBe('a.b@corp.test')
  expect(banMatches('email', 'ab@gmail.com', 'a.b+9@gmail.com')).toBe(true)
  expect(banMatches('email', 'a@x.test', 'ab@x.test')).toBe(false)
  expect(banMatches('domain', 'x.test', 'a@mail.x.test')).toBe(true)
  expect(banMatches('domain', 'x.test', 'a@notx.test')).toBe(false)
  expect(bannableDomain('a@spam.test')).toBe('spam.test')
  for (const d of ['gmail.com', 'hotmail.fr', 'yahoo.co.uk', 'pm.me']) expect([d, bannableDomain(`a@${d}`)]).toEqual([d, null])
})

test('a local part that is all +tag stays itself, and its ban can be lifted', async () => {
  expect(normalizeEmail('+a@x.test')).toBe('+a@x.test')
  expect(banMatches('email', normalizeEmail('+a@x.test'), '+b@x.test')).toBe(false)
  const t = await makeTestApp()
  const admin = await t.admin()
  await t.send('POST', '/admin/bans', admin, { kind: 'email', value: '+a@x.test' })
  const { bans: [ban] } = (await (await t.send('GET', '/admin/bans', admin)).json()) as { bans: { kind: string; value: string }[] }
  expect((await t.send('DELETE', '/admin/bans', admin, { kind: ban.kind, value: ban.value })).status).toBe(200)
  expect(await (await t.send('GET', '/admin/bans', admin)).json()).toEqual({ bans: [] })
})

test('a domain ban on either Gmail domain covers both', () => {
  for (const [value, email] of [['gmail.com', 'a@googlemail.com'], ['googlemail.com', 'a@gmail.com']]) {
    expect([value, banMatches('domain', value, email)]).toEqual([value, true])
  }
  expect(banMatches('domain', 'gmail.com', 'a@notgooglemail.com')).toBe(false)
})

test('delete and ban: account and login go, the address and its variants cannot return by any route', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const cookie = await t.register('spam@x.test')
  const id = (await t.me(cookie)).user.id
  await signUp(t, 'spam+2@x.test') // never verified: goes with the ban
  await signUp(t, 'spam+3@x.test'); verify(t, 'spam+3@x.test')
  await t.me(await t.register('innocent@x.test'))
  // a login link mailed before the ban
  await t.send('POST', '/api/auth/sign-in/magic-link', '', { email: 'spam+4@x.test' })
  const early = new URL(/https?:\/\/\S+/.exec(t.sent.at(-1)!.text)![0])

  const res = await t.send('POST', `/admin/people/${id}/ban`, admin, {})
  expect(await res.json()).toEqual({ removedSignUps: 1, stillActive: ['spam+3@x.test'] })
  expect((await t.send('GET', '/me', cookie)).status).toBe(401)

  const again = await signUp(t, 'SPAM+5@x.test')
  expect(again.status).toBe(403)
  expect(((await again.json()) as { message: string }).message).toBe("Registration isn't available for this address.")
  t.sent.length = 0
  expect((await t.send('POST', '/api/auth/sign-in/magic-link', '', { email: 'spam+6@x.test' })).status).toBe(200)
  expect(t.sent).toEqual([])
  await t.app.request(early.pathname + early.search, { headers: { 'x-forwarded-for': '10.9.9.9' } })
  expect(t.repo.raw.prepare(`SELECT email FROM user WHERE email LIKE 'spam%'`).pluck().all()).toEqual(['spam+3@x.test'])
  expect((await signUp(t, 'fine@x.test')).status).toBe(200)

  expect((await t.send('DELETE', '/admin/bans', admin, { kind: 'email', value: 'spam@x.test' })).status).toBe(200)
  expect((await signUp(t, 'spam@x.test')).status).toBe(200)
})

test('a domain ban covers subdomains, spares verified accounts, and never touches guests', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const keep = await t.register('keep@bad.test'); await t.me(keep)
  const g = await t.guest(); await t.me(g)
  expect((await t.send('POST', '/admin/bans', admin, { kind: 'domain', value: 'Bad.test' })).status).toBe(200)
  expect((await signUp(t, 'a@mail.bad.test')).status).toBe(403)
  expect((await t.send('GET', '/me', keep)).status).toBe(200)
  expect((await t.send('GET', '/me', g)).status).toBe(200)
  expect(await (await t.send('GET', '/admin/bans', admin)).json()).toMatchObject({ bans: [{ kind: 'domain', value: 'bad.test' }] })
  for (const value of ['', 'no spaces.test', 'localhost']) expect((await t.send('POST', '/admin/bans', admin, { kind: 'domain', value })).status).toBe(400)
})

test('an admin cannot be banned; a guest is only deleted', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const me = (await t.me(admin)).user.id
  expect((await t.send('POST', `/admin/people/${me}/ban`, admin, {})).status).toBe(409)
  expect((await t.send('POST', '/admin/bans', admin, { kind: 'email', value: 'boss+x@x.test' })).status).toBe(409)
  const g = await t.guest(); const gid = (await t.me(g)).user.id
  expect((await t.send('POST', `/admin/people/${gid}/ban`, admin, { domain: true })).status).toBe(200)
  expect((await t.send('GET', '/me', g)).status).toBe(401)
  expect(await (await t.send('GET', '/admin/bans', admin)).json()).toEqual({ bans: [] })
})

test('the users list shows guests, who is waiting, and which domain could be banned', async () => {
  const t = await makeTestApp()
  const admin = await t.admin(); await t.me(admin)
  await t.me(await t.register('u@spam.test')); await t.me(await t.guest())
  const { items } = (await (await t.send('GET', '/admin/people', admin)).json()) as { items: { isGuest: boolean; isWaiting: boolean; banDomain: string | null }[] }
  expect(items.map((u) => [u.isGuest, u.isWaiting, u.banDomain])).toEqual([[true, true, null], [false, true, 'spam.test'], [false, false, 'x.test']])
})

test('a domain ban never keeps a configured admin from registering', async () => {
  const t = await makeTestApp()
  t.repo.people.addBan('domain', 'x.test', new Date().toISOString())
  expect((await signUp(t, 'peon@x.test')).status).toBe(403)
  expect((await signUp(t, 'boss@x.test')).status).toBe(200)
})

test('a ban and its deletion are one transaction', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const cookie = await t.register('u@spam.test')
  const id = (await t.me(cookie)).user.id
  t.repo.raw.exec(`CREATE TEMP TRIGGER boom BEFORE INSERT ON bans WHEN NEW.kind = 'domain' BEGIN SELECT RAISE(ABORT, 'boom'); END`)
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  expect((await t.send('POST', `/admin/people/${id}/ban`, admin, { domain: true })).status).toBe(500)
  expect((await t.send('GET', '/me', cookie)).status).toBe(200)
  expect(await (await t.send('GET', '/admin/bans', admin)).json()).toEqual({ bans: [] })
  expect(pings).toBe(0)
})
