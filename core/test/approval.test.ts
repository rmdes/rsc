import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'

test('a newcomer’s post is held: 202, visible to them, nowhere public, and no peer is pinged', async () => {
  const t = await makeTestApp()
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  for (const cookie of [await t.guest(), await t.register('new@x.test')]) {
    const res = await t.send('POST', '/posts', cookie, { content: 'BUY-PILLS' })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ held: true })
    expect((await t.me(cookie)).isWaiting).toBe(true)
    const own = (await (await t.send('GET', '/me/held-posts', cookie)).json()) as { posts: { id: string; content: string }[] }
    expect(own.posts.map((p) => p.content)).toEqual(['BUY-PILLS'])
  }
  for (const path of ['/timeline', '/timeline?origin=local', '/users/rss.xml']) {
    expect(await (await t.app.request(path)).text()).not.toContain('BUY-PILLS')
  }
  expect(t.repo.raw.prepare('SELECT count(*) FROM posts').pluck().get()).toBe(0)
  expect(pings).toBe(0)
})

test('the 11th waiting post is refused; deleting one makes room', async () => {
  const t = await makeTestApp()
  const cookie = await t.register('new@x.test')
  for (let i = 0; i < 10; i++) expect((await t.send('POST', '/posts', cookie, { content: `p${i}` })).status).toBe(202)
  const full = await t.send('POST', '/posts', cookie, { content: 'p10' })
  expect(full.status).toBe(409)
  expect(await full.json()).toEqual({ error: 'You already have 10 posts waiting for review.', code: 'full' })
  const { posts } = (await (await t.send('GET', '/me/held-posts', cookie)).json()) as { posts: { id: string }[] }
  const other = await t.register('other@x.test')
  expect((await t.send('DELETE', `/me/held-posts/${posts[0].id}`, other)).status).toBe(404)
  expect((await t.send('DELETE', `/me/held-posts/${posts[0].id}`, cookie)).status).toBe(200)
  expect((await t.send('POST', '/posts', cookie, { content: 'p10' })).status).toBe(202)
})

test('an admin never waits', async () => {
  const t = await makeTestApp()
  const cookie = await t.admin()
  expect((await t.me(cookie)).isWaiting).toBe(false)
  expect((await t.send('POST', '/posts', cookie, { content: 'hi' })).status).toBe(201)
})

test('with approval off a post publishes and approves its author, who then never waits', async () => {
  const t = await makeTestApp()
  const cookie = await t.guest()
  await t.repo.setSetting('approval', 'off')
  expect((await t.send('POST', '/posts', cookie, { content: 'one' })).status).toBe(201)
  await t.repo.setSetting('approval', 'on')
  expect((await t.send('POST', '/posts', cookie, { content: 'two' })).status).toBe(201)
  expect((await t.send('POST', '/posts', await t.guest(), { content: 'three' })).status).toBe(202)
})

test('the approval switch is on by default and set by an admin', async () => {
  const t = await makeTestApp()
  const cookie = await t.admin()
  const NUM = { maxSubsPerUser: 500, maxRemoteItemsPerSource: 0, maxRemoteItemAgeDays: 0, feedItemLimit: 50 }
  const read = async () => ((await (await t.send('GET', '/admin/settings', cookie)).json()) as { approvalRequired: boolean }).approvalRequired
  expect(await read()).toBe(true)
  expect((await t.send('PATCH', '/admin/settings', cookie, { ...NUM, approvalRequired: 'no' })).status).toBe(400)
  expect((await t.send('PATCH', '/admin/settings', cookie, { ...NUM, approvalRequired: false })).status).toBe(200)
  expect(await read()).toBe(false)
})

// Minted in-process: the routes refuse a waiting person, but a key can predate approval.
async function keyFor(t: Awaited<ReturnType<typeof makeTestApp>>, cookie: string) {
  const session = await t.auth.api.getSession({ headers: new Headers({ cookie }) })
  const { key } = await (t.auth.api as unknown as { createApiKey(i: unknown): Promise<{ key: string }> })
    .createApiKey({ body: { configId: 'user', userId: session!.user.id, permissions: { posts: ['write'] } } })
  return (content: string) => t.app.request('/me/posts', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ content }),
  })
}

test('a waiting person who already holds an API key is held on /me/posts too', async () => {
  const t = await makeTestApp()
  const res = await (await keyFor(t, await t.register('new@x.test')))('BUY-PILLS')
  expect(res.status).toBe(202)
  expect(await res.json()).toEqual({ held: true })
  expect(t.repo.raw.prepare('SELECT count(*) FROM posts').pluck().get()).toBe(0)
})

test('a waiting post has at most 10,000 characters, by cookie and by key; approved people keep the larger limit', async () => {
  const t = await makeTestApp()
  const cookie = await t.register('new@x.test')
  const byKey = await keyFor(t, cookie)
  const byCookie = (content: string) => t.send('POST', '/posts', cookie, { content })
  for (const post of [byCookie, byKey]) {
    expect((await post('x'.repeat(10_000))).status).toBe(202)
    const long = await post('x'.repeat(10_001))
    expect(long.status).toBe(400)
    expect(await long.json()).toEqual({ error: 'Until your account is approved, a post can have at most 10,000 characters.' })
  }
  expect(t.repo.raw.prepare('SELECT count(*) FROM held_posts').pluck().get()).toBe(2)
  expect((await t.send('POST', '/posts', await t.admin(), { content: 'x'.repeat(10_001) })).status).toBe(201)
})
