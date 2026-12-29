import { test, expect, vi } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createStreamSource } from '../src/logical/runtime.ts'
import { mountPublicFirehoseRoute } from '../src/api/logical-routes.ts'
import type { LogicalThreadEnvelope } from '../src/logical/types.ts'
import type { PublicResponse, ReadResponse, ResponseLine } from '../src/webmentions/store.ts'
import { asLogicalThread } from '../../web/src/lib/logical-types.ts'
import { siteOf, webUrl } from '../src/webmentions/rules.ts'
import { Hono } from 'hono'
import { makeTestApp, PUB } from './approval-helper.ts'

const T = '2026-12-29T00:00:00.000Z'
const at = (min: number) => new Date(Date.parse(T) + min * 60_000).toISOString()
const P = (n: number | string) => `https://a.example/${n}`
const OWN = 'https://a.example/feed' // the feed of the site all P() are on
const NONE = { replies: [], lines: [] }
type Thread = LogicalThreadEnvelope & { responses: { replies: PublicResponse[]; lines: ResponseLine[] }; webmentionEndpoint: string | null; answering: { authorName: string; site: string; page: string } | null }

// `lands`: the address that answers, when `url` only sends on to it.
async function readFeed(t: Awaited<ReturnType<typeof makeTestApp>>, name: string, url: string, body: string, lands?: string): Promise<void> {
  t.repo.raw.prepare(
    `INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at)
     VALUES (?, ?, ?, 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`,
  ).run(name, url, url.endsWith('/users/rss.xml') ? 'aggregate' : 'single_publisher', T)
  const fetchFn = (async (at: string | URL) => (lands && String(at) === url ? new Response(null, { status: 302, headers: { location: lands } }) : new Response(body))) as unknown as typeof fetch
  const engine = createAcquisition({ db: t.db, fetchFn, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => T })
  await engine.acquireSource(name, { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: t.store, now: () => T })
}

async function setup(over: Parameters<typeof makeTestApp>[0] = {}) {
  const t = await makeTestApp(over)
  const raw = t.repo.raw
  const wm = t.webmentions
  const person = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`)
    const { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, T)
    return { ...user, cookie }
  }
  const ann = await person('ann')
  const post = (content: string, replyToId: string | null = null, min = 0): string =>
    t.store.createLocalPost({ author: { ...ann, kind: 'local', feedUrl: null, createdAt: T, authUserId: null }, content, replyToId, now: at(min), publicUrl: PUB }).id
  const root = post('root')
  // One response, shown unless told otherwise. Returns its id.
  const response = (page: string, state = 'shown', read: Partial<ReadResponse> = {}, postId = root): string => {
    wm.apply({ postId, source: page, read: { kind: 'reply', page, site: siteOf(page), authorName: 'Al', authorUrl: 'https://a.example/al', content: '<p>one</p>', publishedAt: T, ...read }, now: T })
    raw.prepare(`UPDATE webmentions SET state = ? WHERE post_id = ? AND page = ?`).run(state, postId, page)
    return raw.prepare(`SELECT id FROM webmentions WHERE post_id = ? AND page = ?`).pluck().get(postId, page) as string
  }
  const setState = (id: string, state: string) => raw.prepare(`UPDATE webmentions SET state = ? WHERE id = ?`).run(state, id)
  const get = async (id: string) => {
    const res = await t.app.request(`/post/${id}/thread`)
    return { status: res.status, body: (await res.json()) as Thread }
  }
  const addressOf = async (id: string) => {
    const { body } = await get(id)
    return body.nodes.flatMap((n) => (n.kind === 'item' && n.item.id === id ? [n.item] : []))[0].replyAddress
  }
  const reply = async (cookie: string, body: Record<string, unknown>) => {
    const res = await t.send('POST', '/posts', cookie, { content: 'answer', inReplyTo: root, ...body })
    return { status: res.status, body: (await res.json()) as { post: { id: string }; error?: string } }
  }
  const storedAddress = (id: string) => raw.prepare(`SELECT in_reply_to FROM posts WHERE id = ?`).pluck().get(id)
  // The items of one followed feed. Returns the id of each by its permalink.
  const ingest = (name: string, items: string, url = `https://${name}.test/feed`, lands?: string) =>
    readFeed(t, name, url, `<?xml version="1.0"?><rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>Blog</title>${items}</channel></rss>`, lands)
  const itemAt = (key: string) => raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE key = ?`).pluck().get(key) as string
  return { ...t, raw, wm, person, ann, post, root, response, setState, get, addressOf, reply, storedAddress, ingest, itemAt }
}
const item = (link: string, over: { guid?: string; to?: string; text?: string } = {}) =>
  `<item><guid isPermaLink="false">${over.guid ?? link}</guid>${link ? `<link>${link}</link>` : ''}<title>t</title><description>${over.text ?? 'd'}</description>${over.to ? `<source:inReplyTo>${over.to}</source:inReplyTo>` : ''}</item>`

test('the thread carries shown replies, oldest first, and nothing of waiting, hidden or emptied ones', async () => {
  const s = await setup()
  const two = s.response(P(2), 'shown', { publishedAt: at(-1), authorUrl: '' })
  const three = s.response(P(3), 'shown', { publishedAt: at(-2) })
  s.response(P('waits'), 'waiting')
  s.response(P('hides'), 'hidden')
  s.response(P('waits-like'), 'waiting', { kind: 'like' })
  const gone = s.response(P('gone'), 'hidden')
  s.wm.removed({ postId: s.root, source: P('gone') })
  s.setState(gone, 'shown') // even then
  const { status, body } = await s.get(s.root)
  expect(status).toBe(200)
  expect(body.deleted).toBe(false)
  expect(body.responses).toEqual({
    replies: [
      { id: three, postId: s.root, page: P(3), site: 'a.example', authorName: 'Al', authorUrl: 'https://a.example/al', content: '<p>one</p>', publishedAt: at(-2), answers: [] },
      { id: two, postId: s.root, page: P(2), site: 'a.example', authorName: 'Al', authorUrl: null, content: '<p>one</p>', publishedAt: at(-1), answers: [] },
    ],
    lines: [],
  })
  for (const word of ['waits', 'hides', 'gone']) expect(JSON.stringify(body)).not.toContain(P(word))
})

test('at most 200 replies, the oldest', async () => {
  const s = await setup()
  for (let i = 0; i < 203; i++) s.response(P(i), 'shown', { publishedAt: at(-i) })
  const { replies } = s.wm.forThread([s.root])
  expect(replies).toHaveLength(200)
  expect([replies[0].page, replies[199].page]).toEqual([P(202), P(3)])
})

test('the other kinds are lines: all counted, the newest 20 named, by the author or else the page', async () => {
  const s = await setup()
  const other = s.post('other')
  for (let i = 0; i < 23; i++) s.response(P(`l${i}`), 'shown', { kind: 'like', authorName: `n${i}`, authorUrl: i === 22 ? '' : `https://a.example/n${i}`, publishedAt: at(i - 30) })
  s.response(P('r'), 'shown', { kind: 'repost' })
  s.response(P('o'), 'shown', { kind: 'like' }, other)
  const { replies, lines } = s.wm.forThread([s.root, other])
  expect(replies).toEqual([])
  const of = (postId: string, kind: string) => lines.find((l) => l.postId === postId && l.kind === kind)!
  expect(lines).toHaveLength(3)
  expect(of(s.root, 'like').count).toBe(23)
  expect(of(s.root, 'like').senders).toHaveLength(20)
  expect(of(s.root, 'like').senders.slice(0, 2)).toEqual([{ name: 'n22', url: P('l22') }, { name: 'n21', url: 'https://a.example/n21' }])
  expect(of(s.root, 'repost')).toMatchObject({ count: 1 })
  // Whose address is on another host than the page: that host is named too.
  s.response(P('b'), 'shown', { kind: 'bookmark', authorUrl: 'https://bank.example/al' })
  s.response(P('m'), 'shown', { kind: 'mention', authorUrl: 'https://A.example./al' })
  expect(s.wm.forThread([s.root]).lines.filter((l) => /bookmark|mention/.test(l.kind)).flatMap((l) => l.senders)).toEqual(expect.arrayContaining([
    { name: 'Al', url: 'https://bank.example/al', site: 'a.example' }, { name: 'Al', url: 'https://A.example./al' }]))
  expect(of(other, 'like').count).toBe(1)
  expect(s.wm.forThread([other]).lines).toHaveLength(1)
})

test('left out when the feed copy is in this conversation or hidden by an admin; kept when it is elsewhere', async () => {
  const s = await setup()
  await s.ingest('blog', item(P('here'), { to: `${PUB}/post/${s.root}` }) + item(P('elsewhere')), OWN)
  // Another spelling of the same address still names the feed's item.
  s.response(webUrl('https://A.example/here#top')!.href) // as the worker stores it
  const kept = s.response(P('elsewhere'))
  s.response(P('elsewhere-like'), 'shown', { kind: 'like' })
  const pages = async () => (await s.get(s.root)).body.responses.replies.map((r) => r.page)
  expect((await s.get(s.root)).body.nodes.map((n) => (n.kind === 'item' ? n.item.id : n.kind))).toContain(s.itemAt(P('here')))
  expect(await pages()).toEqual([P('elsewhere')])

  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id IN (?, ?)`).run(T, s.itemAt(P('here')), s.itemAt(P('elsewhere')))
  expect(await pages()).toEqual([])
  expect((await s.reply(s.ann.cookie, { answers: kept })).status).toBe(404)
})

test('a line does not name the site for a www. alone', async () => {
  const s = await setup()
  s.response('https://jane.example/1', 'shown', { kind: 'like', authorUrl: 'https://www.jane.example/' })
  s.response('https://www.jane.example/2', 'shown', { kind: 'like', authorUrl: 'https://jane.example/' })
  expect((await s.get(s.root)).body.responses.lines[0].senders.map((x) => x.site)).toEqual([undefined, undefined])
})

const SPELLINGS = ['https://a.example/x?q=1', 'http://a.example/x?q=1', 'https://www.a.example/x?q=1', 'http://www.a.example/x?q=1']
test.each(SPELLINGS)('a feed copy at %s stands for the page under http, https, with www. or without', async (link) => {
  const s = await setup()
  await s.ingest('blog', item(link, { to: `${PUB}/post/${s.root}` }), OWN)
  for (const page of SPELLINGS) s.response(page)
  s.response('https://a.example/x')
  s.response('https://b.a.example/x?q=1')
  expect((await s.get(s.root)).body.responses.replies.map((r) => r.page)).toEqual(['https://a.example/x', 'https://b.a.example/x?q=1'])
})

// What the member, the admin, the badge and the page say of the one response there is.
async function seen(s: Awaited<ReturnType<typeof setup>>, state: 'waiting' | 'shown' = 'waiting') {
  const lists = [s.ann.id, null].map((owner) => s.wm.list(owner, { state, limit: 10 }).items.length)
  return [...lists, s.wm.countWaiting(s.ann.id), (await s.get(s.root)).body.responses.replies.length]
}

test.each(['first', 'second'])('a copy from another site keeps no response away, stored %s, nor when an admin hides it', async (when) => {
  const s = await setup()
  const id = when === 'first' ? null : s.response(P('x'), 'waiting')
  // A forgery, or a planet: nobody can tell.
  await s.ingest('evil', item(P('x'), { to: `${PUB}/post/${s.root}`, text: 'forged' }))
  const response = id ?? s.response(P('x'), 'waiting')
  for (const hidden of [null, T]) {
    s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(hidden, s.itemAt(P('x')))
    s.setState(response, 'waiting')
    expect([hidden, await seen(s)]).toEqual([hidden, [1, 1, 1, 0]])
    s.setState(response, 'shown')
    expect([hidden, await seen(s, 'shown')]).toEqual([hidden, [1, 1, 0, 1]])
  }
  expect((await s.reply(s.ann.cookie, { answers: response })).status).toBe(201)

})

// Both copies join one item, and only one of them is seen.
test.each([
  ['forged', 'genuine', 'single_publisher'], ['genuine', 'forged', 'single_publisher'],
  ['forged', 'genuine', 'aggregate'], ['genuine', 'forged', 'aggregate'], // also before one person's feed elsewhere
])('%s, then %s (the genuine one from a %s feed): people see the genuine copy, and the response goes', async (first, second, mode) => {
  const s = await setup()
  s.response(P('x'))
  const urls: Record<string, string> = { forged: 'https://evil.test/feed', genuine: mode === 'aggregate' ? 'https://www.a.example/users/rss.xml' : 'https://www.a.example/feed' }
  for (const name of [first, second]) await s.ingest(name, item(P('x'), { to: `${PUB}/post/${s.root}`, text: name }), urls[name])
  const id = s.itemAt(P('x'))
  expect(s.raw.prepare(`SELECT count(*) FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND logical_item_id = ?`).pluck().get(id)).toBe(2)
  const govern = (name: string, to: string) => s.raw.prepare(`UPDATE remote_sources_v2 SET governance = ? WHERE id = ?`).run(to, name)
  const hide = (at: string | null) => s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(at, id)
  const looked = async (): Promise<unknown> => {
    const copy = s.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] }))?.content ?? null
    const left = await seen(s, 'shown')
    hide(T)
    const hidden = await seen(s, 'shown')
    hide(null)
    expect(hidden).toEqual(left)
    return [copy, left[0], left[3]]
  }
  expect(await looked()).toEqual(['genuine', 0, 0])
  // The stored choice is renewed some time after a block; what is shown changes at once.
  govern('forged', 'blocked')
  expect(await looked()).toEqual(['genuine', 0, 0])
  govern('forged', 'allowed')
  govern('genuine', 'blocked')
  // Nobody's words stand in for a blocked site's. The response is a matter of its own, unless
  // an admin hid the post.
  expect(s.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] }))).toBeUndefined()
  expect(await seen(s, 'shown')).toEqual([1, 1, 0, 1])
  hide(T)
  expect(await seen(s, 'shown')).toEqual([0, 0, 0, 0])
  hide(null)
  govern('genuine', 'allowed')
  s.raw.prepare(`UPDATE logical_items_v2 SET selected_delivery_id = NULL`).run()
  const [copy, left] = await looked() as [string, number]
  expect(left).toBe(copy === 'forged' ? 1 : 0)
})

test('a genuine copy that an admin hid stays away also once its feed is blocked', async () => {
  const s = await setup()
  await s.ingest('blog', item(P('x'), { to: `${PUB}/post/${s.root}` }), OWN)
  s.response(P('x'))
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ?`).run(T)
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked'`).run()
  s.raw.prepare(`UPDATE logical_items_v2 SET selected_delivery_id = NULL`).run() // as the block leaves it
  expect(await seen(s, 'shown')).toEqual([0, 0, 0, 0])
})

test('what waits beside a copy from another site takes a place, and an allow shows it', async () => {
  const s = await setup()
  const pages = Array.from({ length: 11 }, (_, i) => P(i))
  await s.ingest('evil', pages.map((p) => item(p, { to: `${PUB}/post/${s.root}` })).join(''))
  for (const page of pages) s.wm.apply({ postId: s.root, source: page, read: { kind: 'reply', page, site: 'a.example', authorName: 'Al', authorUrl: '', content: 'x', publishedAt: T }, now: T })
  expect(s.wm.countWaiting(s.ann.id)).toBe(10)
  s.wm.addSiteRule(s.ann.id, s.ann.id, { action: 'allow', site: 'a.example', now: T })
  expect(s.wm.countWaiting(s.ann.id)).toBe(0)
})

test('a copy whose author feed was verified counts, whatever its address', async () => {
  const s = await setup()
  await s.ingest('writer', item(P('x'), { to: `${PUB}/post/${s.root}` }))
  s.response(P('x'))
  expect(await seen(s, 'shown')).toEqual([1, 1, 0, 1])
  s.raw.prepare(`UPDATE publisher_claims_v2 SET evidence_level = 'verified_origin' WHERE source_id = 'writer'`).run()
  expect(await seen(s, 'shown')).toEqual([0, 0, 0, 0])
})

test('a feed address of the site that sends on to another does not speak for it; a forgotten fetch changes nothing', async () => {
  for (const [lands, left] of [['https://evil.test/feed', 1], ['https://www.a.example/rss', 0], [undefined, 0]] as const) {
    const s = await setup()
    await s.ingest('blog', item(P('x'), { to: `${PUB}/post/${s.root}` }), OWN, lands)
    s.response(P('x'))
    expect([lands, await seen(s, 'shown')]).toEqual([lands, [left, left, 0, left]])
    // Fetches are forgotten after some days, but for the one a post came with.
    s.raw.prepare(`UPDATE observation_versions_v2 SET last_seen_run_id = 'forgotten'`).run()
    expect([lands, await seen(s, 'shown')]).toEqual([lands, [left, left, 0, left]])
  }
  // Later it sends on.
  const s = await setup()
  const it = item(P('x'), { to: `${PUB}/post/${s.root}` })
  await s.ingest('blog', it, OWN)
  s.response(P('x'))
  await s.ingest('blog', it, OWN, 'https://evil.test/feed')
  expect(await seen(s, 'shown')).toEqual([1, 1, 0, 1])
})

test('two RSC sites that follow each other show an answer once', async () => {
  const s = await setup()
  const far = await makeTestApp({ publicUrl: 'https://far.example' })
  const cookie = await far.register('far@x.test')
  far.repo.people.stampApproved((await far.me(cookie)).user.id, T)
  const everybody = async (t: Pick<typeof far, 'app'>) => (await t.app.request('/users/rss.xml')).text()
  await readFeed(far, 'here', `${PUB}/users/rss.xml`, await everybody(s))
  const inReplyTo = far.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE key = ?`).pluck().get(`${PUB}/post/${s.root}`) as string
  const { post } = (await (await far.send('POST', '/posts', cookie, { content: 'from far', inReplyTo })).json()) as { post: { id: string } }
  const page = `https://far.example/post/${post.id}`
  s.response(page)
  expect(await seen(s, 'shown')).toEqual([1, 1, 0, 1])
  await readFeed(s, 'far', 'https://far.example/users/rss.xml', await everybody(far))
  expect((await s.get(s.root)).body.nodes).toHaveLength(2)
  expect(await seen(s, 'shown')).toEqual([0, 0, 0, 0])
})

test('a post removed by its own site does not come back as a response; another site cannot remove it so', async () => {
  const s = await setup()
  const text = 'This post was removed by its author.'
  await s.ingest('blog', item(P('elsewhere')))
  await s.ingest('own', item(P('removed')), 'https://www.a.example/feed')
  s.response(P('elsewhere'))
  s.response(P('removed'))
  const pages = async () => (await s.get(s.root)).body.responses.replies.map((r) => r.page)
  await s.ingest('blog', item(P('elsewhere'), { text }))
  expect(await pages()).toEqual([P('elsewhere'), P('removed')])
  await s.ingest('own', item(P('removed'), { text }), 'https://www.a.example/feed')
  expect(await pages()).toEqual([P('elsewhere')])
})

test('a blocked feed takes no response away: only hidden items count', async () => {
  const s = await setup()
  await s.ingest('blog', item(P('here'), { to: `${PUB}/post/${s.root}` }), OWN)
  s.response(P('here'))
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked'`).run()
  expect((await s.get(s.root)).body.responses.replies.map((r) => r.page)).toEqual([P('here')])
})

test('a member answers a shown response: stored under its page, listed with it while it is shown', async () => {
  const s = await setup()
  const r = s.response(P(1))
  s.response(P(2))
  const plain = await s.reply(s.ann.cookie, {})
  const { status, body } = await s.reply(s.ann.cookie, { answers: r })
  expect(status).toBe(201)
  expect(s.storedAddress(body.post.id)).toBe(P(1))
  expect((await s.get(s.root)).body.responses.replies.map((x) => x.answers)).toEqual([[body.post.id], []])
  expect(await s.addressOf(plain.body.post.id)).toBe(`${PUB}/post/${s.root}`)

  // An edit keeps the address, and so does a response that is hidden or gone.
  await s.send('PATCH', `/posts/${body.post.id}`, s.ann.cookie, { content: 'edited' })
  s.setState(r, 'hidden')
  expect((await s.get(s.root)).body.responses.replies.map((x) => x.answers)).toEqual([[]])
  expect(await s.addressOf(body.post.id)).toBe(P(1))
  s.wm.removed({ postId: s.root, source: P(1) })
  expect(await s.addressOf(body.post.id)).toBe(P(1))

  // To feeds it answers the RSC post, also once that is deleted.
  const feed = async () => (await s.app.request(`/users/${s.ann.handle}/feed.xml`)).text()
  const parent = `<source:inReplyTo>${PUB}/post/${s.root}</source:inReplyTo>`
  expect((await feed()).split(parent)).toHaveLength(3)
  expect(await feed()).not.toContain(P(1))
  await s.send('DELETE', `/posts/${s.root}`, s.ann.cookie)
  expect((await feed()).split(parent)).toHaveLength(3)
  expect(await feed()).not.toContain(P(1))
  expect(await s.addressOf(body.post.id)).toBe(P(1))
})

test('the thread of an answer names the response it answers, while that is shown', async () => {
  const s = await setup()
  const r = s.response(P(1))
  const answering = async (id: string) => (await s.get(id)).body.answering
  const answer = (await s.reply(s.ann.cookie, { answers: r })).body.post.id
  const below = s.post('below', answer)
  const jane = { authorName: 'Al', site: 'a.example', page: P(1) }
  expect(await answering(answer)).toEqual(jane)
  // Only for the viewed post, and not for an ordinary reply.
  expect(await answering(s.root)).toBeNull()
  expect(await answering(below)).toBeNull()
  expect(await answering((await s.reply(s.ann.cookie, {})).body.post.id)).toBeNull()

  for (const state of ['hidden', 'waiting']) {
    s.setState(r, state)
    expect([state, await answering(answer)]).toEqual([state, null])
  }
  s.setState(r, 'shown')
  expect(await answering(answer)).toEqual(jane)

  // An admin hides its feed copy: that hides both.
  await s.ingest('blog', item(P(1), { to: `${PUB}/post/${s.root}` }), OWN)
  expect(await answering(answer)).toEqual(jane)
  const hide = (at: string | null) => s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(at, s.itemAt(P(1)))
  hide(T)
  expect(await answering(answer)).toBeNull()
  hide(null)

  s.wm.removed({ postId: s.root, source: P(1) })
  expect(await answering(answer)).toBeNull()
})

test('only a shown response to that very post can be answered', async () => {
  const s = await setup()
  const other = s.post('other')
  const shown = s.response(P(1))
  for (const [answers, status] of [
    [s.response(P('w'), 'waiting'), 404], [s.response(P('h'), 'hidden'), 404], [s.response(P('o'), 'shown', {}, other), 404],
    ['no-such-id', 404], ['', 400], [7, 400],
  ] as const) {
    const r = await s.reply(s.ann.cookie, { answers })
    expect([answers, r.status]).toEqual([answers, status])
    expect(JSON.stringify(r.body)).not.toContain('a.example')
  }
  expect((await s.reply(s.ann.cookie, { answers: shown, inReplyTo: undefined })).status).toBe(400)
  expect((await s.get(s.root)).body.nodes).toHaveLength(1)
})

test('the answer of someone waiting keeps the response, and is dropped if that is hidden by then', async () => {
  const s = await setup()
  const bob = await s.person('bob', false)
  const kept = s.response(P(1)), lost = s.response(P(2))
  expect((await s.reply(bob.cookie, { answers: kept })).status).toBe(202)
  expect((await s.reply(bob.cookie, { answers: lost })).status).toBe(202)
  expect((await s.reply(bob.cookie, {})).status).toBe(202)
  const held = s.repo.people.listHeld(bob.id)
  expect(held.map((h) => h.answers)).toEqual([kept, lost, null])
  expect(s.raw.prepare(`SELECT webmention_id FROM held_answers ORDER BY rowid`).pluck().all()).toEqual([kept, lost])
  s.setState(lost, 'hidden')
  const done = await s.service.approvePerson({ userId: bob.id, handle: bob.handle, displayName: bob.displayName, postIds: held.map((h) => h.id), profileUpdatedAt: null })
  expect(done).toEqual({ kind: 'approved', published: 2, dropped: 1 })
  const [first, ...more] = (await s.get(s.root)).body.responses.replies.flatMap((r) => r.answers)
  expect(more).toEqual([])
  expect(await s.addressOf(first)).toBe(P(1))
  expect(s.raw.prepare(`SELECT count(*) FROM held_answers`).pluck().get()).toBe(0)
})

test('the reply address: the parent\'s permalink, else the address cited, else nothing', async () => {
  const s = await setup()
  await s.ingest('blog', item('https://blog.test/p', { guid: 'tag:blog.test,1' }) + item('', { guid: 'opaque-1' }))
  // Apart, since one poll is worked off in no fixed order: this one's parent is there first.
  await s.ingest('blog', item('https://blog.test/r', { to: 'tag:blog.test,1' }) + item('https://blog.test/l', { to: `${PUB}/post/${s.root}` })
    + item('https://blog.test/far', { to: 'https://far.test/x' }) + item('https://blog.test/odd', { to: 'urn:x:1' }))
  const top = s.itemAt('https://blog.test/p')
  expect(await s.addressOf(s.post('to a remote post', top))).toBe('https://blog.test/p')
  expect(await s.addressOf(s.post('to one without an address', s.itemAt('opaque-1')))).toBeNull()
  expect(await s.addressOf(s.itemAt('https://blog.test/r'))).toBe('https://blog.test/p')
  expect(await s.addressOf(s.itemAt('https://blog.test/l'))).toBe(`${PUB}/post/${s.root}`)
  expect(await s.addressOf(s.itemAt('https://blog.test/far'))).toBe('https://far.test/x')
  expect(await s.addressOf(s.itemAt('https://blog.test/odd'))).toBeNull()
  expect(await s.addressOf(s.root)).toBeNull()
})

test('the reply address survives its parent\'s feed being blocked', async () => {
  const s = await setup()
  await s.ingest('blog', item('https://blog.test/p', { guid: 'tag:blog.test,1' }) + item('', { guid: 'opaque-1' }))
  const local = s.post('to a remote post', s.itemAt('https://blog.test/p'))
  const bare = s.post('to one without an address', s.itemAt('opaque-1'))
  const both = async () => [await s.addressOf(local), await s.addressOf(bare)]
  expect(await both()).toEqual(['https://blog.test/p', null])
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = 'blog'`).run()
  expect(await both()).toEqual(['https://blog.test/p', null])
})

test('a deleted post answers 410, with what hangs from it or empty; an unknown one 404', async () => {
  const s = await setup()
  const leaf = s.post('leaf', s.root)
  const parent = s.post('parent', s.root)
  const child = s.post('child', parent)
  for (const id of [leaf, parent]) await s.send('DELETE', `/posts/${id}`, s.ann.cookie)

  const gone = await s.get(leaf)
  expect(gone.status).toBe(410)
  expect(gone.body).toMatchObject({ requestedLogicalItemId: leaf, deleted: true, rootId: null, nodes: [], responses: NONE, webmentionEndpoint: null })
  expect(asLogicalThread(gone.body).nodes).toEqual([])

  s.response(P(1), 'shown', {}, child)
  const held = await s.get(parent)
  expect(held.status).toBe(410)
  expect(held.body).toMatchObject({ deleted: true, rootId: s.root, webmentionEndpoint: null })
  expect(asLogicalThread(held.body).nodes.map((n) => n.kind)).toEqual(['item', 'placeholder', 'item'])
  expect(held.body.responses.replies.map((r) => r.postId)).toEqual([child])

  // The conversation around it is not deleted.
  expect(await s.get(child)).toMatchObject({ status: 200, body: { deleted: false } })
  expect((await s.get('no-such-post')).status).toBe(404)
})

test('responses are listed for the viewed post and those below it, not for those above', async () => {
  const s = await setup()
  const reply = s.post('reply', s.root)
  const gap = s.post('gap', reply)
  const below = s.post('below', gap)
  s.response(P('root'))
  s.response(P('root-like'), 'shown', { kind: 'like' })
  s.response(P('reply'), 'shown', {}, reply)
  s.response(P('gap'), 'shown', {}, gap)
  s.response(P('below'), 'shown', {}, below)
  s.response(P('below-like'), 'shown', { kind: 'like' }, below)
  const listed = async (id: string) => {
    const { replies, lines } = (await s.get(id)).body.responses
    return [replies.map((r) => r.page).sort(), lines.map((l) => l.postId).sort()]
  }
  expect(await listed(s.root)).toEqual([[P('below'), P('gap'), P('reply'), P('root')], [s.root, below].sort()])
  expect(await listed(reply)).toEqual([[P('below'), P('gap'), P('reply')], [below]])
  expect(await listed(below)).toEqual([[P('below')], [below]])

  // Deleted: its own are gone; those below it still belong to it, and to what is above.
  await s.send('DELETE', `/posts/${gap}`, s.ann.cookie)
  expect(await listed(gap)).toEqual([[P('below')], [below]])
  expect(await listed(reply)).toEqual([[P('below'), P('reply')], [below]])
})

test('a feed copy above the viewed post still leaves the response out', async () => {
  const s = await setup()
  await s.ingest('blog', item(P('above'), { to: `${PUB}/post/${s.root}` }), OWN)
  const viewed = s.post('viewed', s.itemAt(P('above')))
  s.response(P('above'), 'shown', {}, viewed)
  s.response(P('only-here'), 'shown', {}, viewed)
  expect((await s.get(viewed)).body.responses.replies.map((r) => r.page)).toEqual([P('only-here')])
})

test('the endpoint is named only where a webmention is accepted', async () => {
  const s = await setup()
  const endpoint = async (id: string) => (await s.get(id)).body.webmentionEndpoint
  expect(await endpoint(s.root)).toBe(`${PUB}/webmention`)
  s.wm.setMode(s.ann.id, 'hold')
  expect(await endpoint(s.root)).toBe(`${PUB}/webmention`)
  const shown = s.response(P(1))
  s.wm.setMode(s.ann.id, 'off')
  expect(await endpoint(s.root)).toBeNull()
  expect((await s.get(s.root)).body.responses.replies.map((r) => r.id)).toEqual([shown]) // what is shown stays
  s.wm.setMode(s.ann.id, 'accept')
  s.wm.setSiteSettings(s.ann.id, { on: false, now: T })
  expect(await endpoint(s.root)).toBeNull()
  s.wm.setSiteSettings(s.ann.id, { on: true, now: T })

  await s.ingest('blog', item('https://blog.test/p'))
  expect(await endpoint(s.itemAt('https://blog.test/p'))).toBeNull()
  s.raw.prepare(`UPDATE posts SET local_only = 1 WHERE id = ?`).run(s.root) // a guest's
  expect(await endpoint(s.root)).toBeNull()
  s.raw.prepare(`UPDATE posts SET local_only = 0 WHERE id = ?`).run(s.root)
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.ann.id)
  expect(await endpoint(s.root)).toBeNull()

  const off = await setup({ webmentions: { publicUrl: null } })
  expect((await off.get(off.root)).body.webmentionEndpoint).toBeNull()
})

test('without a public URL no response is listed and none can be answered, though rows exist', async () => {
  const s = await setup({ webmentions: { publicUrl: null } })
  const shown = s.response(P(1))
  expect((await s.get(s.root)).body.responses).toEqual(NONE)
  expect((await s.reply(s.ann.cookie, { answers: shown })).status).toBe(404)
  expect((await s.get(s.root)).body.nodes).toHaveLength(1)
  expect((await s.reply(s.ann.cookie, {})).status).toBe(201)
})

test('the conversation is shown without responses when they cannot be read', async () => {
  const s = await setup()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.raw.exec(`DROP TABLE webmentions`)
  const { status, body } = await s.get(s.root)
  expect([status, body.nodes.length, body.responses, body.answering]).toEqual([200, 1, NONE, null])
  expect(log).toHaveBeenCalledOnce()
  log.mockRestore()
})

test('a response enters no timeline, feed, firehose, journal or count', async () => {
  const s = await setup()
  await s.reply(s.ann.cookie, {})
  const firehose = new Hono()
  mountPublicFirehoseRoute(firehose, { source: createStreamSource(s.db), bus: s.bus, feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false }, pollMs: 5, heartbeatMs: 20 })
  const start = s.store.snapshot((tx) => tx.journalCursor())
  s.post('live')
  // From before the last post on: its event, and whatever came after, up to the heartbeat.
  const stream = async () => {
    const reader = (await firehose.request('/firehose/stream', { headers: { 'Last-Event-ID': start } })).body!.getReader()
    let out = ''
    while (!/(^|\n):/.test(out)) out += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    return out.split('\n').filter((l) => !l.startsWith(':')).join('\n').trim()
  }
  const paths = ['/timeline', `/timeline?author=${s.ann.handle}`, '/timeline?origin=local', `/timeline?followed_by=${s.ann.handle}`, '/timeline?federated=true', `/post/${s.root}`, '/users/rss.xml', `/users/${s.ann.handle}/feed.xml`, `/users/${s.ann.handle}/feed.json`, `/post/${s.root}/comments.xml`]
  const outputs = async () => [
    ...await Promise.all(paths.map(async (p) => {
      const res = await s.app.request(p)
      expect([p, res.status]).toEqual([p, 200])
      // The channel's own time of writing is not an answer to anything.
      return (await res.text()).replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '')
    })),
    await stream(),
    JSON.stringify(s.raw.prepare(`SELECT * FROM logical_journal_v2`).all()),
    JSON.stringify((await s.get(s.root)).body.nodes),
  ]
  const before = await outputs()
  expect(before.join()).toContain('"directReplyCount":1')
  expect(before[paths.length]).toContain('live')
  const answered = s.response(P(1))
  s.response(P(2), 'shown', { kind: 'like' })
  s.response(P(3), 'waiting')
  expect((await s.get(s.root)).body.responses).toMatchObject({ replies: [{ page: P(1) }], lines: [{ kind: 'like' }] })
  expect(await outputs()).toEqual(before)

  // An answer is a post like any other; what it answers is named on the page alone.
  expect((await s.reply(s.ann.cookie, { content: 'to the response', answers: answered })).status).toBe(201)
  const after = await outputs()
  const wire = [...paths.flatMap((p, i) => (/xml|feed\.json/.test(p) ? [after[i]] : [])), after[paths.length], after[paths.length + 1]]
  expect(wire).toHaveLength(6)
  for (const out of wire.slice(0, 5)) expect(out).toContain('to the response')
  for (const out of wire) expect(out).not.toContain(P(1))
})

test('a response whose page is also a feed\'s item here does not wait; when the feed goes, it does', async () => {
  const s = await setup()
  const to = { to: `${PUB}/post/${s.root}` }
  const arrive = (n: number | string, postId = s.root) =>
    s.wm.apply({ postId, source: P(n), read: { kind: 'reply', page: P(n), site: 'a.example', authorName: 'Al', authorUrl: 'https://a.example/al', content: 'x', publishedAt: T }, now: T })
  const waiting = async () => {
    const pages = s.wm.list(s.ann.id, { state: 'waiting', limit: 100 }).items.map((i) => i.page).sort()
    const me = (await (await s.send('GET', '/me', s.ann.cookie)).json()) as { waitingResponses: number }
    expect([s.wm.countWaiting(s.ann.id), me.waitingResponses, s.wm.list(null, { state: 'waiting', limit: 100 }).items.length]).toEqual(Array(3).fill(pages.length))
    return pages
  }
  const numbers = Array.from({ length: 14 }, (_, i) => i)
  for (const i of numbers.slice(0, 5)) arrive(i) // these before the feed, the others after it
  expect(await waiting()).toHaveLength(5)
  await s.ingest('blog', numbers.map((i) => item(P(i), to)).join('') + item(P('elsewhere')), OWN)
  await s.ingest('blog', item(P('deep'), { to: P(3) })) // apart: its parent is there first
  for (const i of numbers.slice(5)) arrive(i)
  arrive('deep')
  expect(await waiting()).toEqual([])
  arrive('only-here')
  arrive('elsewhere')
  arrive(3, s.post('another')) // its copy is in the other conversation
  expect(await waiting()).toEqual([P(3), P('elsewhere'), P('only-here')])

  // Approve reaches only what is listed.
  const one = s.wm.list(s.ann.id, { state: 'waiting', limit: 100 }).items.find((i) => i.page === P('only-here'))!
  expect(s.wm.act(s.ann.id, s.ann.id, { id: one.id, action: 'approve', changedAt: one.changedAt, now: T })).toBe('ok')
  expect(s.raw.prepare(`SELECT state, count(*) AS n FROM webmentions GROUP BY state ORDER BY state`).all()).toEqual([{ state: 'shown', n: 3 }, { state: 'waiting', n: 15 }])
  expect(await waiting()).toEqual([])

  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked'`).run()
  expect(await waiting()).toHaveLength(15)
})

test('a response whose feed copy an admin hid is in no list, wherever that copy is', async () => {
  const s = await setup()
  await s.ingest('blog', item(P('elsewhere')), OWN)
  for (const state of ['waiting', 'shown', 'hidden'] as const) {
    s.setState(s.response(P('elsewhere')), state)
    const listed = () => s.wm.list(s.ann.id, { state, limit: 10 }).items.length
    const hide = (at: string | null) => s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(at, s.itemAt(P('elsewhere')))
    expect([state, listed()]).toEqual([state, 1])
    hide(T)
    expect([state, listed()]).toEqual([state, 0])
    hide(null)
  }
})

test('200 waiting responses of long conversations are counted in a moment', async () => {
  const s = await setup()
  // Each is one more answer below the last, the worst for walking up.
  await s.ingest('blog', Array.from({ length: 200 }, (_, i) => item(P(i))).join(''), OWN)
  const hang = s.raw.prepare(`UPDATE logical_items_v2 SET parent_state = 'resolved', parent_logical_item_id = ? WHERE id = ?`)
  for (let i = 0; i < 200; i++) hang.run(i ? s.itemAt(P(i - 1)) : s.root, s.itemAt(P(i)))
  // Straight into the table: one site may not have so many.
  const put = s.raw.prepare(`INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state)
    VALUES (@page, @root, @page, @page, 'a.example', 'reply', 'Al', '', 'x', @T, @T, 'waiting')`)
  for (let i = 0; i < 200; i++) put.run({ page: P(i), root: s.root, T })
  const start = performance.now()
  const n = s.wm.countWaiting(s.ann.id)
  const ms = performance.now() - start
  // Seen by feed as far down as the page shows it: 64 steps.
  expect(n).toBe(136)
  expect(ms).toBeLessThan(200)
})
