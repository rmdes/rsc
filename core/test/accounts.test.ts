import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'
import { cookieJar, uniqueIp } from './auth-helper.ts'

test('the accounts signed in on this browser, by name, with the one in use', async () => {
  const s = await makeTestApp()
  await s.repo.setSetting('approval', 'off')
  const jar = cookieJar()
  const signIn = async (path: string, body: object = {}) => {
    const res = await s.app.request(`/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://web.test', 'x-forwarded-for': uniqueIp(), cookie: jar.header() }, body: JSON.stringify(body) })
    expect(res.status).toBe(200)
    jar.absorb(res)
  }
  const accounts = async () => (await s.send('GET', '/me/accounts', jar.header())).json()
  for (const name of ['ann', 'bob']) {
    const cookie = await s.register(`${name}@x.test`)
    await s.send('PATCH', '/me', cookie, { handle: name, displayName: name.toUpperCase() })
  }
  await s.register('new@x.test') // has never opened a page: no name here yet
  for (const name of ['ann', 'new', 'bob']) await signIn('sign-in/email', { email: `${name}@x.test`, password: 'password123' })
  const { accounts: list } = await accounts()
  expect(list.map((a: { handle: string | null; displayName: string; active: boolean }) => [a.handle, a.displayName, a.active]).sort()).toEqual([
    [null, 'new@x.test', false], ['ann', 'ANN', false], ['bob', 'BOB', true],
  ])
  expect(JSON.stringify(list)).not.toContain('token')
  // One of them was deleted meanwhile.
  await s.service.deleteLocalAccount('ann')
  expect((await accounts()).accounts).toHaveLength(2)
  expect((await s.app.request('/me/accounts')).status).toBe(401)
})
