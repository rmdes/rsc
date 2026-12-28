import { test, expect } from 'vitest'
import { hasReservedWord } from '../src/domain/reserved-names.ts'
import { makeTestApp } from './approval-helper.ts'

test('reserved words count only as whole words', () => {
  for (const s of ['admin', 'Site Admin', 'rsc-support', 'ＡＤＭＩＮ', 'Official.News']) expect([s, hasReservedWord(s)]).toEqual([s, true])
  for (const s of ['administer', 'modern', 'helpful-hana', 'Rooty', 'paul']) expect([s, hasReservedWord(s)]).toEqual([s, false])
})

test('only an admin can take a reserved name; a holder can still change the other field', async () => {
  const t = await makeTestApp()
  const user = await t.register('u@x.test')
  expect((await t.send('PATCH', '/me', user, { handle: 'admin' })).status).toBe(400)
  expect((await t.send('PATCH', '/me', user, { displayName: 'Site Admin' })).status).toBe(400)
  const boss = await t.admin()
  expect((await t.send('PATCH', '/me', boss, { handle: 'admin', displayName: 'Admin' })).status).toBe(200)
  // someone who already holds one: the settings form always submits both fields
  const id = (await t.me(user)).user.id
  t.repo.raw.prepare(`UPDATE users SET handle = 'help-desk' WHERE id = ?`).run(id)
  expect((await t.send('PATCH', '/me', user, { handle: 'help-desk', displayName: 'Hana' })).status).toBe(200)
})

test('5 renames an hour per person; all guests share 60 follows', async () => {
  const t = await makeTestApp()
  const user = await t.register('u@x.test')
  const s: number[] = []
  for (let i = 0; i < 6; i++) s.push((await t.send('PATCH', '/me', user, { displayName: `n${i}` })).status)
  expect(s).toEqual([200, 200, 200, 200, 200, 429])
  const boss = await t.admin()
  await t.send('PATCH', '/me', boss, { handle: 'boss' })
  let ok = 0
  for (let g = 0; g < 4; g++) {
    const guest = await t.guest()
    for (let i = 0; i < 20; i++) if ((await t.send('POST', '/me/follows', guest, { handle: 'boss' })).status === 200) ok++
  }
  expect(ok).toBe(60)
  expect((await t.send('POST', '/me/follows', user, { handle: 'boss' })).status).toBe(200)
})
