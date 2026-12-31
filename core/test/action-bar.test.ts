// Likes, reposts, bookmarks and quotes made here (plan 2026-12-31-action-bar): what is made, where it
// goes, and what the numbers tell.
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, expect, test, vi } from 'vitest'
import { mountPublicFirehoseRoute } from '../src/api/logical-routes.ts'
import { loadConfig } from '../src/config.ts'
import { createPush } from '../src/domain/push.ts'
import type { LocalPostEvent } from '../src/domain/bus.ts'
import { createLinkCardWorker } from '../src/link-cards/worker.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createStreamSource } from '../src/logical/runtime.ts'
import { browserOf } from '../src/networks/keys.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { createWebmentionWorker } from '../src/webmentions/worker.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

afterEach(() => { vi.useRealTimers() })

const BOB = 'https://bob.example/feed.xml', JANE = 'https://jane.example/feed.xml'
const LINK = 'https://bob.example/1'
interface Entry { link?: string; guid?: string; text?: string }
type Does = 'like' | 'repost' | 'bookmark'
type Numbers = { reposts: number; likes: number; mine: { repost: string | null; like: string | null; bookmark: string | null } | null }

async function setup() {
  let net: NetworkStore | undefined
  // The database comes with the app, which wants the store: handed on once it is there.
  const later = new Proxy({} as NetworkStore, { get: (_t, name) => { const v = Reflect.get(net!, name); return typeof v === 'function' ? v.bind(net) : v } })
  const t = await makeTestApp({ networks: { store: later, on: null } })
  net = new NetworkStore(t.repo.raw)
  const { raw } = t.repo
  const now = () => new Date().toISOString()
  const events: LocalPostEvent[] = []
  t.bus.onNewPost((e) => events.push(e))
  const member = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`)
    const { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, now())
    return { ...(await t.repo.getUser(user.id))!, cookie }
  }
  const ann = await member('ann')
  let minute = Date.now() - 3_600_000
  const read = async (url: string, ...entries: Entry[]) => {
    if (!raw.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(url)) {
      raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, now())
      raw.prepare(`INSERT INTO source_subscriptions_v2 (id, owner_id, source_id, state, created_at) VALUES (?, ?, ?, 'active', ?)`).run(url, ann.id, url, now())
    }
    const items = entries.map((e) => `<item>${e.link ? `<link>${e.link}</link>` : ''}<guid isPermaLink="false">${e.guid ?? e.link}</guid><description><![CDATA[${e.text ?? 'Words'}]]></description><pubDate>${new Date(minute += 1000).toUTCString()}</pubDate></item>`)
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>${new URL(url).host}</title>${items.join('')}</channel></rss>`
    await createAcquisition({ db: t.db, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml)) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
    drainReconciliation({ store: t.store, now })
    return entries.map((e) => raw.prepare(`SELECT ik.logical_item_id FROM deliveries_v2 d JOIN logical_identity_keys_v2 ik ON ik.kind = 'delivery' AND ik.key = d.id WHERE d.source_id = ? AND d.key = ?`).pluck().get(url, e.guid ?? e.link) as string)
  }
  const one = async (url: string, e: Entry) => (await read(url, e))[0]
  const item = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null }))
  const act = (who: { cookie: string }, does: Does, post: string) => t.send('POST', '/acts', who.cookie, { does, post })
  const made = async (who: { cookie: string }, does: Does, post: string) => {
    const res = await act(who, does, post)
    if (res.status !== 201) throw new Error(`${does}: ${res.status} ${await res.text()}`)
    return (await res.json() as { id: string }).id
  }
  const write = async (who: { cookie: string }, body: object) => {
    const res = await t.send('POST', '/posts', who.cookie, { content: 'Words of mine', ...body })
    if (res.status !== 201) throw new Error(`${res.status} ${await res.text()}`)
    return (await res.json() as { post: { id: string } }).post.id
  }
  const remove = async (who: { cookie: string }, id: string) => expect((await t.send('DELETE', `/posts/${id}`, who.cookie)).status).toBe(200)
  const numbers = async (posts: string[], cookie = '') => {
    const res = await t.send('POST', '/numbers', cookie, { posts })
    expect(res.status).toBe(200)
    return (await res.json() as { numbers: Record<string, Numbers> }).numbers
  }
  const likes = async (id: string) => (await numbers([id]))[id]?.likes
  const hide = (id: string, at: string | null = now()) => raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(at, id)
  const govern = (url: string, to: string) => raw.prepare(`UPDATE remote_sources_v2 SET governance = ? WHERE id = ?`).run(to, url)
  const feed = async (path: string) => (await t.app.request(path)).text()
  const mention = (postId: string, page: string, kind: 'like' | 'repost' = 'like', state = 'shown') => {
    t.webmentions.apply({ postId, source: page, read: { kind, page, site: new URL(page).hostname, authorName: 'Jane', authorUrl: '', content: '', publishedAt: now() }, now: now() })
    raw.prepare(`UPDATE webmentions SET state = ? WHERE page = ?`).run(state, page)
  }
  return { ...t, raw, net, events, member, ann, read, one, item, act, made, write, remove, numbers, likes, hide, govern, feed, mention }
}
const liked = (url: string) => `<p>Liked <a class="u-like-of" href="${url}">${url}</a></p>`

// ---- making them ----------------------------------------------------------------------

test('a like, repost and bookmark are posts of the member\'s own, with the address the post has', async () => {
  const s = await setup()
  const far = await s.one(BOB, { link: `${LINK}#two`, text: 'Far' }), near = await s.write(s.ann, {})
  for (const does of ['like', 'repost', 'bookmark'] as const) {
    const id = await s.made(s.ann, does, far)
    expect(s.item(id)).toMatchObject({ origin: 'local', content: '', title: null, titleIsText: false, postKind: does, permalink: `${PUB}/post/${id}`, linkCard: null, parentLogicalItemId: null, inReplyToRef: null, selectedAuthor: { id: s.ann.id }, act: { does, url: `${LINK}#two`, words: false, gone: false, item: { id: far, text: 'Far' } } })
  }
  // One's own post too.
  expect(s.item(await s.made(s.ann, 'like', near))).toMatchObject({ act: { url: `${PUB}/post/${near}`, item: { id: near, person: true } } })
})

test('who may not: no session, a guest, somebody who waits; and no guest is made', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {}), users = () => s.raw.prepare('SELECT count(*) FROM user').pluck().get()
  const eve = await s.member('eve', false), guest = await s.guest(), before = users()
  expect((await s.act({ cookie: '' }, 'like', post)).status).toBe(401)
  expect(users()).toBe(before)
  for (const [cookie, code] of [[guest, 'guest'], [eve.cookie, 'waiting']] as const) {
    for (const res of [await s.act({ cookie }, 'like', post), await s.send('POST', '/posts', cookie, { content: 'x', quote: post })]) {
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: expect.any(String), code })
    }
  }
  // Core itself refuses, whoever asks it; and nothing of it waits for approval.
  expect(await s.service.submitPost(eve, { content: 'x', does: { does: 'quote', about: LINK } })).toEqual({ kind: 'waiting' })
  expect(s.raw.prepare('SELECT count(*) FROM held_posts').pluck().get()).toBe(0)
  // With approval off a guest is seen by all, and still is a guest.
  await s.repo.setSetting('approval', 'off')
  expect(await (await s.act({ cookie: guest }, 'like', post)).json()).toMatchObject({ code: 'guest' })
  expect((await s.act(eve, 'like', post)).status).toBe(201)
  // As with a post: whoever could publish then needs no approval later.
  await s.repo.setSetting('approval', 'on')
  expect((await s.act(eve, 'repost', post)).status).toBe(201)
  expect(await s.likes(post)).toBe(1)
})

test('a bad body', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {})
  for (const body of [{}, { does: 'quote', post }, { does: 'like' }, { does: 'like', post: 5 }, { does: 'like', post: 'x'.repeat(65) }, []]) {
    expect((await s.send('POST', '/acts', s.ann.cookie, body)).status, JSON.stringify(body)).toBe(400)
  }
})

test('a post that is hidden, blocked, gone, unknown or without an address cannot be acted on, and has no numbers', async () => {
  const s = await setup()
  const [hidden, bare] = await s.read(BOB, { link: LINK }, { guid: 'no-address' })
  const blocked = await s.one(JANE, { link: 'https://jane.example/1' }), deleted = await s.write(s.ann, {})
  s.hide(hidden)
  s.govern(JANE, 'blocked')
  await s.remove(s.ann, deleted)
  for (const id of [hidden, bare, blocked, deleted, 'nothing']) {
    const res = await s.act(s.ann, 'like', id)
    expect([res.status, await res.json()]).toEqual([404, { error: 'unknown post' }])
    expect((await s.send('POST', '/posts', s.ann.cookie, { content: 'x', quote: id })).status).toBe(404)
    expect(await s.numbers([id], s.ann.cookie)).toEqual({})
  }
  // A visible entry that only links to a hidden post is no way around it.
  s.govern(JANE, 'allowed')
  const link = await s.one(JANE, { link: LINK, guid: 'link', text: 'Look' })
  expect(s.item(link)).toBeDefined()
  expect((await s.act(s.ann, 'like', link)).status).toBe(404)
  expect(await s.numbers([link])).toEqual({})
})

test('a second press answers with the first; two at once, also of two members, give one each', async () => {
  const s = await setup()
  const post = await s.one(BOB, { link: LINK }), paul = await s.member('paul')
  const all = await Promise.all([s.ann, s.ann, s.ann, paul, paul].map((who) => s.act(who, 'like', post)))
  expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 201, 201])
  const ids = await Promise.all(all.map(async (r) => (await r.json() as { id: string }).id))
  expect([new Set(ids.slice(0, 3)).size, new Set(ids).size]).toEqual([1, 2])
  expect(s.events).toHaveLength(2)
  // Of each kind one; another spelling of the address is the same post.
  await s.made(s.ann, 'repost', post)
  const same = await s.one(JANE, { link: 'http://www.bob.example/1/', guid: 'same' })
  expect(await (await s.act(s.ann, 'like', same)).json()).toEqual({ id: ids[0] })
  // Taken back, the next press makes a new one.
  await s.remove(s.ann, ids[0])
  expect(await s.made(s.ann, 'like', post)).not.toBe(ids[0])
})

test('each part of a page has likes of its own; posts with one link share them', async () => {
  const s = await setup()
  const day = 'https://bob.example/2026/12/31'
  const [a, b] = await s.read(BOB, { link: `${day}#a` }, { link: `${day}#b` })
  const [e1, e2] = await s.read(JANE, { link: 'https://jane.example/show', guid: 'one' }, { link: 'https://jane.example/show', guid: 'two' })
  await s.made(s.ann, 'like', a)
  await s.made(s.ann, 'like', e1)
  expect(await Promise.all([a, b, e1, e2].map(s.likes))).toEqual([1, 0, 1, 1])
})

test('a bare like, repost or bookmark stands for what it is about; once that is gone nobody can act on it', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {}), paul = await s.member('paul')
  const mine = await s.made(s.ann, 'repost', post)
  const theirs = await s.one(JANE, { link: 'https://jane.example/likes/1', text: liked(`${PUB}/post/${post}`) })
  const id = await s.made(paul, 'like', mine)
  expect(s.item(id)!.act).toMatchObject({ url: `${PUB}/post/${post}`, item: { id: post } })
  expect(await (await s.act(paul, 'like', theirs)).json()).toEqual({ id })
  const n = await s.numbers([post, mine, theirs, id])
  expect(Object.values(n)).toEqual(Array(4).fill({ reposts: 1, likes: 2, mine: null }))
  await s.remove(s.ann, post)
  expect(await s.numbers([post, mine, theirs, id])).toEqual({})
  expect((await s.act(paul, 'bookmark', mine)).status).toBe(404)
  expect(s.item(id)!.act).toEqual({ does: 'like', url: null, words: false, answer: null, gone: true, item: null })
})

test('a post deleted or hidden in that moment is not liked', async () => {
  const s = await setup()
  const near = await s.write(s.ann, {}), far = await s.one(BOB, { link: LINK })
  await s.remove(s.ann, near)
  s.hide(far)
  for (const about of [`${PUB}/post/${near}`, LINK]) {
    expect(await s.service.submitPost(s.ann, { content: '', does: { does: 'like', about } })).toEqual({ kind: 'unknown' })
  }
})

test('nobody can answer or edit a bare one, by session or by key', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {})
  const { key } = await (await s.send('POST', '/me/api-keys', s.ann.cookie, { name: 'k', permissions: { posts: ['write'] } })).json() as { key: string }
  const byKey = (method: string, id: string, body?: object) => s.app.request(`/me/posts/${id}`, { method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  for (const does of ['like', 'repost', 'bookmark'] as const) {
    const id = await s.made(s.ann, does, post)
    for (const res of [await s.send('PATCH', `/posts/${id}`, s.ann.cookie, { content: 'x' }), await byKey('PATCH', id, { content: 'x' })]) {
      expect([res.status, await res.json()]).toEqual([403, { error: 'not editable' }])
    }
    expect((await s.send('POST', '/posts', s.ann.cookie, { content: 'x', inReplyTo: id })).status).toBe(404)
    expect(s.item(id)!.content).toBe('')
    expect((await byKey('DELETE', id)).status).toBe(200)
  }
})

test('a quote has words, perhaps pictures, and what it is about; an edit changes only the words', async () => {
  const s = await setup()
  const post = await s.one(BOB, { link: LINK, text: 'Far' })
  const id = await s.write(s.ann, { content: 'Well **said**', quote: post })
  const about = { does: 'quote', url: LINK, words: true, answer: null, gone: false, item: { id: post } }
  expect(s.item(id)).toMatchObject({ postKind: 'quote', content: 'Well **said**', act: about })
  expect(await s.write(s.ann, { content: 'Again', quote: post })).not.toBe(id) // as many as one likes
  expect((await s.send('PATCH', `/posts/${id}`, s.ann.cookie, { content: 'Badly said' })).status).toBe(200)
  expect(s.item(id)).toMatchObject({ postKind: 'quote', content: 'Badly said', act: about })
  expect((await s.send('PATCH', `/posts/${id}`, s.ann.cookie, { content: ' \n' })).status).toBe(400)
  // It is a post like any other: it can be liked itself, and answered.
  expect(s.item(await s.made(s.ann, 'like', id))!.act).toMatchObject({ url: `${PUB}/post/${id}`, item: { id } })
  await s.write(s.ann, { inReplyTo: id })
  expect(await s.numbers([post])).toEqual({ [post]: { reposts: 0, likes: 0, mine: null } })
  for (const more of [{ inReplyTo: post }, { answers: 'x' }, { replyPage: { url: LINK } }, { answerThere: 'x' }, { content: ' ' }, { quote: '' }, { quote: 7 }, { quote: null }]) {
    expect((await s.send('POST', '/posts', s.ann.cookie, { content: 'x', quote: post, ...more })).status, JSON.stringify(more)).toBe(400)
  }
})

test('the worker of the link cards leaves them alone', async () => {
  const s = await setup()
  const far = await s.one(BOB, { link: LINK }), id = await s.made(s.ann, 'like', far), quote = await s.write(s.ann, { quote: far })
  const fetchPage = vi.fn(async () => ({ kind: 'gone' as const }))
  const at = new Date(Date.now() + 60_000)
  s.raw.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(far)
  await createLinkCardWorker({ store: s.service.linkCards, publicUrl: PUB, itemOf: s.item, fetchPage, fetchJson: fetchPage, readCard: vi.fn(), now: () => at }).runDue()
  expect(fetchPage).not.toHaveBeenCalled()
  expect([s.item(id)!.postKind, s.item(quote)!.postKind]).toEqual(['like', 'quote'])
})

test('300 in ten minutes, taking back counts too, and posts have a limit of their own', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const s = await setup()
  const post = await s.one(BOB, { link: LINK }), paul = await s.member('paul')
  const id = await s.made(s.ann, 'like', post)
  for (let i = 0; i < 298; i++) expect((await s.act(s.ann, 'like', post)).status).toBe(200)
  expect((await s.act(s.ann, 'like', 'nothing')).status).toBe(404) // costs nothing
  await s.remove(s.ann, id)
  expect((await s.act(s.ann, 'like', post)).status).toBe(429)
  const own = await s.write(s.ann, {}), other = await s.made(paul, 'like', post)
  await s.remove(s.ann, own)
  expect((await s.send('DELETE', `/posts/${other}`, paul.cookie)).status).toBe(200)
  vi.setSystemTime(Date.now() + 10 * 60_000)
  expect((await s.act(s.ann, 'like', post)).status).toBe(201)
})

// ---- where they go ----------------------------------------------------------------------

test('bare likes and bookmarks are in Following and on the member\'s page, not in Local and Explore, and no post to count', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {})
  const [like, bookmark, repost] = [await s.made(s.ann, 'like', post), await s.made(s.ann, 'bookmark', post), await s.made(s.ann, 'repost', post)], quote = await s.write(s.ann, { quote: post })
  const ids = async (query: string) => ((await (await s.send('GET', `/timeline?${query}`, s.ann.cookie)).json()) as { timeline: { id: string }[] }).timeline.map((i) => i.id).sort()
  for (const query of ['', 'origin=local']) expect(await ids(query)).toEqual([post, repost, quote].sort())
  for (const query of ['followed_by=', 'author=']) expect(await ids(query + s.ann.handle)).toEqual([post, like, bookmark, repost, quote].sort())
  expect(await (await s.app.request(`/users/${s.ann.handle}/stats`)).json()).toMatchObject({ posts: 3 })
  expect(s.repo.people.recentPosts(s.ann.id)).toMatchObject({ count: 3, posts: expect.arrayContaining([expect.objectContaining({ id: repost, content: `Reposted ${PUB}/post/${post}` })]) })
})

test('the public stream has reposts and quotes, not bare likes and bookmarks', async () => {
  const s = await setup()
  const app = new Hono()
  mountPublicFirehoseRoute(app, { source: createStreamSource(s.db, PUB), bus: s.bus, feeds: { publicUrl: PUB, hubUrl: null, rssCloud: false }, pollMs: 5 })
  const cursor = s.store.snapshot((tx) => tx.journalCursor())
  const post = await s.write(s.ann, {})
  for (const does of ['like', 'bookmark', 'repost'] as const) await s.made(s.ann, does, post)
  const last = await s.write(s.ann, { content: 'The last', quote: post })
  const reader = (await app.request('/firehose/stream', { headers: { 'last-event-id': cursor } })).body!.getReader()
  let text = ''
  while (!text.includes(last)) text += new TextDecoder().decode((await reader.read()).value)
  await reader.cancel()
  const said = [...text.matchAll(/^data: (.*)$/gm)].map((m) => (JSON.parse(m[1]) as { content: string }).content)
  const link = `<a class="u-repost-of" href="${PUB}/post/${post}">${PUB}/post/${post}</a>`
  expect(said).toEqual([expect.stringContaining('Words of mine'), `<p>Reposted ${link}</p>`, `<p>Quoted ${link.replace('u-repost-of', 'u-quotation-of')}</p><p>The last</p>`])
})

test('the member\'s feed has its newest posts and as many likes besides; the site\'s feed has none', async () => {
  const s = await setup()
  await s.repo.setSetting('feed_item_limit', '2')
  const posts = await s.read(BOB, ...[1, 2, 3].map((i) => ({ link: `${LINK}${i}` })))
  const mine = [await s.write(s.ann, { content: 'P1' }), await s.write(s.ann, { content: 'P2' }), await s.made(s.ann, 'repost', posts[0])]
  const likes = [await s.made(s.ann, 'like', posts[0]), await s.made(s.ann, 'bookmark', posts[1]), await s.made(s.ann, 'like', posts[2])]
  // In one second several are made, so the order is set here.
  ;[...mine, ...likes].forEach((id, i) => s.raw.prepare('UPDATE posts SET published_at = ? WHERE id = ?').run(`2026-12-31T10:00:0${i}.000Z`, id))
  const guids = (xml: string) => [...xml.matchAll(/<guid>[^<]*\/post\/([^<]+)<\/guid>/g)].map((m) => m[1])
  expect(guids(await s.feed(`/users/${s.ann.handle}/feed.xml`))).toEqual([likes[2], likes[1], mine[2], mine[1]])
  expect((JSON.parse(await s.feed(`/users/${s.ann.handle}/feed.json`)) as { items: unknown[] }).items).toHaveLength(4)
  expect(guids(await s.feed('/users/rss.xml'))).toEqual([mine[2], mine[1]])
})

test('the entry says it with the class and the address only, then the words; the markdown has only the words', async () => {
  const s = await setup()
  const post = await s.one(BOB, { link: `${LINK}?a=1&b=2`, text: 'Their own words' })
  await s.made(s.ann, 'like', post)
  await s.write(s.ann, { content: 'Well **said**', quote: post })
  const xml = await s.feed(`/users/${s.ann.handle}/feed.xml`), url = `${LINK}?a=1&amp;b=2`
  expect(xml).toContain(`<![CDATA[${liked(url)}]]>`)
  expect(xml).toContain(`<p>Quoted <a class="u-quotation-of" href="${url}">${url}</a></p><p>Well <strong>said</strong></p>`)
  expect(xml.match(/<source:markdown>.*?<\/source:markdown>/gs)).toEqual(['<source:markdown>Well **said**</source:markdown>'])
  expect(xml).not.toContain('Their own words')
  const { items } = JSON.parse(await s.feed(`/users/${s.ann.handle}/feed.json`)) as { items: { content_html: string }[] }
  expect(items.map((i) => i.content_html)).toContain(liked(url))
  // Once the post is hidden, its address is told no more: it can hold the words of its title.
  s.hide(post)
  const after = await s.feed(`/users/${s.ann.handle}/feed.xml`)
  expect(after).not.toContain('bob.example')
  expect(after.match(/<item>/g)).toHaveLength(1)
  expect(after).toContain('<p>Well <strong>said</strong></p>')
})

test('taken back, a like leaves a notice in the member\'s feed only, and takes no place from those of posts', async () => {
  const s = await setup()
  const post = await s.one(BOB, { link: LINK }), id = await s.made(s.ann, 'like', post), repost = await s.made(s.ann, 'repost', post), gone = await s.write(s.ann, {})
  for (const x of [gone, repost, id]) await s.remove(s.ann, x)
  expect(s.raw.prepare('SELECT does, about, about_key, words FROM item_acts WHERE logical_item_id = ?').get(id)).toEqual({ does: 'like', about: '', about_key: '', words: 0 })
  const many = s.raw.prepare(`INSERT INTO logical_items_v2 (id, origin, timeline_sort_at, parent_state, created_at) VALUES (?, 'local', '2026', 'none', '2026')`)
  const marks = s.raw.prepare(`INSERT INTO logical_deleted_local_v2 (logical_item_id, canonical_permalink, deleted_at, author_id, notice) VALUES (?, ?, ?, ?, 'This post was removed by its author.')`)
  s.raw.transaction(() => { for (let i = 0; i < 900; i++) { many.run(`x${i}`); marks.run(`x${i}`, `${PUB}/post/x${i}`, new Date(Date.now() + i).toISOString(), s.ann.id); s.raw.prepare(`INSERT INTO item_acts VALUES (?, 'like', '', '', 0, 1)`).run(`x${i}`) } })()
  const [own, site] = [await s.feed(`/users/${s.ann.handle}/feed.xml`), await s.feed('/users/rss.xml')]
  for (const xml of [own, site]) for (const x of [gone, repost]) expect(xml).toContain(`/post/${x}</guid>`)
  expect(own.match(/<item>/g)).toHaveLength(102)
  expect(own).toContain('/post/x899</guid>')
  expect(site.match(/<item>/g)).toHaveLength(2)
})

test('the likes of a deleted account leave their notices in the site\'s feed, its own is gone', async () => {
  const s = await setup()
  const post = await s.one(BOB, { link: LINK }), paul = await s.member('paul')
  const [his, hers] = [await s.made(paul, 'like', post), await s.made(s.ann, 'like', post)]
  await s.remove(s.ann, hers)
  expect(await s.service.deletePerson(paul.id)).toEqual({ ok: true })
  const site = await s.feed('/users/rss.xml')
  expect(site).toContain(`/post/${his}</guid>`)
  expect(site).not.toContain(hers)
  expect((await s.app.request(`/users/${paul.handle}/feed.xml`)).status).toBe(404)
  // A site that never had the like shows nothing for its notice.
  const [notice] = await s.read('https://peer.example/feed.xml', { guid: 'never-had', text: 'This post was removed by its author.' })
  expect(s.item(notice)).toBeUndefined()
})

test('a bare like or bookmark, made or taken back, pings nobody about the site\'s feed', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {})
  s.events.length = 0
  for (const does of ['like', 'bookmark', 'repost'] as const) await s.remove(s.ann, await s.made(s.ann, does, post))
  expect(s.events.map((e) => e.bareLike)).toEqual([true, true, true, true, false, false])
  const topics = async (env: Record<string, string>, e: LocalPostEvent) => {
    const config = loadConfig({ RSC_TOKEN: 't', RSC_AUTH_SECRET: 's', RSC_PUBLIC_URL: PUB, RSC_RSSCLOUD: 'on', ...env })
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => new Response(''))
    await createPush({ repo: s.repo, config, store: s.store, fetchFn: fetchFn as unknown as typeof fetch }).onLocalPost(e)
    return fetchFn.mock.calls.map(([url, init]) => { const b = new URLSearchParams(String(init.body)); return b.get('hub.topic') ?? b.get('url') ?? url })
  }
  const own = `${PUB}/users/${s.ann.handle}/feed`, site = `${PUB}/users/rss.xml`
  for (const [protocol, topic] of [['rsscloud', `${own}.xml`], ['rsscloud', site], ['websub', `${own}.json`], ['websub', site]]) {
    s.raw.prepare(`INSERT INTO subscriptions (id, protocol, topic, callback, callback_host, expires_at, created_at) VALUES (?, ?, ?, ?, 'peer.example', '2999', '2026')`).run(protocol + topic, protocol, topic, `https://peer.example/?${topic}`)
  }
  const [like, repost] = [s.events[0], s.events[4]]
  expect(await topics({ RSC_WEBSUB: 'https://hub.example/' }, like)).toEqual([`${own}.xml`, `${own}.json`, `${own}.xml`])
  expect(await topics({ RSC_WEBSUB: 'https://hub.example/' }, repost)).toEqual([`${own}.xml`, `${own}.json`, site, `${own}.xml`, site])
  expect(await topics({ RSC_WEBSUB: 'self' }, like)).toEqual([`https://peer.example/?${own}.json`, `${own}.xml`])
  expect(await topics({ RSC_WEBSUB: 'self' }, repost)).toHaveLength(4)
})

// ---- webmentions --------------------------------------------------------------------------

function worker(s: Awaited<ReturnType<typeof setup>>) {
  const clock = { at: Date.now() }
  const told: string[] = []
  const w = createWebmentionWorker({
    store: s.webmentions, publicUrl: PUB, now: () => new Date(clock.at), readPageResponse: async () => null, fetchPage: async () => ({ kind: 'gone' }),
    notify: async (source, target, mayPost) => (mayPost(target, target) ? (told.push(`${source.replace(`${PUB}/post/`, '')} ${target}`), 'sent') : 'stopped'),
  })
  const after = async (seconds: number) => { clock.at += seconds * 1000; while (await w.runDue()) { /* all of it */ } return told.splice(0) }
  return { after, clock }
}

test('what is liked, reposted, bookmarked or quoted is told first, once, and again when it is taken back; this site never', async () => {
  const s = await setup()
  const far = await s.one(BOB, { link: `${LINK}#two` }), near = await s.write(s.ann, {}), { after } = worker(s)
  const quote = await s.write(s.ann, { content: `See https://c.example/ and ${LINK}`, quote: far })
  const like = await s.made(s.ann, 'like', far)
  await s.made(s.ann, 'like', near)
  const all = await after(31)
  expect(all.filter((t) => t.startsWith(quote))).toEqual([`${quote} ${LINK}#two`, `${quote} https://c.example/`])
  expect(all.filter((t) => !t.startsWith(quote))).toEqual([`${like} ${LINK}#two`])
  await s.remove(s.ann, like)
  expect(await after(31)).toEqual([`${like} ${LINK}#two`])
  // Taken back before anything went out, nobody hears of it.
  await s.remove(s.ann, await s.made(s.ann, 'like', far))
  expect(await after(31)).toEqual([])
})

test('one member\'s many webmentions do not hold up those of others: authors take turns', async () => {
  const s = await setup()
  const [paul, mia, zoe] = [await s.member('paul'), await s.member('mia'), await s.member('zoe')]
  const queue = async (who: typeof paul, n: number) => {
    const id = await s.write(who, {})
    for (let i = 0; i < n; i++) s.raw.prepare(`INSERT INTO webmention_jobs (kind, post_id, url, next_attempt_at) VALUES ('send', ?, ?, ?)`).run(id, `https://${who.handle}${i}.example/`, new Date().toISOString())
    return id
  }
  // Two with many, then two with one each, one of whose posts is deleted already.
  const ids = [await queue(s.ann, 30), await queue(paul, 30), await queue(mia, 1), await queue(zoe, 1)]
  s.raw.prepare(`UPDATE webmention_jobs SET told = 1`).run()
  s.store.deleteLocalPost({ postId: ids[3], actor: { kind: 'author' }, now: new Date().toISOString() })
  const told = await worker(s).after(1)
  expect(told).toHaveLength(62)
  const who = told.map((t) => ids.indexOf(t.split(' ')[0]))
  expect(who.slice(0, 4).sort()).toEqual([0, 1, 2, 3])
  expect(who.slice(4, 24).filter((x) => x === 0)).toHaveLength(10)
  // Each one's own go out in their order.
  expect(told.filter((t) => t.startsWith(ids[0]))).toEqual(Array.from({ length: 30 }, (_, i) => `${ids[0]} https://${s.ann.handle}${i}.example/`))
})

// ---- the numbers -----------------------------------------------------------------------------

test('a like that came by feed and by webmention, in either order, is one, while one of the two may be seen', async () => {
  const s = await setup()
  const [a, b] = [await s.write(s.ann, {}), await s.write(s.ann, {})]
  const page = (i: number) => `https://jane.example/likes/${i}`
  const [byFeed] = await s.read(JANE, { link: page(1), text: liked(`${PUB}/post/${a}`) })
  expect(await s.likes(a)).toBe(1)
  s.mention(a, page(1))
  s.mention(b, page(2))
  expect(await s.likes(b)).toBe(1)
  await s.read(JANE, { link: page(2), text: liked(`${PUB}/post/${b}`) })
  expect([await s.likes(a), await s.likes(b)]).toEqual([1, 1])

  s.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  expect(await s.likes(a)).toBe(1) // the feed's is still shown
  s.raw.prepare(`UPDATE webmentions SET state = 'shown'`).run()
  s.govern(JANE, 'blocked')
  expect(await s.likes(a)).toBe(1) // the webmention is
  s.raw.prepare(`UPDATE webmentions SET state = 'waiting'`).run()
  expect(await s.likes(a)).toBe(0)
  s.raw.prepare(`UPDATE webmentions SET state = 'shown', published_at = ''`).run()
  expect(await s.likes(a)).toBe(0) // emptied
  s.raw.prepare(`UPDATE webmentions SET published_at = '2026'`).run()
  s.govern(JANE, 'allowed')
  s.hide(byFeed) // by an admin, or its own site removed it: both go
  expect([await s.likes(a), await s.likes(b)]).toEqual([0, 1])
})

test('reposts and likes of members and feeds are counted, quotes and bookmarks are not told', async () => {
  const s = await setup()
  const post = await s.one(BOB, { link: LINK }), paul = await s.member('paul')
  await s.made(s.ann, 'like', post)
  await s.made(paul, 'like', post)
  await s.made(paul, 'bookmark', post)
  const repost = await s.made(paul, 'repost', post)
  await s.write(paul, { quote: post })
  await s.read(JANE, { link: 'https://jane.example/1', text: liked('http://www.bob.example/1/') }, { link: 'https://jane.example/2', text: liked(`${LINK}#x`) }, { link: 'https://jane.example/3', text: liked(LINK).replace('like-of', 'bookmark-of') })
  const { [post]: n } = await s.numbers([post], paul.cookie)
  expect(n).toEqual({ likes: 3, reposts: 1, mine: { like: expect.any(String), repost, bookmark: expect.any(String) } })
  expect(await s.numbers([post], s.ann.cookie)).toMatchObject({ [post]: { likes: 3, mine: { like: expect.any(String), repost: null, bookmark: null } } })
  expect((await s.numbers([post], s.ann.cookie))[post].mine!.like).not.toBe(n.mine!.like)
  await s.remove(paul, repost)
  expect(await s.numbers([post])).toEqual({ [post]: { likes: 3, reposts: 0, mine: null } })
})

test('the likes of somebody who waits, was banned or deleted count no more', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {}), paul = await s.member('paul'), mia = await s.member('mia')
  await s.made(paul, 'like', post)
  await s.made(mia, 'like', post)
  s.raw.prepare('UPDATE users SET approved_at = NULL WHERE id = ?').run(paul.id)
  expect(await s.numbers([post])).toMatchObject({ [post]: { likes: 1 } })
  expect(await s.numbers([post], paul.cookie)).toMatchObject({ [post]: { likes: 1, mine: { like: expect.any(String) } } })
  await s.service.banPerson(mia.id, false)
  expect(await s.likes(post)).toBe(0)
})

test('what came back from Mastodon and Bluesky is added as it stands below the post', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {}), unlock = randomBytes(32).toString('base64url'), browser = browserOf(unlock, s.ann.id)
  await s.made(s.ann, 'like', post)
  s.net.put(unlock, { memberId: s.ann.id, network: 'mastodon', accountId: '1', address: 'ann@m.example', server: 'https://m.example', limit: 500 }, { token: 't' })
  s.net.begin({ postId: post, memberId: s.ann.id, browser, form: 'f', networks: ['mastodon'], replyTo: null, answers: null })
  s.net.claim(post, s.net.openSession(s.ann.id, 'mastodon', unlock)!.link)
  s.net.settle(post, 'mastodon', { ok: { remoteId: '7', url: 'https://m.example/@ann/7' } })
  s.raw.prepare(`INSERT INTO network_reads (post_id, network, due_at) VALUES (?, 'mastodon', '')`).run(post)
  const mia = { person: 'mia', name: 'Mia', handle: 'mia@m.example', profile: 'https://m.example/@mia' }
  s.net.saveRead({ postId: post, network: 'mastodon', accountId: '1', server: 'https://m.example', remoteId: '7', likes: 0, shares: 0 }, { answers: [], gone: [], likes: { count: 4, people: [mia] }, shares: { count: 2, people: [] } }, '2026')
  expect(await s.numbers([post])).toEqual({ [post]: { likes: 5, reposts: 2, mine: null } })
  const { fromNetworks } = await (await s.app.request(`/post/${post}/thread`)).json() as { fromNetworks: { lines: { count: number }[] } }
  expect(fromNetworks.lines.map((l) => l.count)).toEqual([4, 2])
  s.net.setMode(s.ann.id, 'off')
  expect(await s.numbers([post])).toEqual({ [post]: { likes: 1, reposts: 0, mine: null } })
})

test('/numbers: who asks, what it takes, and that it makes no guest', async () => {
  const s = await setup()
  const post = await s.write(s.ann, {}), users = () => s.raw.prepare('SELECT count(*) FROM user').pluck().get()
  const guest = await s.guest(), before = users()
  for (const cookie of ['', guest]) expect(await s.numbers([post, 'nothing', '__proto__', post], cookie)).toEqual({ [post]: { likes: 0, reposts: 0, mine: null } })
  expect((await s.numbers([post], s.ann.cookie))[post].mine).toEqual({ like: null, repost: null, bookmark: null })
  expect(users()).toBe(before)
  for (const posts of [undefined, [], 'x', [5], [''], ['x'.repeat(65)], Array(501).fill('x')]) expect((await s.send('POST', '/numbers', '', { posts })).status).toBe(400)
  expect(await s.numbers(Array(500).fill('x'))).toEqual({})
})
