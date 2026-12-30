import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'

test('the about page: anybody reads it, only an admin writes it, and empty means RSC\'s own text', async () => {
  const s = await makeTestApp()
  const read = async () => (await s.app.request('/instance/about')).json()
  const write = async (cookie: string, text: unknown) => (await s.send('PUT', '/admin/about', cookie, { text })).status
  expect(await read()).toEqual({ text: null })
  const boss = await s.admin()
  expect(await write(boss, '  ## For beekeepers\n\nHoney.  ')).toBe(200)
  expect(await read()).toEqual({ text: '## For beekeepers\n\nHoney.' })
  expect(await write(await s.register('ann@x.test'), 'mine')).toBe(403)
  expect(await write('', 'mine')).toBe(401)
  for (const bad of [undefined, 5, 'x'.repeat(20_001)]) expect(await write(boss, bad)).toBe(400)
  expect(await read()).toEqual({ text: '## For beekeepers\n\nHoney.' })
  expect(await write(boss, ' ')).toBe(200)
  expect(await read()).toEqual({ text: null })
})
