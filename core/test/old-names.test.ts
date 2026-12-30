import { test, expect } from 'vitest'
import { mountLogicalHandleRoute } from '../src/api/logical-routes.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

// A name somebody gave up stays theirs, and its addresses lead to the new one.
async function setup() {
  const a = await makeTestApp()
  await a.repo.setSetting('approval', 'off')
  mountLogicalHandleRoute(a.app, { raw: a.repo.raw, movedTo: (h) => a.repo.people.movedTo(h) })
  const member = async (name: string) => {
    const cookie = await a.register(`${name}@x.test`)
    await a.me(cookie)
    const rename = async (handle: string) => (await a.send('PATCH', '/me', cookie, { handle })).status
    expect(await rename(name)).toBe(200)
    // Names given up while signing up are not what these tests are about.
    a.repo.raw.exec('DELETE FROM retired_handles')
    return { cookie, rename, id: (await a.me(cookie)).user.id }
  }
  const at = async (path: string) => {
    const res = await a.app.request(path)
    return [res.status, res.headers.get('location')]
  }
  return { ...a, member, at }
}

test('every address of an old name forwards to the new one, over several renames', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  await ann.rename('anna'); await ann.rename('annie')
  for (const old of ['ann', 'anna', 'ANN']) {
    for (const rest of ['feed.xml', 'feed.json', 'following.opml', 'profile', 'stats?x=1']) expect(await s.at(`/users/${old}/${rest}`)).toEqual([301, `/users/annie/${rest}`])
  }
  expect((await s.at('/users/annie/feed.xml'))[0]).toBe(200)
  expect(await (await s.app.request('/handles/ann')).json()).toEqual({ movedTo: 'annie' })
  expect((await s.app.request('/handles/annie')).status).toBe(404)
  expect((await s.at('/users/rss.xml'))[0]).toBe(200)
})

test('an old name is only for its account, which may take it back', async () => {
  const s = await setup()
  const ann = await s.member('ann'), bob = await s.member('bob')
  await ann.rename('anna')
  expect(await bob.rename('ann')).toBe(409)
  expect(await ann.rename('ann')).toBe(200)
  expect((await s.at('/users/ann/feed.xml'))[0]).toBe(200)
  expect(await s.at('/users/anna/feed.xml')).toEqual([301, '/users/ann/feed.xml'])
})

test('10 old names are kept for one account; later ones are free as before', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  for (let i = 0; i < 12; i++) await s.service.updateUserProfile(ann.id, { handle: `n${i}` })
  expect(s.repo.raw.prepare('SELECT count(*) FROM retired_handles').pluck().get()).toBe(10)
  expect(s.repo.people.movedTo('ann')).toBe('n11')
  expect(s.repo.people.movedTo('n10')).toBeNull()
})

test('a guest, and somebody waiting for approval, keep no old names', async () => {
  const s = await setup()
  const guest = await s.guest()
  await s.send('PATCH', '/me', guest, { handle: 'ghost' }); await s.send('PATCH', '/me', guest, { handle: 'ghost2' })
  await s.repo.setSetting('approval', 'on')
  const eve = await s.register('eve@x.test')
  await s.me(eve)
  await s.send('PATCH', '/me', eve, { handle: 'eve' }); await s.send('PATCH', '/me', eve, { handle: 'eve2' })
  expect((await s.me(eve)).user.handle).toBe('eve2')
  expect(s.repo.raw.prepare('SELECT handle FROM retired_handles').all()).toEqual([])
})

test('nothing forwards to somebody who may not be shown, or is gone', async () => {
  const s = await setup()
  const ann = await s.member('ann')
  await ann.rename('anna')
  await s.repo.setSetting('approval', 'on')
  s.repo.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(ann.id)
  expect(await s.at('/users/ann/feed.xml')).toEqual([404, null])
  await s.service.deleteLocalAccount(ann.id)
  expect(await s.at('/users/ann/feed.xml')).toEqual([404, null])
})

test('following or importing an old address follows the person here', async () => {
  const s = await setup()
  const ann = await s.member('ann'), bob = await s.member('bob'), cat = await s.member('cat')
  await ann.rename('anna')
  const url = `${PUB}/users/ann/feed.xml`
  const res = await s.send('POST', '/me/subscriptions', bob.cookie, { url, commandId: 'c' })
  expect(await res.json()).toMatchObject({ follow: { handle: 'anna' } })
  const opml = `<opml version="2.0"><body><outline type="rss" text="a" xmlUrl="${url}"/></body></opml>`
  const imported = await s.app.request('/me/follows/opml', { method: 'POST', headers: { cookie: cat.cookie, 'x-rsc-command-id': 'o' }, body: opml })
  expect(await imported.json()).toMatchObject({ localFollowed: 1, active: 0 })
})

test('a link to an old profile address still mentions the person, once', async () => {
  const s = await setup()
  const ann = await s.member('ann'), bob = await s.member('bob')
  await ann.rename('anna')
  await s.send('POST', '/posts', bob.cookie, { content: `[@ann](${PUB}/u/ann) and [@anna](${PUB}/u/anna)` })
  expect(s.repo.raw.prepare('SELECT user_id FROM mentions').pluck().all()).toEqual([ann.id])
})
