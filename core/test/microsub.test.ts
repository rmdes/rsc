// Reading in other apps (plan 2027-01-02-microsub): an app's key, and the member's channels behind it.
import { expect, test, vi } from 'vitest'
import { createApp } from '../src/api/app.ts'
import { Apps, type Right } from '../src/apps/store.ts'
import { createCheckGate, type FeedCheck, type FeedChoice } from '../src/domain/check-feed.ts'
import { createSourceService } from '../src/domain/source-service.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { uniqueIp } from './auth-helper.ts'

const ALL: Right[] = ['read', 'follow', 'channels'], FEED = 'https://a.example/feed.xml', SITE = 'https://many.example/'
const choice = (url: string, over: Partial<FeedChoice> = {}): FeedChoice => ({ url, landedOn: url, hops: [], format: 'rss', title: `Title of ${new URL(url).hostname}`, posts: 1, newestAt: null, comments: false, samePosts: false, picked: false, reason: null, status: null, ...over })
const lookupFn = async (host: string) => [{ address: host === 'inside.example' ? '10.0.0.1' : '93.184.216.34' }]

async function setup() {
  const t = await makeTestApp(), net = new NetworkStore(t.repo.raw), apps = new Apps(t.repo.raw, net.devices)
  const check = vi.fn(async (url: string): Promise<FeedCheck> => (url === SITE ? { kind: 'choices', choices: [choice(`${SITE}one.xml`), choice(`${SITE}two.xml`, { picked: true }), choice(`${SITE}bad.xml`, { reason: 'not-found' as never })], more: false }
    : url.endsWith('.xml') ? { kind: 'feed', choice: choice(url) } : { kind: 'failed', reason: 'no-feed' as never, status: null }))
  const sources = createSourceService(t.repo, PUB, lookupFn as never, undefined, undefined, { check, gate: createCheckGate() })
  const app = createApp({
    service: t.service, token: 'secret', auth: t.auth, users: t.repo, feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false },
    sources: { service: sources, repo: t.repo.sources }, logical: { store: t.store, acquisition: createAcquisition({ db: t.db }) },
    networks: { store: net, on: null }, apps: { apps, readApp: async () => ({ name: 'Reader', redirects: [] }) },
  })
  const member = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, new Date().toISOString())
    return { ...(await t.repo.getUser(user.id))!, cookie, key: (rights: Right[] = ALL) => apps.add({ memberId: user.id, clientId: 'https://reader.example/', name: 'Reader', rights, shared: null }) }
  }
  const ann = await member('ann'), bob = await member('bob'), key = ann.key()
  const as = (k: string) => ({
    get: async (q: string | Record<string, string>) => { const r = await app.request(`/microsub?${new URLSearchParams(q)}`, { headers: { authorization: `Bearer ${k}` } }); return { status: r.status, body: await r.json() as any } },
    post: async (q: Record<string, string> | [string, string][]) => { const r = await app.request('/microsub', { method: 'POST', headers: { authorization: `Bearer ${k}`, 'content-type': 'application/x-www-form-urlencoded' }, body: String(new URLSearchParams(q)) }); return { status: r.status, body: await r.json() as any } },
  })
  const write = async (who: { cookie: string }, content: string, over: object = {}) => {
    const r = await app.request('/posts', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://web.test', cookie: who.cookie, 'x-forwarded-for': uniqueIp() }, body: JSON.stringify({ content, ...over }) })
    await new Promise((next) => setTimeout(next, 3)) // no two in one millisecond
    return ((await r.json()) as any).post.id as string
  }
  const channels = async () => ((await as(key).get({ action: 'channels' })).body.channels as { uid: string; name: string; unread: number }[])
  return { ...t, app, apps, ann, bob, key, as, me: as(key), write, channels, check, sources }
}
const texts = (r: { body: any }) => r.body.items.map((i: any) => i.content?.text.trim())

test('only with a key that was allowed to, and each right for itself', async () => {
  const s = await setup()
  expect((await s.app.request('/microsub?action=channels')).status).toBe(401)
  expect((await s.as('rsc_app_x').get({ action: 'channels' })).body.error).toBe('invalid_token')
  // An app from before, which may post.
  const old = s.as(s.ann.key(['create', 'update', 'delete', 'media']))
  for (const action of ['channels', 'timeline', 'follow', 'search']) expect(await old.get({ action, channel: 'feeds' }), action).toMatchObject({ status: 403, body: { error: 'insufficient_scope' } })
  for (const action of ['channels', 'timeline', 'follow', 'unfollow', 'search']) expect(await old.post({ action, channel: 'feeds', name: 'x', url: FEED }), action).toMatchObject({ status: 403, body: { error: 'insufficient_scope' } })
  const reads = s.as(s.ann.key(['read']))
  expect((await reads.get({ action: 'channels' })).status).toBe(200)
  for (const q of [{ action: 'channels', name: 'New' }, { action: 'follow', channel: 'feeds', url: FEED }, { action: 'search', query: FEED }]) expect((await reads.post(q as never)).status).toBe(403)
  expect(s.check).not.toHaveBeenCalled()
  // Never in the address, where logs keep it. In a form it may stand.
  expect((await s.app.request(`/microsub?action=channels&access_token=${s.key}`)).status).toBe(401)
  const form = (path: string, body: object) => s.app.request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: String(new URLSearchParams(body as never)) })
  expect((await form('/microsub', { action: 'channels', name: 'By form', access_token: s.key })).status).toBe(200)
  expect((await form(`/microsub?access_token=${s.key}`, { action: 'channels', name: 'No' })).status).toBe(401)
  // Hidden since.
  s.repo.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.ann.id)
  expect((await s.me.get({ action: 'channels' })).status).toBe(403)
})

test('the channels: For you first, then as in RSC; added, renamed, sorted and deleted', async () => {
  const s = await setup()
  expect(await s.channels()).toEqual([{ uid: 'notifications', name: 'Notifications', unread: 0 }, { uid: 'people', name: 'People', unread: 0 }, { uid: 'feeds', name: 'Feeds', unread: 0 }])
  const a = (await s.me.post({ action: 'channels', name: ' Tech ' })).body, b = (await s.me.post({ action: 'channels', name: 'News' })).body
  expect(a).toEqual({ uid: expect.any(String), name: 'Tech' })
  expect((await s.me.post({ action: 'channels', channel: a.uid, name: 'Web' })).body).toEqual({ uid: a.uid, name: 'Web' })
  for (const keys of [['channels[]', 'channels[]'], ['channels[0]', 'channels[1]']]) {
    const before = (await s.channels()).map((c) => c.uid), [x, y] = before.slice(-2)
    expect((await s.me.post([['action', 'channels'], ['method', 'order'], ['channels[]', 'notifications'], [keys[0], y], [keys[1], x]])).status).toBe(200)
    expect((await s.channels()).map((c) => c.uid)).toEqual([...before.slice(0, -2), y, x])
  }
  expect((await s.me.post({ action: 'channels', method: 'delete', channel: b.uid })).status).toBe(200)
  expect((await s.channels()).map((c) => c.name)).toEqual(['Notifications', 'People', 'Feeds', 'Web'])
  for (const channel of ['notifications', 'people', 'feeds']) expect((await s.me.post({ action: 'channels', method: 'delete', channel })).status).toBe(400)
  for (const channel of ['notifications', 'people']) expect((await s.me.post({ action: 'channels', channel, name: 'X' })).status).toBe(400)
  // Bob's app sees and changes nothing of Ann's.
  const bob = s.as(s.bob.key())
  expect((await bob.get({ action: 'timeline', channel: a.uid })).status).toBe(404)
  expect((await bob.post({ action: 'channels', channel: a.uid, name: 'Mine' })).status).toBe(404)
  expect((await bob.post({ action: 'channels', method: 'delete', channel: a.uid })).status).toBe(404)
  expect((await bob.post({ action: 'follow', channel: a.uid, url: FEED })).status).toBe(404)
  expect((await s.channels()).map((c) => c.name)).toContain('Web')
})

test('a timeline page by page, and what came since', async () => {
  const s = await setup()
  expect((await s.me.post({ action: 'follow', channel: 'people', url: `${PUB}/u/${s.bob.handle}` })).body).toMatchObject({ type: 'feed', url: `${PUB}/u/${s.bob.handle}` })
  for (const n of [1, 2, 3, 4, 5]) await s.write(s.bob, `Post ${n}`)
  const first = await s.me.get({ action: 'timeline', channel: 'people', limit: '2' })
  expect(texts(first)).toEqual(['Post 5', 'Post 4'])
  const second = await s.me.get({ action: 'timeline', channel: 'people', limit: '2', after: first.body.paging.after })
  const third = await s.me.get({ action: 'timeline', channel: 'people', limit: '2', after: second.body.paging.after })
  expect([texts(second), texts(third), third.body.paging.after]).toEqual([['Post 3', 'Post 2'], ['Post 1'], undefined])
  // The standard's example: nothing new, then more than a page.
  const { before } = first.body.paging
  expect((await s.me.get({ action: 'timeline', channel: 'people', before })).body).toEqual({ items: [], paging: {} })
  for (const n of [6, 7, 8]) await s.write(s.bob, `Post ${n}`)
  const fresh = await s.me.get({ action: 'timeline', channel: 'people', limit: '2', before })
  expect(texts(fresh)).toEqual(['Post 8', 'Post 7'])
  const rest = await s.me.get({ action: 'timeline', channel: 'people', limit: '2', before, after: fresh.body.paging.after })
  expect([texts(rest), rest.body.paging.after]).toEqual([['Post 6'], undefined])
  for (const q of [{ after: 'x' }, { before: 'x' }]) expect((await s.me.get({ action: 'timeline', channel: 'people', ...q } as never)).status).toBe(400)
  expect((await s.me.get({ action: 'timeline', channel: 'nope' })).status).toBe(404)
})

test('read there is read here, one by one, down to a post, and unread again', async () => {
  const s = await setup()
  await s.me.post({ action: 'follow', channel: 'people', url: `${PUB}/u/${s.bob.handle}` })
  const ids: string[] = []
  for (const n of [1, 2, 3, 4, 5]) ids.push(await s.write(s.bob, `Post ${n}`))
  const unread = async () => [(await s.channels())[1].unread, texts(await s.me.get({ action: 'timeline', channel: 'people', is_read: 'false' })).join()]
  const mark = (q: [string, string][]) => s.me.post([['action', 'timeline'], ['channel', 'people'], ...q])
  expect(await unread()).toEqual([5, 'Post 5,Post 4,Post 3,Post 2,Post 1'])
  expect((await mark([['method', 'mark_read'], ['entry', ids[4]]])).body).toEqual({ result: 'ok', updated: 1 })
  expect((await mark([['method', 'mark_read'], ['entry[0]', ids[0]]])).status).toBe(200)
  expect(await unread()).toEqual([3, 'Post 4,Post 3,Post 2'])
  expect((await s.me.get({ action: 'timeline', channel: 'people' })).body.items.map((i: any) => i._is_read)).toEqual([true, false, false, false, true])
  const page = await s.me.get({ action: 'timeline', channel: 'people', is_read: 'false', limit: '2' })
  expect(texts(await s.me.get({ action: 'timeline', channel: 'people', is_read: 'false', limit: '2', after: page.body.paging.after }))).toEqual(['Post 2'])
  await mark([['method', 'mark_read'], ['last_read_entry', ids[2]]])
  expect(await unread()).toEqual([1, 'Post 4'])
  expect((await mark([['method', 'mark_unread'], ['entry[]', ids[0]], ['entry[]', ids[1]]])).body.updated).toBe(2)
  expect(await unread()).toEqual([3, 'Post 4,Post 2,Post 1'])
  // After "Mark all as read" in All there is one point in time, and nothing to take back.
  s.store.markAllRead(s.ann.id, 'all', new Date().toISOString())
  expect((await mark([['method', 'mark_unread'], ['entry', ids[0]]])).body.updated).toBe(0)
  for (const q of [[['method', 'remove'], ['entry', ids[0]]], [['method', 'mark_read']], [['method', 'mark_unread'], ['last_read_entry', ids[0]]]] as [string, string][][]) expect((await mark(q)).status).toBe(400)
})

test('notifications are For you, seen up to an entry', async () => {
  const s = await setup()
  const mine = await s.write(s.ann, 'Who waters the plants?')
  for (const n of [1, 2, 3]) await s.write(s.bob, `Answer ${n}`, { inReplyTo: mine })
  expect((await s.channels())[0].unread).toBe(3)
  const page = await s.me.get({ action: 'timeline', channel: 'notifications', limit: '2' })
  expect(texts(page)).toEqual(['Answer 3', 'Answer 2'])
  expect(page.body.items[0]).toMatchObject({ _is_read: false, 'in-reply-to': [`${PUB}/post/${mine}`], author: { url: `${PUB}/u/${s.bob.handle}` } })
  expect(texts(await s.me.get({ action: 'timeline', channel: 'notifications', after: page.body.paging.after }))).toEqual(['Answer 1'])
  expect((await s.me.get({ action: 'timeline', channel: 'notifications', before: page.body.paging.before })).body).toEqual({ items: [], paging: {} })
  expect((await s.me.post({ action: 'timeline', method: 'mark_read', channel: 'notifications', entry: page.body.items[1]._id })).status).toBe(200)
  expect((await s.channels())[0].unread).toBe(1)
  expect(texts(await s.me.get({ action: 'timeline', channel: 'notifications', is_read: 'false' }))).toEqual(['Answer 3'])
  await s.me.post({ action: 'timeline', method: 'mark_read', channel: 'notifications', last_read_entry: page.body.items[0]._id })
  expect((await s.channels())[0].unread).toBe(0)
  for (const entry of [mine, Buffer.from('[1,"9999","x"]').toString('base64url')]) expect((await s.me.post({ action: 'timeline', method: 'mark_read', channel: 'notifications', entry })).status).toBe(400)
  expect((await s.me.post({ action: 'timeline', method: 'mark_unread', channel: 'notifications', entry: page.body.items[0]._id })).status).toBe(400)
})

test('likes are lines in For you, which apps do not get; a quote is an entry', async () => {
  const s = await setup(), raw = s.repo.raw, mine = await s.write(s.ann, 'Who waters the plants?')
  await s.write(s.bob, 'Answer 1', { inReplyTo: mine })
  await s.write(s.bob, 'Good question', { act: { does: 'quote', post: mine } })
  const before = await s.me.get({ action: 'timeline', channel: 'notifications', limit: '1' })
  expect([before.status, texts(before), before.body.items[0]['in-reply-to']]).toEqual([200, ['Good question'], undefined])
  const like = (kind: string, name: string) => raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, person, name, handle, profile, published_at, state, changed_at) VALUES (?, ?, 'mastodon', ?, 'm', 'm', ?, 'mia@m.test', 'https://m.test/@mia', '2099-01-01', 'shown', '2099-01-01T00:00:00.000Z')`).run(kind, mine, kind, name)
  like('like', 'Mia'); like('share', 'Mia')
  raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'mastodon', ?, 'f', '1', 's', 'sent', 'r', 'u', '2026-01-01')`).run(mine, s.ann.id)
  raw.prepare(`INSERT INTO network_reads VALUES (?, 'mastodon', 1, 1, '2026-01-01')`).run(mine)
  const page = await (await s.app.request('/me/for-you', { headers: { cookie: s.ann.cookie } })).json() as { entries: any[] }
  expect(page.entries.map((e) => [e.why, e.acts?.does, e.acts?.people[0].handle])).toEqual([['acts', 'repost', '@mia@m.test'], ['acts', 'like', '@mia@m.test'], ['act', undefined, undefined], ['reply', undefined, undefined]])
  expect(await s.me.get({ action: 'timeline', channel: 'notifications', limit: '1' })).toEqual(before)
  expect(texts(await s.me.get({ action: 'timeline', channel: 'notifications', after: before.body.paging.after }))).toEqual(['Answer 1'])
  expect((await s.channels())[0].unread).toBe(2)
})

test('follow: a feed, a page with several, a member; and where they then are', async () => {
  const s = await setup()
  const tech = (await s.me.post({ action: 'channels', name: 'Tech' })).body.uid, news = (await s.me.post({ action: 'channels', name: 'News' })).body.uid
  const list = async (channel: string) => ((await s.me.get({ action: 'follow', channel })).body.items as { url: string }[]).map((i) => i.url)
  expect((await s.me.post({ action: 'follow', channel: tech, url: FEED })).body).toMatchObject({ type: 'feed', url: FEED })
  expect([await list(tech), await list('feeds')]).toEqual([[FEED], []])
  await s.me.post({ action: 'follow', channel: news, url: FEED })
  expect([await list(tech), await list(news)]).toEqual([[FEED], [FEED]])
  // The one RSC would pick, and the one that was named.
  expect((await s.me.post({ action: 'follow', channel: 'feeds', url: SITE })).body.url).toBe(`${SITE}two.xml`)
  expect(await list('feeds')).toEqual([`${SITE}two.xml`])
  const bob = `${PUB}/u/${s.bob.handle}`
  await s.me.post({ action: 'follow', channel: tech, url: bob })
  expect([await list('people'), (await list(tech)).sort()]).toEqual([[bob], [FEED, bob].sort()])
  // IndiePass moves a feed this way.
  await s.me.post({ action: 'follow', method: 'update', channel: 'feeds', url: FEED })
  expect([await list(tech), await list(news), (await list('feeds')).includes(FEED)]).toEqual([[bob], [], true])
  for (const url of ['https://nothing.example/', 'https://inside.example/feed.xml', `${PUB}/u/nobody`, 'ftp://x.example/a.xml', 'words', 'https://u:p@x.example/', 'mailto:a@b.c', 'x'.repeat(2045)]) expect((await s.me.post({ action: 'follow', channel: tech, url })).status, url).toBe(400)
  expect((await s.me.post({ action: 'follow', channel: 'notifications', url: FEED })).status).toBe(404)
  expect((await s.me.get({ action: 'follow', channel: 'notifications' })).body).toEqual({ items: [] })
})

test('unfollow: out of one channel, out of the last one, out of People', async () => {
  const s = await setup()
  const tech = (await s.me.post({ action: 'channels', name: 'Tech' })).body.uid, news = (await s.me.post({ action: 'channels', name: 'News' })).body.uid, bob = `${PUB}/u/${s.bob.handle}`
  for (const channel of [tech, news]) for (const url of [FEED, bob]) await s.me.post({ action: 'follow', channel, url })
  const where = () => s.store.channels(s.ann.id).follows.map((f) => [f.kind, f.channels.map((c) => ({ [tech]: 'tech', [news]: 'news' })[c] ?? c).sort().join('+')])
  expect(where().sort()).toEqual([['feed', 'news+tech'], ['person', 'news+people+tech']])
  await s.me.post({ action: 'unfollow', channel: tech, url: FEED })
  await s.me.post({ action: 'unfollow', channel: tech, url: bob })
  expect(where().sort()).toEqual([['feed', 'news'], ['person', 'news+people']])
  expect((await s.me.post({ action: 'unfollow', channel: tech, url: FEED })).status).toBe(400) // not in there
  await s.me.post({ action: 'unfollow', channel: news, url: FEED })
  await s.me.post({ action: 'unfollow', channel: news, url: bob })
  expect(where()).toEqual([['person', 'people']])
  await s.me.post({ action: 'follow', channel: tech, url: bob })
  await s.me.post({ action: 'unfollow', channel: 'people', url: bob })
  expect(where()).toEqual([])
})

test('search finds feeds and members by address, and never posts', async () => {
  const s = await setup()
  const urls = async (query: string) => { const r = await s.me.post({ action: 'search', query }); return [r.status, r.body.results?.map((x: { url: string }) => x.url)] }
  expect(await urls('many.example')).toEqual([200, [`${SITE}one.xml`, `${SITE}two.xml`]])
  expect(await urls(FEED)).toEqual([200, [FEED]])
  for (const at of [`${PUB}/u/${s.bob.handle}`, `${PUB}/u/${s.bob.handle}/`, `${PUB.replace('https://', '')}/u/${s.bob.handle}`, `${PUB}/u/${s.bob.handle}/feed.xml`, `${PUB}/users/${s.bob.handle}/feed.xml`]) expect(await urls(at), at).toEqual([200, [`${PUB}/u/${s.bob.handle}`]])
  for (const q of ['https://inside.example/feed.xml', 'two words', 'ftp://x.example/', '', `${PUB}/u/nobody`, 'https://u:p@x.example/', 'a@b.c', 'mailto:a@b.c', 'x'.repeat(2045)]) expect(await urls(q), q).toEqual([200, []])
  expect((await s.me.post({ action: 'search', query: 'x', channel: 'feeds' })).status).toBe(400)
  for (const action of ['mute', 'unmute', 'block', 'preview', 'whatever']) expect((await s.me.post({ action, url: FEED, channel: 'global' })).status, action).toBe(400)
  expect((await s.me.get({ action: 'mute', channel: 'global' })).status).toBe(400)
})

test('what a post says of itself', async () => {
  const s = await setup()
  await s.me.post({ action: 'follow', channel: 'feeds', url: FEED })
  const post = await s.write(s.bob, 'Look *here* #garden', { title: 'A title' })
  await s.me.post({ action: 'follow', channel: 'people', url: `${PUB}/u/${s.bob.handle}` })
  const [entry] = (await s.me.get({ action: 'timeline', channel: 'people' })).body.items
  expect(entry).toMatchObject({
    type: 'entry', _id: post, url: `${PUB}/post/${post}`, name: 'A title', category: ['garden'],
    content: { text: expect.stringContaining('Look here'), html: expect.stringContaining('<em>here</em>') }, author: { type: 'card', name: s.bob.displayName, url: `${PUB}/u/${s.bob.handle}` },
  })
  expect(Object.keys(entry)).not.toContain('photo')
})

test('People takes only people, and a person can stand in Feeds too', async () => {
  const s = await setup(), bob = `${PUB}/u/${s.bob.handle}`, tech = (await s.me.post({ action: 'channels', name: 'Tech' })).body.uid
  const where = () => s.store.channels(s.ann.id).follows.map((f) => f.channels.map((c) => (c === tech ? 'tech' : c)).sort().join('+')).sort()
  expect((await s.me.post({ action: 'follow', channel: 'people', url: FEED })).status).toBe(400)
  expect(where()).toEqual([]) // nothing was followed on the way
  await s.me.post({ action: 'follow', channel: tech, url: FEED })
  expect((await s.me.post({ action: 'follow', method: 'update', channel: 'people', url: FEED })).status).toBe(400)
  expect(where()).toEqual(['tech'])
  await s.me.post({ action: 'follow', channel: 'feeds', url: bob })
  expect(where()).toEqual(['feeds+people', 'tech'])
  await s.me.post({ action: 'follow', method: 'update', channel: 'people', url: bob })
  expect(where()).toEqual(['people', 'tech'])
})

test('an old name of a member still finds them, also to unfollow', async () => {
  const s = await setup(), old = `${PUB}/u/${s.bob.handle}`
  await s.me.post({ action: 'follow', channel: 'people', url: old })
  await s.service.updateUserProfile(s.bob.id, { handle: 'bobby' })
  expect((await s.me.get({ action: 'follow', channel: 'people' })).body.items[0].url).toBe(`${PUB}/u/bobby`)
  expect((await s.me.post({ action: 'unfollow', channel: 'people', url: old })).status).toBe(200)
  expect(s.store.channels(s.ann.id).follows).toEqual([])
  await s.me.post({ action: 'follow', channel: 'feeds', url: FEED })
  expect((await s.me.post({ action: 'unfollow', channel: 'feeds', url: FEED.replace('a.example', 'A.example') })).status).toBe(200)
})

test('what a repost is about comes along, and what an answer answers', async () => {
  const s = await setup()
  await s.me.post({ action: 'follow', channel: 'people', url: `${PUB}/u/${s.bob.handle}` })
  const mine = await s.write(s.ann, 'Words of Ann'), at = `${PUB}/post/${mine}`
  const r = await s.app.request('/acts', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://web.test', cookie: s.bob.cookie, 'x-forwarded-for': uniqueIp() }, body: JSON.stringify({ does: 'repost', post: mine }) })
  expect(r.status, await r.clone().text()).toBeLessThan(300)
  const [entry] = (await s.me.get({ action: 'timeline', channel: 'people' })).body.items
  expect(entry).toMatchObject({ 'repost-of': [at], refs: { [at]: { type: 'entry', url: at, content: { text: 'Words of Ann' }, author: { type: 'card', name: s.ann.displayName } } } })
  // Monocle looks a quoted post up by the address itself, not by a list of them.
  await s.write(s.bob, 'So true', { quote: mine })
  expect((await s.me.get({ action: 'timeline', channel: 'people' })).body.items[0]).toMatchObject({ 'quotation-of': at, refs: { [at]: { content: { text: 'Words of Ann' } } }, content: { text: expect.stringContaining('So true') } })
  // Gone: its address stays, its words do not.
  await s.service.deletePost(mine, { kind: 'author' })
  for (const i of (await s.me.get({ action: 'timeline', channel: 'people' })).body.items) expect(JSON.stringify(i)).not.toContain('Words of Ann')
  const again = await s.write(s.ann, 'Words of Ann'), there = `${PUB}/post/${again}`
  await s.write(s.bob, 'An answer', { inReplyTo: again })
  const [note] = (await s.me.get({ action: 'timeline', channel: 'notifications' })).body.items
  expect(note).toMatchObject({ 'in-reply-to': [there], refs: { [there]: { content: { text: 'Words of Ann' } } } })
})

test('an answer from another site comes cleaned, with its HTML as HTML', async () => {
  const s = await setup(), mine = await s.write(s.ann, 'Seen anywhere?'), now = new Date().toISOString()
  const put = s.repo.raw.prepare(`INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state) VALUES (?, ?, 'https://s.example/' || ?, 'https://s.example/' || ?, 's.example', ?, 'Paul', 'https://s.example/paul', ?, ?, ?, 'shown')`)
  put.run('w1', mine, 1, 1, 'reply', '<p>Seen <a href="https://m.example/">here</a> &amp; there</p><script>alert(1)</script><a onclick="x()" aria-hidden="true"></a>', now, now)
  const [entry] = (await s.me.get({ action: 'timeline', channel: 'notifications' })).body.items
  expect(entry.content.text.trim()).toBe('Seen here & there')
  expect(entry.content.html).toContain('<p>Seen <a href="https://m.example/"')
  expect(entry.content.html).not.toMatch(/script|onclick/)
})

test('an RSVP without words says what it answers', async () => {
  const s = await setup(), walk = await s.write(s.ann, 'Come along', { title: 'A walk', event: { start: '2030-05-01T10:00', end: null, zone: null, place: 'The quay' } })
  await s.me.post({ action: 'follow', channel: 'people', url: `${PUB}/u/${s.bob.handle}` })
  const r = await s.app.request('/acts', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://web.test', cookie: s.bob.cookie, 'x-forwarded-for': uniqueIp() }, body: JSON.stringify({ does: 'rsvp', post: walk, answer: 'maybe' }) })
  expect(r.status, await r.clone().text()).toBe(201)
  const [entry] = (await s.me.get({ action: 'timeline', channel: 'people' })).body.items
  expect(entry).toMatchObject({ rsvp: 'maybe', 'in-reply-to': [`${PUB}/post/${walk}`], content: { text: 'Might go' } })
})

test('a feed that waits for an admin says so', async () => {
  const s = await setup()
  await s.me.post({ action: 'follow', channel: 'feeds', url: FEED })
  s.repo.raw.prepare(`UPDATE source_subscriptions_v2 SET state = 'pending'`).run()
  expect((await s.me.get({ action: 'follow', channel: 'feeds' })).body.items[0].name).toBe('a.example (waits for an admin)')
})

test('what a search found is not read once more to follow it', async () => {
  const s = await setup()
  await s.me.post({ action: 'search', query: SITE })
  expect((await s.me.post({ action: 'follow', channel: 'feeds', url: `${SITE}one.xml` })).body.url).toBe(`${SITE}one.xml`)
  expect(s.check).toHaveBeenCalledTimes(1)
  await s.me.post({ action: 'follow', channel: 'feeds', url: FEED })
  expect(s.check).toHaveBeenCalledTimes(2)
})
