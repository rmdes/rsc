import { test, expect } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { makeTestApp } from './approval-helper.ts'
import type { ReviewEntry } from '../src/storage/people-sqlite.ts'

type T = Awaited<ReturnType<typeof makeTestApp>>
const list = async (t: T, admin: string, q = '') =>
  (await (await t.send('GET', `/admin/review${q}`, admin)).json()) as { items: ReviewEntry[]; total: number }
const approve = (t: T, admin: string, e: ReviewEntry) =>
  t.send('POST', `/admin/review/${e.id}/approve`, admin, { handle: e.handle, displayName: e.displayName, postIds: e.posts.map((p) => p.id), profileUpdatedAt: e.profile.updatedAt })
const river = async (t: T) => ((await (await t.app.request('/timeline')).json()) as { timeline: { content: string }[] }).timeline.map((i) => i.content)

test('the list: guests with a post, registered people with or without; never a silent guest or an approved person', async () => {
  const t = await makeTestApp()
  const admin = await t.admin(); await t.me(admin)
  await t.me(await t.guest())
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'guest post' })
  await t.me(await t.register('silent@x.test'))
  const all = await list(t, admin)
  expect(all.total).toBe(2)
  expect(all.items.map((e) => [e.isGuest, e.email, e.posts.length])).toEqual([[true, null, 1], [false, 'silent@x.test', 0]])
  expect((await list(t, admin, '?who=registered')).items.map((e) => e.email)).toEqual(['silent@x.test'])
  expect((await t.send('GET', '/admin/review', g)).status).toBe(403)
})

test('approve publishes in order, once, pings peers once, and later posts are direct', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const u = await t.register('u@x.test')
  for (const c of ['one', 'two', 'three', 'four', 'five']) await t.send('POST', '/posts', u, { content: c })
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  const [e] = (await list(t, admin)).items
  const res = await approve(t, admin, e)
  expect(await res.json()).toEqual({ published: 5, dropped: 0 })
  expect(await river(t)).toEqual(['five', 'four', 'three', 'two', 'one'])
  expect(pings).toBe(1)
  expect((await list(t, admin)).total).toBe(0)
  expect((await t.send('POST', '/posts', u, { content: 'six' })).status).toBe(201)
  expect(await (await t.app.request('/users/rss.xml')).text()).toContain('five')
})

test('approve covers only what was shown: a later post or rename is refused, a deleted post is not', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const u = await t.register('u@x.test')
  await t.send('POST', '/posts', u, { content: 'nice' })
  const [seen] = (await list(t, admin)).items
  await t.send('POST', '/posts', u, { content: 'BUY PILLS' })
  expect((await approve(t, admin, seen)).status).toBe(409)
  expect(await river(t)).toEqual([])
  const [both] = (await list(t, admin)).items
  await t.send('PATCH', '/me', u, { displayName: 'CHEAP PILLS' })
  expect((await approve(t, admin, both)).status).toBe(409)
  const [now] = (await list(t, admin)).items
  await t.send('DELETE', `/me/held-posts/${now.posts[1].id}`, u)
  expect(await (await approve(t, admin, now)).json()).toEqual({ published: 1, dropped: 0 })
})

test('a reply whose target was deleted meanwhile is dropped and counted; a live one threads', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const post = async (content: string) => ((await (await t.send('POST', '/posts', admin, { content })).json()) as { post: { id: string } }).post.id
  const [gone, live] = [await post('gone'), await post('live')]
  const u = await t.register('u@x.test')
  for (const inReplyTo of [gone, live]) await t.send('POST', '/posts', u, { content: `re ${inReplyTo}`, inReplyTo })
  await t.send('DELETE', `/posts/${gone}`, admin)
  const [e] = (await list(t, admin)).items
  expect(await (await approve(t, admin, e)).json()).toEqual({ published: 1, dropped: 1 })
  expect(await (await t.app.request(`/post/${live}/thread`)).text()).toContain(`re ${live}`)
})

test('approval survives registration; a guest left behind by a login is neither listed nor approvable', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'hello' })
  const [e] = (await list(t, admin)).items
  const authId = t.repo.raw.prepare('SELECT auth_user_id FROM users WHERE id = ?').pluck().get(e.id) as string
  t.repo.deleteAuthRows(authId)
  expect((await list(t, admin)).total).toBe(0)
  expect((await approve(t, admin, e)).status).toBe(404)
  const g2 = await t.guest(); await t.send('POST', '/posts', g2, { content: 'hello' })
  const [e2] = (await list(t, admin)).items
  await approve(t, admin, e2)
  await t.repo.setAuthUserId(e2.id, 'registered-later') // what onLinkAccount does
  expect(t.repo.people.isVisible(e2.id)).toBe(true)
})

test('delete removes person and posts; clearing guests spares registered and approved people', async () => {
  const t = await makeTestApp()
  const admin = await t.admin(); await t.me(admin)
  const u = await t.register('u@x.test'); await t.send('POST', '/posts', u, { content: 'reg' })
  for (let i = 0; i < 3; i++) await t.send('POST', '/posts', await t.guest(), { content: `g${i}` })
  const approved = (await list(t, admin)).items.find((e) => e.posts[0]?.content === 'g2')!
  await approve(t, admin, approved)
  expect(await (await t.send('DELETE', '/admin/review/guests', admin)).json()).toEqual({ deleted: 2 })
  const left = (await list(t, admin)).items
  expect(left.map((e) => e.email)).toEqual(['u@x.test'])
  expect(await river(t)).toEqual(['g2'])
  expect((await t.send('DELETE', `/admin/people/${left[0].id}`, admin)).status).toBe(200)
  expect((await t.send('GET', '/me', u)).status).toBe(401) // its login is gone too
  expect((await list(t, admin)).total).toBe(0)
})

test('a guest who registers before approval is approved as a registered person, and then federates', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const g = await t.guest(); await t.send('POST', '/posts', g, { content: 'from a guest' })
  await t.send('POST', '/api/auth/sign-up/email', g, { email: 'g@x.test', password: 'password123', name: 'g' })
  t.repo.raw.prepare(`UPDATE user SET emailVerified = 1 WHERE email = 'g@x.test'`).run()
  expect((await t.send('POST', '/api/auth/sign-in/email', g, { email: 'g@x.test', password: 'password123' })).status).toBe(200)
  const [e] = (await list(t, admin)).items
  expect([e.isGuest, e.email, e.posts.length]).toEqual([false, 'g@x.test', 1])
  await approve(t, admin, e)
  expect(await (await t.app.request('/users/rss.xml')).text()).toContain('from a guest')
})

test('a reply to a post hidden meanwhile is dropped: it would have published while visible', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  // a remote item, seeded the way logical-reply-target.test.ts does
  const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title><item><guid isPermaLink="true">https://blog.test/p1</guid><title>t</title><description>hello</description></item></channel></rss>`
  const eng = createAcquisition({
    db: t.db,
    fetchFn: (async () => new Response(feed, { status: 200, headers: { 'content-type': 'application/rss+xml' } })) as unknown as typeof fetch,
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
  })
  t.repo.raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at)
     VALUES ('s1', 'https://blog.test/feed', 'single_publisher', 'enabled', 'allowed', 'user_subscription', NULL, 0, ?)`,
  ).run(new Date().toISOString())
  await eng.acquireSource('s1', { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: t.store, now: () => new Date().toISOString() })
  const target = t.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = 'https://blog.test/p1'`).pluck().get() as string
  for (const email of ['a@x.test', 'b@x.test']) {
    const u = await t.register(email)
    expect((await t.send('POST', '/posts', u, { content: `from ${email}`, inReplyTo: target })).status).toBe(202)
  }
  const [a, b] = (await list(t, admin)).items
  expect(await (await approve(t, admin, a)).json()).toEqual({ published: 1, dropped: 0 })
  t.repo.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(new Date().toISOString(), target)
  expect(await (await approve(t, admin, b)).json()).toEqual({ published: 0, dropped: 1 })
  expect((await list(t, admin)).total).toBe(0)
})

test('deleting someone who was never public tells no peer; a public person is announced', async () => {
  const t = await makeTestApp()
  const admin = await t.admin(); await t.me(admin)
  const waiting = (await t.me(await t.register('w@x.test'))).user.id
  const u = await t.register('a@x.test'); await t.send('POST', '/posts', u, { content: 'hi' })
  const e = (await list(t, admin)).items.find((i) => i.email === 'a@x.test')!
  await approve(t, admin, e)
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  await t.send('DELETE', `/admin/people/${waiting}`, admin)
  expect(pings).toBe(0)
  await t.send('DELETE', `/admin/people/${e.id}`, admin)
  expect(pings).toBe(1)
})

test('a failed approval changes nothing: posts stay held, nobody is approved, no peer is told', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const u = await t.register('u@x.test')
  for (const c of ['one', 'two']) await t.send('POST', '/posts', u, { content: c })
  const [e] = (await list(t, admin)).items
  t.repo.raw.exec(`CREATE TEMP TRIGGER boom BEFORE INSERT ON posts WHEN NEW.content = 'two' BEGIN SELECT RAISE(ABORT, 'boom'); END`)
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  expect((await approve(t, admin, e)).status).toBe(500)
  expect((await list(t, admin)).items[0].posts.map((p) => p.content)).toEqual(['one', 'two'])
  expect(t.repo.raw.prepare('SELECT approved_at FROM users WHERE id = ?').pluck().get(e.id)).toBeNull()
  expect(await river(t)).toEqual([])
  expect(pings).toBe(0)
})

test('a failed login delete keeps the person and their posts', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const u = await t.register('u@x.test'); await t.send('POST', '/posts', u, { content: 'hi' })
  const [e] = (await list(t, admin)).items
  await approve(t, admin, e)
  t.repo.raw.exec(`CREATE TEMP TRIGGER boom BEFORE DELETE ON user BEGIN SELECT RAISE(ABORT, 'boom'); END`)
  let pings = 0
  t.bus.onNewPost(() => { pings++ })
  expect((await t.send('DELETE', `/admin/people/${e.id}`, admin)).status).toBe(500)
  expect((await t.send('GET', '/me', u)).status).toBe(200)
  expect(await river(t)).toEqual(['hi'])
  expect(pings).toBe(0)
})

test('the list pages oldest first with limit and cursor', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  for (const name of ['a', 'b', 'c']) await t.me(await t.register(`${name}@x.test`))
  // distinct join times, so the expected order does not rest on the random id
  const at = t.repo.raw.prepare(`UPDATE users SET created_at = ? WHERE auth_user_id = (SELECT id FROM user WHERE email = ?)`)
  for (const [i, name] of ['c', 'a', 'b'].entries()) at.run(`2026-01-0${i + 1}T00:00:00.000Z`, `${name}@x.test`)
  const first = (await list(t, admin, '?limit=2')) as Awaited<ReturnType<typeof list>> & { nextCursor: string }
  expect([first.items.map((e) => e.email), first.total]).toEqual([['c@x.test', 'a@x.test'], 3])
  const second = await list(t, admin, `?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)
  expect(second.items.map((e) => e.email)).toEqual(['b@x.test'])
})

test('a bad approve body is a 400; deleting an unknown person is a 404', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  expect((await t.send('POST', '/admin/review/nobody/approve', admin, { handle: 'h', displayName: 'n', postIds: [1] })).status).toBe(400)
  expect((await t.send('DELETE', '/admin/people/nobody', admin)).status).toBe(404)
})

test('a review entry offers its domain for a ban: registered yes, guest never', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  await t.me(await t.register('u@spam.test'))
  await t.send('POST', '/posts', await t.guest(), { content: 'hi' })
  expect((await list(t, admin)).items.map((e) => [e.isGuest, e.banDomain])).toEqual([[false, 'spam.test'], [true, null]])
})
