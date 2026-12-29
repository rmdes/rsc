import { test, expect, vi, afterEach } from 'vitest'
import { resolver, safely } from '../src/logical/mentions.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

type T = Awaited<ReturnType<typeof makeTestApp>>
const AT = '2026-12-29T00:00:00.000Z'
const here = (handle: string, name = handle) => `[@${name}](${PUB}/u/${handle})`
const there = (handle: string, site = 'peer.test') => `[@${handle}](https://${site}/u/${handle})`

afterEach(() => { vi.restoreAllMocks() })

function person(t: T, handle: string, { name = handle, anon = 0, approved = true }: { name?: string; anon?: 0 | 1; approved?: boolean } = {}) {
  t.repo.raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, 1, ?, ?, ?)`).run(`auth-${handle}`, handle, `${handle}@mail.test`, AT, AT, anon)
  t.repo.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id, approved_at) VALUES (?, 'local', ?, ?, ?, ?, ?)`).run(handle, handle, name, AT, `auth-${handle}`, approved ? AT : null)
}
function peer(t: T, host: string, people: Record<string, string>) {
  const { raw } = t.repo
  raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', ?)`).run(host, `https://${host}/users/rss.xml`, AT)
  raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(host, AT, AT)
  const list = Object.entries(people).map(([handle, displayName]) => ({ handle, displayName, avatar: null, bio: '', link: null, verified: false, place: '' }))
  raw.prepare(`INSERT INTO peer_sites (origin, mutual_at, people_at, people) VALUES (?, @at, @at, @list)`).run(`https://${host}`, { at: new Date().toISOString(), list: JSON.stringify(list) })
}
const lapse = (t: T) => t.repo.raw.prepare(`DELETE FROM peer_sites`).run()

async function member(t: T, email = 'ann@x.test') {
  const cookie = await t.register(email)
  const { user } = await t.me(cookie)
  t.repo.people.stampApproved(user.id, AT)
  return { cookie, ...user }
}
async function post(t: T, cookie: string, content: string): Promise<{ id: string; content: string }> {
  const res = await t.send('POST', '/posts', cookie, { content })
  expect(res.status).toBe(201)
  return (await res.json()).post
}
const counts = (t: T) => t.repo.raw.prepare(`SELECT (SELECT count(*) FROM post_revisions) AS revisions, (SELECT count(*) FROM logical_journal_v2) AS journal, (SELECT count(*) FROM posts WHERE edited_at IS NOT NULL) AS edited`).get()

test('a post stores links: who is here, then the one person on the peers; two people stay text', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  person(t, 'mira'); person(t, 'waiting', { approved: false }); person(t, 'visitor', { anon: 1 })
  await t.repo.createRemoteUser({ handle: 'blog', displayName: 'A blog', feedUrl: 'https://blog.test/feed' })
  peer(t, 'peer.test', { mira: 'Other Mira', paul: 'Paul', sam: 'Sam' })
  peer(t, 'other.test', { sam: 'Sam too' })
  const { id, content } = await post(t, ann.cookie, '@Mira @paul @sam @waiting @visitor @blog @nobody')
  expect(content).toBe(`${here('mira', 'Mira')} ${there('paul')} @sam @waiting @visitor @blog @nobody`)
  expect((await t.repo.getPost(id))!.content).toBe(content)
  const feed = await (await t.app.request(`/users/${ann.handle}/feed.xml`)).text()
  expect(feed).toContain('https://peer.test/u/paul')
})

test('an API key links names too, also on an edit', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  person(t, 'mira')
  const authUserId = (await t.repo.getUser(ann.id))!.authUserId!
  const api = t.auth.api as unknown as { createApiKey(input: { body: object }): Promise<{ key: string }> }
  const { key } = await api.createApiKey({ body: { configId: 'user', userId: authUserId, permissions: { posts: ['write'] } } })
  const send = (method: string, path: string, content: string) => t.app.request(path, { method, headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ content }) })
  const created = (await (await send('POST', '/me/posts', 'hi @mira')).json()).post
  expect(created.content).toBe(`hi ${here('mira')}`)
  const before = counts(t)
  expect((await (await send('PATCH', `/me/posts/${created.id}`, 'hi @mira')).json()).post).toMatchObject({ content: `hi ${here('mira')}`, editedAt: null })
  expect(counts(t)).toEqual(before)
  expect((await (await send('PATCH', `/me/posts/${created.id}`, 'bye @mira')).json()).post.content).toBe(`bye ${here('mira')}`)
})

test('the posts of a waiting person are linked when they are approved', async () => {
  const t = await makeTestApp()
  const cookie = await t.register('new@x.test')
  const { user } = await t.me(cookie)
  person(t, 'mira')
  expect((await t.send('POST', '/posts', cookie, { content: 'hello @mira' })).status).toBe(202)
  const held = t.repo.people.listHeld(user.id)
  expect(held[0]!.content).toBe('hello @mira')
  const result = await t.service.approvePerson({ userId: user.id, handle: user.handle, displayName: user.displayName, postIds: [held[0]!.id], profileUpdatedAt: t.repo.profiles.get(user.id).updatedAt })
  expect(result).toMatchObject({ kind: 'approved', published: 1 })
  expect(t.repo.raw.prepare(`SELECT content FROM posts`).pluck().all()).toEqual([`hello ${here('mira')}`])
})

test('a guest names people here only, also when editing', async () => {
  const t = await makeTestApp()
  await t.repo.setSetting('approval', 'off')
  person(t, 'mira'); peer(t, 'peer.test', { paul: 'Paul' })
  const cookie = await t.guest()
  const { id, content } = await post(t, cookie, '@mira @paul')
  expect(content).toBe(`${here('mira')} @paul`)
  const edited = await (await t.send('PATCH', `/posts/${id}`, cookie, { content: '@paul @mira' })).json()
  expect(edited.post.content).toBe(`@paul ${here('mira')}`)
  expect(await (await t.send('GET', `/me/posts/${id}/text`, cookie)).json()).toEqual({ content: '@paul @mira' })
})

test('without a public address nothing is linked', async () => {
  const t = await makeTestApp({ publicUrl: null })
  const ann = await member(t)
  person(t, 'mira')
  expect((await post(t, ann.cookie, 'hi @mira')).content).toBe('hi @mira')
  expect((await (await t.send('GET', '/me/people?q=mira', ann.cookie)).json()).people).toMatchObject([{ insert: '@mira ' }])
})

test('a post too much for the renderer once linked is stored as typed', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  person(t, 'mira')
  const long = `@mira ${'a'.repeat(99_990)}`
  expect((await post(t, ann.cookie, long)).content).toBe(long)
})

test('a failure while linking is logged and the post is stored as typed', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  person(t, 'mira'); peer(t, 'peer.test', {})
  t.repo.raw.prepare(`UPDATE peer_sites SET people = '{'`).run()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { id } = await post(t, ann.cookie, 'hi @mira')
  expect((await t.repo.getPost(id))!.content).toBe('hi @mira')
  expect(log).toHaveBeenCalledOnce()
  expect((await t.send('PATCH', `/posts/${id}`, ann.cookie, { content: 'hey @mira' })).status).toBe(200)
  expect((await t.repo.getPost(id))!.content).toBe('hey @mira')
})

test('safely undoes only its own work, and passes on an error that ended the transaction', async () => {
  const t = await makeTestApp()
  const { raw } = t.repo
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const set = (v: string) => raw.prepare(`INSERT OR REPLACE INTO instance_settings (key, value) VALUES ('site_name', ?)`).run(v)
  t.db.write((tx) => {
    set('kept')
    expect(safely(tx, 'a test', 'fallback', () => { set('lost'); throw new Error('no') })).toBe('fallback')
  })
  expect(await t.repo.getSetting('site_name')).toBe('kept')
  expect(() => t.db.write((tx) => { safely(tx, 'a test', null, () => { tx.exec('ROLLBACK'); throw new Error('gone') }) })).toThrow('gone')
})

test('editing shows the name; sending it back unchanged changes nothing', async () => {
  const t = await makeTestApp()
  const ann = await member(t); const bob = await member(t, 'bob@x.test')
  person(t, 'mira'); peer(t, 'peer.test', { paul: 'Paul' })
  const typed = `@Mira and @paul, not [@x](https://x.test/y)`
  const { id, content } = await post(t, ann.cookie, typed)
  const text = await t.send('GET', `/me/posts/${id}/text`, ann.cookie)
  expect([text.status, await text.json()]).toEqual([200, { content: typed }])
  expect((await t.send('GET', `/me/posts/${id}/text`)).status).toBe(401)
  expect((await t.send('GET', `/me/posts/${id}/text`, bob.cookie)).status).toBe(404)
  expect((await t.send('GET', `/me/posts/none/text`, ann.cookie)).status).toBe(404)

  const news = vi.fn(); t.bus.onNewPost(news)
  const before = counts(t)
  for (const same of [typed, content]) {
    const res = await t.send('PATCH', `/posts/${id}`, ann.cookie, { content: same })
    expect([res.status, (await res.json()).post]).toEqual([200, expect.objectContaining({ id, content, editedAt: null })])
  }
  expect(counts(t)).toEqual(before)
  expect(news).not.toHaveBeenCalled()

  const res = await t.send('PATCH', `/posts/${id}`, ann.cookie, { content: 'now @paul' })
  expect((await res.json()).post).toMatchObject({ content: `now ${there('paul')}`, editedAt: expect.any(String) })
  expect(counts(t)).toMatchObject({ revisions: 1, edited: 1 })
  expect(news).toHaveBeenCalledOnce()
})

test('a mention keeps its person when the peer lapses and somebody here takes the name', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  peer(t, 'peer.test', { paul: 'Paul' })
  const { id } = await post(t, ann.cookie, 'hi @paul')
  lapse(t); person(t, 'paul')
  expect(await (await t.send('GET', `/me/posts/${id}/text`, ann.cookie)).json()).toEqual({ content: 'hi @paul' })
  const edited = await (await t.send('PATCH', `/posts/${id}`, ann.cookie, { content: 'hello @paul' })).json()
  expect(edited.post.content).toBe(`hello ${there('paul')}`)
  expect((await post(t, ann.cookie, '@paul')).content).toBe(here('paul'))
})

test('the list: who may ask, and what for', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  const status = async (q: string, cookie?: string) => (await t.send('GET', `/me/people${q}`, cookie)).status
  expect(await status('?q=a')).toBe(401)
  expect(await status('?q=a', await t.guest())).toBe(403)
  for (const q of ['', '?q=', `?q=${'a'.repeat(65)}`]) expect([q, await status(q, ann.cookie)]).toEqual([q, 400])
  expect(await status(`?q=${'a'.repeat(64)}`, ann.cookie)).toBe(200)
  expect(await status('?q=a&post=none', ann.cookie)).toBe(404)
  const bob = await member(t, 'bob@x.test')
  const theirs = await post(t, bob.cookie, 'x')
  expect(await status(`?q=a&post=${theirs.id}`, ann.cookie)).toBe(404)
})

test('the list: start of the handle or of a word in the name, people here first, at most 8', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  person(t, 'mira', { name: 'Mira Stone' }); person(t, 'aaa', { name: 'Jean-MIRA 100% _x' })
  person(t, 'admirable'); person(t, 'mirage', { approved: false }); person(t, 'mirabel', { anon: 1 })
  peer(t, 'peer.test', { mira: 'Mira There', miro: 'Miro' })
  const ask = async (q: string) => (await (await t.send('GET', `/me/people?q=${encodeURIComponent(q)}`, ann.cookie)).json()).people
  expect(await ask('MIR')).toEqual([
    { handle: 'mira', displayName: 'Mira Stone', avatar: null, site: null, insert: '@mira ' },
    { handle: 'aaa', displayName: 'Jean-MIRA 100% _x', avatar: null, site: null, insert: '@aaa ' },
    { handle: 'mira', displayName: 'Mira There', avatar: null, site: 'peer.test', insert: `${there('mira')} ` },
    { handle: 'miro', displayName: 'Miro', avatar: null, site: 'peer.test', insert: '@miro ' },
  ])
  const handles = async (q: string) => (await ask(q)).map((p: { handle: string }) => p.handle)
  expect(await handles('%')).toEqual([])
  expect(await handles('_')).toEqual(['aaa'])
  expect(await handles('mira st')).toEqual(['mira'])
  for (let i = 0; i < 9; i++) person(t, `zoe-${i}`)
  expect(await ask('zoe')).toHaveLength(8)
})

test('the list for an edit follows the names already in the post', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  peer(t, 'peer.test', { mira: 'Mira There' })
  const { id } = await post(t, ann.cookie, 'hi @mira')
  person(t, 'mira')
  const inserts = async (query: string) => (await (await t.send('GET', `/me/people?q=mira${query}`, ann.cookie)).json()).people.map((p: { insert: string }) => p.insert)
  expect(await inserts('')).toEqual(['@mira ', `${there('mira')} `])
  expect(await inserts(`&post=${id}`)).toEqual([`${here('mira')} `, '@mira '])
})

test('thousands of names cost no query each', async () => {
  const t = await makeTestApp()
  person(t, 'mira')
  const prepare = vi.spyOn(t.repo.raw, 'prepare')
  const resolve = resolver(t.repo.raw, { publicUrl: PUB, now: new Date().toISOString(), peers: true })
  const queries = prepare.mock.calls.length
  for (let i = 0; i < 5000; i++) resolve(`n${i}`)
  expect(resolve('mira')).toBe(`${PUB}/u/mira`)
  expect(prepare.mock.calls.length).toBe(queries)
})

test('saving what the form showed changes nothing, also when a plain name has got a meaning since', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  peer(t, 'peer.test', { paul: 'Paul' }); peer(t, 'other.test', { paul: 'Paul too' })
  const texts = ['hi @zoe', `${there('paul')} and @paul`]
  const posts = [] as { id: string; content: string }[]
  for (const text of texts) posts.push(await post(t, ann.cookie, text))
  person(t, 'zoe')
  const before = counts(t)
  for (const { id, content } of posts) {
    expect(content).toBe(texts[posts.findIndex((p) => p.id === id)])
    const shown = (await (await t.send('GET', `/me/posts/${id}/text`, ann.cookie)).json()).content
    for (const same of [shown, content]) expect((await t.send('PATCH', `/posts/${id}`, ann.cookie, { content: same })).status).toBe(200)
  }
  expect(counts(t)).toEqual(before)
  // A real change links it.
  expect((await (await t.send('PATCH', `/posts/${posts[0]!.id}`, ann.cookie, { content: 'hello @zoe' })).json()).post.content).toBe(`hello ${here('zoe')}`)
})

test('a failure while linking costs neither the approval nor the posts', async () => {
  const t = await makeTestApp()
  const cookie = await t.register('new@x.test')
  const { user } = await t.me(cookie)
  peer(t, 'peer.test', {})
  t.repo.raw.prepare(`UPDATE peer_sites SET people = 'broken'`).run()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await t.send('POST', '/posts', cookie, { content: 'hello @mira' })
  const [held] = t.repo.people.listHeld(user.id)
  const result = await t.service.approvePerson({ userId: user.id, handle: user.handle, displayName: user.displayName, postIds: [held!.id], profileUpdatedAt: null } as never)
  expect(result).toMatchObject({ kind: 'approved', published: 1 })
  expect(t.repo.raw.prepare(`SELECT content FROM posts WHERE author_id = ?`).pluck().all(user.id)).toEqual(['hello @mira'])
})

test('the list finds names without their accents, and nothing for an accent alone', async () => {
  const t = await makeTestApp()
  const ann = await member(t)
  person(t, 'p1', { name: 'Élodie' }); person(t, 'p2', { name: 'İpek' })
  const find = async (q: string) => (await (await t.send('GET', `/me/people?q=${encodeURIComponent(q)}`, ann.cookie)).json()).people.map((p: { handle: string }) => p.handle)
  expect([await find('elo'), await find('E\u0301lo'), await find('ip'), await find('\u0301')]).toEqual([['p1'], ['p1'], ['p2'], []])
})
