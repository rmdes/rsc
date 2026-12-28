import { test, expect } from 'vitest'
import { makeTestApp, PUB } from './approval-helper.ts'
import { resolveLocalTopic } from '../src/domain/push.ts'

async function world() {
  const t = await makeTestApp()
  const spammer = await t.register('new@x.test')
  expect((await t.send('PATCH', '/me', spammer, { handle: 'cheap-pills', displayName: 'CHEAP PILLS' })).status).toBe(200)
  return { t, spammer }
}

test('a waiting person exists on no public surface', async () => {
  const { t, spammer } = await world()
  const reader = await t.admin()
  for (const path of ['/users/cheap-pills/stats', '/users/cheap-pills/follows', '/users/cheap-pills/following.opml',
    '/users/cheap-pills/feed.xml', '/users/cheap-pills/feed.json', '/timeline?author=cheap-pills', '/timeline?followed_by=cheap-pills', '/handles/cheap-pills']) {
    const res = await t.app.request(path)
    expect([path, res.status]).toEqual([path, 404])
    expect(await res.text()).not.toMatch(/pills/i)
  }
  // what they wrote: a post and a reply, nowhere, and nothing for the live streams to send
  const root = ((await (await t.send('POST', '/posts', reader, { content: 'root' })).json()) as { post: { id: string } }).post.id
  const seq = () => t.repo.raw.prepare('SELECT max(sequence) FROM logical_journal_v2').pluck().get()
  const before = seq()
  await t.send('POST', '/posts', spammer, { content: 'BUY PILLS' })
  await t.send('POST', '/posts', spammer, { content: 'BUY PILLS', inReplyTo: root })
  expect(seq()).toBe(before)
  for (const path of ['/timeline', `/post/${root}/thread`, `/post/${root}/comments.xml`, '/users/rss.xml']) {
    const res = await t.app.request(path)
    expect([path, res.status]).toEqual([path, 200])
    expect(await res.text()).not.toMatch(/pills/i)
  }
  expect((await t.send('POST', '/me/follows', reader, { handle: 'cheap-pills' })).status).toBe(404)
  expect(await resolveLocalTopic(t.repo, PUB, `${PUB}/users/cheap-pills/feed.xml`)).toBeNull()
  const sub = await t.send('POST', '/me/subscriptions', reader, { url: `${PUB}/users/cheap-pills/feed.xml`, commandId: 'c1' })
  expect(sub.status).toBe(409) // "unavailable", never fetched as a remote feed
  expect(t.repo.raw.prepare('SELECT count(*) FROM remote_sources_v2').pluck().get()).toBe(0)
})

test('someone followed while approval was off drops out of public follow lists, and can still be unfollowed', async () => {
  const { t, spammer } = await world()
  const reader = await t.admin()
  await t.send('PATCH', '/me', reader, { handle: 'boss' })
  await t.repo.setSetting('approval', 'off')
  expect((await t.send('POST', '/me/follows', reader, { handle: 'cheap-pills' })).status).toBe(200)
  await t.repo.setSetting('approval', 'on')
  expect(await (await t.app.request('/users/boss/follows')).text()).not.toMatch(/pills/i)
  expect((await t.send('DELETE', '/me/follows/cheap-pills', reader)).status).toBe(200)
  expect(t.repo.raw.prepare('SELECT count(*) FROM follows').pluck().get()).toBe(0)
  expect((await t.me(spammer)).isWaiting).toBe(true)
})

test('a waiting person finds themselves, so their home and following pages load', async () => {
  const { t, spammer } = await world()
  for (const path of ['/timeline?followed_by=cheap-pills', '/users/cheap-pills/follows', '/users/cheap-pills/stats']) {
    expect([path, (await t.send('GET', path, spammer)).status]).toEqual([path, 200])
  }
})

test('feeds, OPML and API keys open only with approval', async () => {
  const { t, spammer } = await world()
  const opml = '<opml version="2.0"><body><outline type="rss" xmlUrl="https://203.0.113.10/f.xml"/></body></opml>'
  const tries = async (n: string) => {
    const sub = await t.send('POST', '/me/subscriptions', spammer, { url: 'https://203.0.113.10/one.xml', commandId: `s${n}` })
    const imp = await t.app.request('/me/follows/opml', { method: 'POST', headers: { cookie: spammer, origin: 'http://web.test', 'x-rsc-command-id': `o${n}` }, body: opml })
    const key = await t.send('POST', '/me/api-keys', spammer, { name: 'k', permissions: { posts: ['write'] } })
    const rest = await t.send('POST', '/api/auth/api-key/create', spammer, { configId: 'user', name: 'k' })
    return [sub.status, imp.status, key.status, rest.status]
  }
  expect(await tries('1')).toEqual([403, 403, 403, 403])
  t.repo.people.stampApproved((await t.me(spammer)).user.id, new Date().toISOString())
  expect(await tries('2')).toEqual([201, 200, 201, 200])
})

test('a deletion still being announced does not name a waiting person', async () => {
  const { t, spammer } = await world()
  await t.repo.setSetting('approval', 'off')
  const { post } = (await (await t.send('POST', '/posts', spammer, { content: 'x' })).json()) as { post: { id: string } }
  expect((await t.send('DELETE', `/posts/${post.id}`, spammer)).status).toBe(200)
  // as migration 28 leaves someone whose only posts were already deleted
  t.repo.raw.prepare('UPDATE users SET approved_at = NULL').run()
  await t.repo.setSetting('approval', 'on')
  const xml = await (await t.app.request('/users/rss.xml')).text()
  expect(xml).toContain('<item>') // the removal is still announced, not vacuous
  expect(xml).not.toMatch(/pills/i)
})
