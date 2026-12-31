import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'

const NUM = { maxSubsPerUser: 500, maxRemoteItemsPerSource: 0, maxRemoteItemAgeDays: 0, feedItemLimit: 50 }

test('site settings: unset by default, saved, cleared with an empty string', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const config = async () => ((await (await t.send('GET', '/instance/config')).json()) as { site: unknown }).site
  expect(await config()).toEqual({ name: null, description: null, imageUrl: null, icon: null })
  const site = { siteName: ' Paul’s river ', siteDescription: 'Feeds, slowly.', siteImageUrl: 'https://img.test/card.png' }
  expect((await t.send('PATCH', '/admin/settings', admin, { ...NUM, ...site })).status).toBe(200)
  expect(await config()).toEqual({ name: 'Paul’s river', description: 'Feeds, slowly.', imageUrl: 'https://img.test/card.png', icon: null })
  expect(((await (await t.send('GET', '/admin/settings', admin)).json()) as { site: { name: string } }).site.name).toBe('Paul’s river')
  await t.send('PATCH', '/admin/settings', admin, { ...NUM, siteName: '' })
  expect(await config()).toEqual({ name: null, description: 'Feeds, slowly.', imageUrl: 'https://img.test/card.png', icon: null })
})

test.each([
  ['siteName', 'x'.repeat(41)], ['siteName', 'a\nb'], ['siteName', 5],
  // invisible, and direction-changing
  ['siteName', '\u200B\u200B'], ['siteName', 'a\u202Eb'], ['siteName', 'a\u061Cb'], ['siteDescription', 'a\u202Eb'],
  ['siteDescription', 'x'.repeat(201)],
  ['siteImageUrl', 'http://img.test/a.png'], ['siteImageUrl', 'javascript:alert(1)'], ['siteImageUrl', 'https://' + 'a'.repeat(2048)],
  ['siteImageUrl', 'https://u:p@img.test/a.png'], ['siteImageUrl', 'https://u@img.test/a.png'],
  // fits as typed, too long once encoded
  ['siteImageUrl', 'https://img.test/' + ' a'.repeat(700)],
])('site settings: %s refuses a bad value', async (field, value) => {
  const t = await makeTestApp()
  const res = await t.send('PATCH', '/admin/settings', await t.admin(), { ...NUM, [field]: value })
  expect(res.status).toBe(400)
  expect(((await res.json()) as { error: string }).error).toContain(field)
})

test.each([
  ['https://img.test/a b.png', 'https://img.test/a%20b.png'],
  ['HTTPS://IMG.test/a.png', 'https://img.test/a.png'],
])('site settings: the image address %s is stored as %s', async (sent, stored) => {
  const t = await makeTestApp()
  expect((await t.send('PATCH', '/admin/settings', await t.admin(), { ...NUM, siteImageUrl: sent })).status).toBe(200)
  expect(((await (await t.send('GET', '/instance/config')).json()) as { site: { imageUrl: string } }).site.imageUrl).toBe(stored)
})

test.each([
  ['a joined emoji', 'Farm \u{1F469}\u200D\u{1F33E}'],
  ['a Persian word', '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'],
])('site settings: %s is allowed in the name', async (_what, siteName) => {
  const t = await makeTestApp()
  expect((await t.send('PATCH', '/admin/settings', await t.admin(), { ...NUM, siteName })).status).toBe(200)
  expect(((await (await t.send('GET', '/instance/config')).json()) as { site: { name: string } }).site.name).toBe(siteName)
})

test('site settings: the default colours; unset by default, cleared with an empty string, only known ones', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const palette = async (path: string) => ((await (await t.send('GET', path, admin)).json()) as { palette: unknown }).palette
  const save = async (value: unknown) => t.send('PATCH', '/admin/settings', admin, { ...NUM, palette: value })
  expect(await palette('/instance/config')).toBeNull()
  for (const known of ['rsc', 'solarized', 'nord', 'gruvbox', 'catppuccin']) {
    expect((await save(known)).status).toBe(200)
    expect([await palette('/instance/config'), await palette('/admin/settings')]).toEqual([known, known])
  }
  for (const bad of ['pink', 'Nord', 5, null, {}]) {
    const res = await save(bad)
    expect([res.status, await res.json()]).toEqual([400, { error: 'palette invalid' }])
  }
  await t.send('PATCH', '/admin/settings', admin, NUM)
  expect(await palette('/instance/config')).toBe('catppuccin')
  await save('')
  expect(await palette('/instance/config')).toBeNull()
})
