import { test, expect, vi, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { countForYou, projectForYou } from '../src/logical/projector.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { purge } from './purge-helper.ts'

// "For you" (spec 2026-12-29-mentions, §5).

type Site = Awaited<ReturnType<typeof makeTestApp>>
const AT = '2026-12-29T00:00:00.000Z'
const FEED = 'peer.test/users/rss.xml'
const at = (minute: number) => new Date(Date.parse(AT) + minute * 60_000).toISOString()

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function person(raw: Site['repo']['raw'], id: string, approved = true) {
  raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, 1, ?, ?, 0)`).run(`auth-${id}`, id, `${id}@mail.test`, AT, AT)
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id, approved_at) VALUES (?, 'local', ?, ?, ?, ?, ?)`).run(id, id, id, AT, `auth-${id}`, approved ? AT : null)
}
async function site() {
  const t = await makeTestApp()
  person(t.repo.raw, 'paul'); person(t.repo.raw, 'ann')
  return t
}
async function write(t: Site, author: string, content: string, minute: number, replyToId: string | null = null) {
  return t.store.createLocalPost({ author: (await t.repo.getUser(author))!, content, replyToId, now: at(minute), publicUrl: PUB }).id
}

// Posts of a connected site, through the real fetching and joining.
interface Incoming { id: string; text: string; replyTo?: string; date?: string }
async function receive(t: Site, minute: number, items: Incoming[], feed = FEED) {
  const { raw } = t.repo
  const host = feed.split('/')[0]
  raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', ?)`).run(feed, `https://${feed}`, AT)
  raw.prepare(`INSERT OR IGNORE INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(feed, AT, AT)
  raw.prepare(`INSERT OR IGNORE INTO peer_sites (origin, mutual_at) VALUES (?, ?)`).run(`https://${host}`, AT)
  const xml = `<rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>Peer</title>${items.map((i) => `<item>
    <guid>https://${host}/post/${i.id}</guid><link>https://${host}/post/${i.id}</link><pubDate>${new Date(i.date ?? at(minute)).toUTCString()}</pubDate>
    <description>${i.text.replaceAll('<', '&lt;')}</description>${i.replyTo ? `<source:inReplyTo>${PUB}/post/${i.replyTo}</source:inReplyTo>` : ''}</item>`).join('')}</channel></rss>`
  const engine = createAcquisition({ db: t.db, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml)) as unknown as typeof fetch })
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at(minute)) })
  expect(await engine.acquireSource(feed, { kind: 'scheduled' }, undefined)).toMatchObject({ outcome: 'parsed' })
  drainReconciliation({ store: t.store, now: () => at(minute) })
  vi.useRealTimers()
}
const naming = (handle: string) => `<a href="${PUB}/u/${handle}">@${handle}</a>`
const itemId = (t: Site, id: string) => t.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(`https://peer.test/post/${id}`) as string

const page = (t: Site, userId = 'paul', before: string | null = null, limit = 30) => t.db.read((tx) => projectForYou(tx, { userId, before, limit }))
const seen = (t: Site, minute: number, userId = 'paul') => t.store.markForYouSeen({ userId, asOf: at(minute), now: at(10_000) })

// Every entry over all pages; the number must agree with them each time.
function all(t: Site, userId = 'paul', limit = 30) {
  const entries = []
  let before: string | null = null
  let seenAt: string | null = null
  do {
    const p = page(t, userId, before, limit)
    entries.push(...p.entries)
    seenAt = p.seenAt
    before = p.nextCursor
  } while (before)
  expect(t.db.read((tx) => countForYou(tx, userId))).toBe(Math.min(100, entries.filter((e) => e.arrivedAt > (seenAt ?? '')).length))
  return entries
}
const list = (t: Site, userId = 'paul') => all(t, userId).map((e) => [e.why, e.item!.id])

test('replies and mentions from here and elsewhere, one entry for both, nothing of one\'s own', async () => {
  const t = await site()
  const mine = await write(t, 'paul', `**Soup**  &  [bread](https://x.test) ${'word '.repeat(60)}`, 1)
  const reply = await write(t, 'ann', 'an answer', 2, mine)
  const mention = await write(t, 'ann', 'hi @paul', 3)
  const both = await write(t, 'ann', 'yes @paul', 4, mine)
  await write(t, 'paul', 'I, @paul, answer myself', 5, mine)
  await write(t, 'ann', 'an answer to the answer', 6, reply)
  await receive(t, 7, [{ id: 'r', text: 'from afar', replyTo: mine }, { id: 'x', text: 'nothing' }])
  await receive(t, 8, [{ id: 'm', text: naming('paul') }])
  await receive(t, 9, [{ id: 'b', text: naming('paul'), replyTo: mine }])
  const p = page(t)
  expect(p.entries.map((e) => [e.why, e.arrivedAt, e.item!.id, e.yours?.id])).toEqual([
    ['reply', at(9), itemId(t, 'b'), mine], ['mention', at(8), itemId(t, 'm'), undefined], ['reply', at(7), itemId(t, 'r'), mine],
    ['reply', at(4), both, mine], ['mention', at(3), mention, undefined], ['reply', at(2), reply, mine],
  ])
  expect(p).toMatchObject({ asOf: at(9), seenAt: null, nextCursor: null })
  expect(p.entries[0].yours!.text).toMatch(/^Soup & bread word word .*word…$/)
  expect([...p.entries[0].yours!.text].length).toBeLessThanOrEqual(140)
  all(t)
  expect(list(t, 'ann')).toEqual([])
  expect(page(t, 'ann')).toEqual({ entries: [], nextCursor: null, asOf: null, seenAt: null })
})

test('a reply that names the member later keeps its arrival and rings no second time', async () => {
  const t = await site()
  const mine = await write(t, 'paul', 'x', 1)
  const reply = await write(t, 'ann', 'an answer', 2, mine)
  const other = await write(t, 'ann', 'something', 3)
  seen(t, 3)
  for (const postId of [reply, other]) t.store.editLocalPost({ postId, authorId: 'ann', content: 'for @paul', now: at(9) })
  expect(all(t).map((e) => [e.why, e.item!.id, e.arrivedAt])).toEqual([['mention', other, at(9)], ['reply', reply, at(2)]])
  expect(t.db.read((tx) => countForYou(tx, 'paul'))).toBe(1)
  // The name goes again: the mention with it, the reply stays.
  for (const postId of [reply, other]) t.store.editLocalPost({ postId, authorId: 'ann', content: 'for nobody', now: at(10) })
  expect(list(t)).toEqual([['reply', reply]])
})

test('hidden, deleted, purged and quarantined ones are gone, from the number too', async () => {
  const t = await site()
  const mine = await write(t, 'paul', 'x', 1)
  const kept = await write(t, 'ann', 'kept', 2, mine)
  const deleted = await write(t, 'ann', 'deleted @paul', 3, mine)
  await receive(t, 4, [{ id: 'r', text: 'r', replyTo: mine }, { id: 'm', text: naming('paul') }])
  await receive(t, 5, [{ id: 'q', text: 'q', replyTo: mine }], 'other.test/users/rss.xml')
  expect(all(t)).toHaveLength(5)
  // An answer keeps the place of the deleted post.
  await write(t, 'paul', 'an answer', 6, deleted)
  t.store.deleteLocalPost({ postId: deleted, actor: { kind: 'author' }, now: at(7) })
  expect(t.repo.raw.prepare(`SELECT 1 FROM logical_items_v2 WHERE id = ?`).get(deleted)).toBeDefined()
  expect(all(t)).toHaveLength(4)
  for (const id of ['r', 'm']) {
    t.store.hideItem({ command: { actorScope: 'administrator', actorId: 'boss', commandId: id, requestFingerprint: id }, logicalItemId: itemId(t, id), category: 'spam', note: null, now: at(8) })
  }
  expect(all(t)).toHaveLength(2)
  const govern = (governance: string) => t.repo.raw.prepare(`UPDATE remote_sources_v2 SET governance = ? WHERE id LIKE 'other%'`).run(governance)
  govern('quarantined')
  expect(list(t)).toEqual([['reply', kept]])
  // Released: at its old place.
  govern('allowed')
  expect(all(t).map((e) => e.arrivedAt)).toEqual([at(5), at(2)])
  purge(t.repo.raw, 'other.test/users/rss.xml')
  expect(list(t)).toEqual([['reply', kept]])
  // The member's own post goes, and the replies to it with it.
  t.store.deleteLocalPost({ postId: mine, actor: { kind: 'author' }, now: at(9) })
  expect(list(t)).toEqual([])
})

test('someone waiting appears once approved, as new', async () => {
  const t = await site()
  person(t.repo.raw, 'newbie', false)
  const mine = await write(t, 'paul', 'x', 1)
  const newbie = (await t.repo.getUser('newbie'))!
  expect((await t.service.submitPost(newbie, { content: 'hello @paul', inReplyTo: { post: { id: mine } as never } })).kind).toBe('held')
  expect(list(t)).toEqual([])
  t.store.markForYouSeen({ userId: 'paul', asOf: new Date().toISOString(), now: new Date().toISOString() })
  await new Promise((r) => setTimeout(r, 2))
  const [held] = t.repo.people.listHeld('newbie')
  expect((await t.service.approvePerson({ userId: 'newbie', handle: 'newbie', displayName: 'newbie', postIds: [held.id], profileUpdatedAt: null })).kind).toBe('approved')
  expect(all(t).map((e) => e.why)).toEqual(['reply'])
  expect(t.db.read((tx) => countForYou(tx, 'paul'))).toBe(1)
})

// Answers from Mastodon, as reading them stores them.
function there(t: Site, postId: string, id: string, minute: number, parentId: string | null = null) {
  t.repo.raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, parent_id, person, name, handle, profile, text, url, published_at, state, changed_at)
    VALUES (@id, @postId, 'mastodon', 'answer', @id, @parentId, 'mia@m.test', 'Mia', 'mia@m.test', 'https://m.test/@mia', 'hm', 'https://m.test/1', @at, 'shown', @at)`).run({ id, postId, parentId, at: at(minute) })
}

test('answers from other networks to one\'s own posts, once they are shown; no likes and shares', async () => {
  const t = await site()
  const net = new NetworkStore(t.repo.raw)
  const mine = await write(t, 'paul', 'my post', 1), hers = await write(t, 'ann', 'her post', 2)
  const reply = await write(t, 'ann', 'an answer', 4, mine)
  there(t, mine, 'a', 3); there(t, mine, 'b', 5, 'a'); there(t, hers, 'c', 6); there(t, mine, 'l', 7)
  t.repo.raw.prepare(`UPDATE network_answers SET kind = 'like', text = NULL, url = NULL WHERE id = 'l'`).run()
  const ids = () => all(t).map((e) => e.there?.key ?? e.item!.id)
  expect(ids()).toEqual(['b', reply, 'a'])
  expect(page(t).entries[0]).toEqual({
    why: 'reply', arrivedAt: at(5), item: null, response: null, yours: { id: mine, text: 'my post', start: null },
    there: { key: 'b', network: 'mastodon', parentKey: 'a', name: 'Mia', handle: 'mia@m.test', profile: 'https://m.test/@mia', text: 'hm', url: 'https://m.test/1', publishedAt: at(5), picture: null, postId: mine },
  })
  seen(t, 5)
  net.act('paul', 'a', 'remove', at(6))
  expect(ids()).toEqual(['b', reply])
  expect(page(t).entries[0].there!.parentKey).toBeNull()
  net.act('paul', 'a', 'show', at(8)) // it arrives when it is shown
  expect(ids()).toEqual(['a', 'b', reply])
  expect(t.db.read((tx) => countForYou(tx, 'paul'))).toBe(1)
  net.act(null, 'a', 'remove', at(9))
  expect(ids()).toEqual(['b', reply])
  net.setMode('paul', 'off')
  expect(ids()).toEqual([reply])
  net.setMode('paul', 'hold')
  expect(ids()).toEqual(['b', reply])
  t.store.deleteLocalPost({ postId: mine, actor: { kind: 'author' }, now: at(9) })
  expect(ids()).toEqual([])
})

test('by arrival, then by date: a post that comes late is on top', async () => {
  const t = await site()
  const mine = await write(t, 'paul', 'x', 1)
  const early = await write(t, 'ann', 'early', 5, mine)
  await receive(t, 9, [{ id: 'a', text: 'a', replyTo: mine, date: at(2) }, { id: 'c', text: 'c', replyTo: mine, date: at(4) }, { id: 'b', text: 'b', replyTo: mine, date: at(3) }])
  expect(all(t).map((e) => e.item!.id)).toEqual([...['c', 'b', 'a'].map((id) => itemId(t, id)), early])
})

test.each([['different times', (i: number) => i], ['the same time', () => 5]])('31 entries over two pages, %s: no gap, none twice', async (_, minute) => {
  const t = await site()
  const mine = await write(t, 'paul', 'x', 1)
  const ids = []
  for (let i = 0; i < 31; i++) ids.push(await write(t, 'ann', `${i}`, minute(i + 2), mine))
  const first = page(t)
  expect(first.entries).toHaveLength(30)
  const second = page(t, 'paul', first.nextCursor)
  expect(second.nextCursor).toBeNull()
  expect(second.entries).toHaveLength(1)
  const got = [...first.entries, ...second.entries].map((e) => e.item!.id)
  expect([...got].sort()).toEqual([...ids].sort())
  for (const limit of [1, 7, 31]) expect(all(t, 'paul', limit).map((e) => e.item!.id)).toEqual(got)
})

test('the number stops at 100', async () => {
  const t = await site()
  const mine = await write(t, 'paul', 'x', 1)
  for (let i = 0; i < 101; i++) await write(t, 'ann', `${i}`, i + 2, mine)
  expect(all(t)).toHaveLength(101)
  expect(t.db.read((tx) => countForYou(tx, 'paul'))).toBe(100)
  seen(t, 100)
  expect(t.db.read((tx) => countForYou(tx, 'paul'))).toBe(2)
  all(t)
})

test('seen: forward only, never past now, of oneself only', async () => {
  const t = await site()
  const seenAt = () => t.repo.raw.prepare(`SELECT seen_at FROM for_you_seen WHERE user_id = 'paul'`).pluck().get()
  const mine = await write(t, 'paul', 'x', 1)
  await write(t, 'ann', 'a', 2, mine)
  t.store.markForYouSeen({ userId: 'paul', asOf: at(5), now: at(9) })
  expect(seenAt()).toBe(at(5))
  t.store.markForYouSeen({ userId: 'paul', asOf: at(2), now: at(9) })
  expect(seenAt()).toBe(at(5))
  t.store.markForYouSeen({ userId: 'paul', asOf: at(99), now: at(9) })
  expect(seenAt()).toBe(at(9))
  expect(all(t)).toHaveLength(1)
  expect(page(t, 'ann').seenAt).toBeNull()
})

test('the routes: whose page, what is refused, and reading changes nothing', async () => {
  const t = await makeTestApp()
  const [paul, ann, guest] = [await t.register('paul@x.test'), await t.register('ann@x.test'), await t.guest()]
  const { handle } = (await t.me(paul)).user
  await t.me(ann); await t.me(guest) // the first request makes the account
  t.repo.raw.prepare(`UPDATE users SET approved_at = ?`).run(AT)
  const mine = await t.service.createLocalPostAs(handle, handle, 'my post')
  const reply = await (await t.send('POST', '/posts', ann, { content: 'an answer', inReplyTo: mine.id })).json() as { post: { id: string } }
  const fresh = async (cookie: string) => ((await (await t.send('GET', '/me', cookie)).json()) as { forYouNew: number | null }).forYouNew
  const get = async (cookie: string, query = '') => (await t.send('GET', `/me/for-you${query}`, cookie)).json() as Promise<ReturnType<typeof page>>

  const before = t.repo.raw.prepare(`SELECT total_changes()`).pluck().get()
  const shown = await get(paul)
  expect(shown.entries.map((e) => [e.why, e.item!.id, e.yours])).toEqual([['reply', reply.post.id, { id: mine.id, text: 'my post', start: null }]])
  expect(shown.entries[0].item!.classification).toBeDefined()
  expect([await fresh(paul), await fresh(paul), await fresh(ann), await fresh(guest)]).toEqual([1, 1, 0, null])
  expect((await get(ann)).entries).toEqual([])
  expect(t.repo.raw.prepare(`SELECT total_changes()`).pluck().get()).toBe(before)
  expect(t.repo.raw.prepare(`SELECT count(*) FROM for_you_seen`).pluck().get()).toBe(0)

  for (const [method, path] of [['GET', '/me/for-you'], ['POST', '/me/for-you/seen']]) {
    const body = method === 'POST' ? { asOf: AT } : undefined
    expect((await t.send(method, path, '', body)).status).toBe(401)
    expect((await t.send(method, path, guest, body)).status).toBe(403)
  }
  const pair = Buffer.from(JSON.stringify([1, AT, 'x'])).toString('base64url')
  for (const bad of ['', 'x', pair]) expect((await t.send('GET', `/me/for-you?before=${bad}`, paul)).status).toBe(400)
  for (const asOf of [undefined, null, 5, '', 'yesterday', '2026-12-29', '2026-13-29T00:00:00.000Z', '+012026-01-01T00:00:00.000Z', `${AT} `]) {
    expect((await t.send('POST', '/me/for-you/seen', paul, { asOf })).status).toBe(400)
  }
  expect(await fresh(paul)).toBe(1)

  expect((await t.send('POST', '/me/for-you/seen', paul, { asOf: shown.asOf })).status).toBe(204)
  expect([await fresh(paul), (await get(paul)).seenAt]).toEqual([0, shown.asOf])
  expect((await t.send('POST', '/me/for-you/seen', paul, { asOf: '2999-01-01T00:00:00.000Z' })).status).toBe(204)
  expect((await get(paul)).seenAt! <= new Date().toISOString()).toBe(true)
  expect((await get(ann)).seenAt).toBeNull()
})

test('GET /me answers when counting fails', async () => {
  const t = await makeTestApp()
  const cookie = await t.register('paul@x.test')
  t.repo.raw.exec(`DROP TABLE for_you_seen`)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const res = await t.send('GET', '/me', cookie)
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ isAnonymous: false, forYouNew: null })
  expect(log).toHaveBeenCalledTimes(1)
})

test('an account from before the upgrade starts with nothing new', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-for-you-')), 'test.db')
  const raw = new Database(file)
  const until = MIGRATIONS.findIndex((m) => m.some((s) => s.includes('for_you_seen')))
  for (const s of MIGRATIONS.slice(0, until).flat()) raw.exec(s)
  raw.pragma(`user_version = ${until}`)
  raw.exec(`UPDATE logical_activation_v2 SET state = 'active', converted_at = '2026-08-01T00:00:00.000Z'`)
  person(raw, 'paul'); person(raw, 'ann')
  const post = raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at, in_reply_to_post_id) VALUES (?, ?, 'local', ?, 'x', ?, ?, ?)`)
  post.run('mine', 'paul', 'g1', AT, AT, null)
  post.run('answer', 'ann', 'g2', AT, AT, 'mine')
  raw.close()
  const { raw: db } = await createSqliteRepository(file)
  expect(projectForYou(db, { userId: 'paul', before: null, limit: 30 }).entries.map((e) => [e.why, e.item!.id, e.arrivedAt])).toEqual([['reply', 'answer', AT]])
  expect(countForYou(db, 'paul')).toBe(0)
})

// What another website sent, as the worker stores it.
function interaction(t: Site, postId: string, id: string, minute: number, over: { kind?: string; site?: string; state?: string } = {}) {
  const { kind = 'reply', site = 'micro.test', state = 'shown' } = over
  const page = `https://${site}/${id}`
  t.repo.raw.prepare(`INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state) VALUES (?, ?, ?, ?, ?, ?, 'Greg', '', '<p>maybe later</p>', ?, ?, ?)`)
    .run(id, postId, page, page, site, kind, at(minute), at(minute), state)
}

test('replies and mentions from other websites, once shown; not likes, not what waits, not one\'s own site', async () => {
  const t = await site()
  const mine = await write(t, 'paul', 'Soup', 1)
  const anns = await write(t, 'ann', 'an answer', 2, mine)
  interaction(t, mine, 'w-reply', 3)
  interaction(t, mine, 'w-mention', 4, { kind: 'mention' })
  interaction(t, mine, 'w-like', 5, { kind: 'like' })
  interaction(t, mine, 'w-waiting', 5, { state: 'waiting' })
  interaction(t, mine, 'w-hidden', 5, { state: 'hidden' })
  interaction(t, mine, 'w-own', 5, { site: 'paul.test' })
  interaction(t, anns, 'w-anns', 5)
  t.repo.raw.prepare(`INSERT INTO profile_links (user_id, position, url, verified_at) VALUES ('paul', 0, 'https://www.paul.test/', ?)`).run(AT)
  const { entries } = page(t)
  expect(entries.map((e) => [e.why, e.arrivedAt, (e.item ?? e.response)!.id, e.yours])).toEqual([
    ['mention', at(4), 'w-mention', { id: mine, text: 'Soup', start: null }],
    ['reply', at(3), 'w-reply', { id: mine, text: 'Soup', start: null }],
    ['reply', at(2), anns, { id: mine, text: 'Soup', start: null }],
  ])
  expect(entries[1]).toMatchObject({ item: null, response: { postId: mine, page: 'https://micro.test/w-reply', site: 'micro.test', authorName: 'Greg', authorUrl: null, content: '<p>maybe later</p>', publishedAt: at(3) } })
  expect(t.db.read((tx) => countForYou(tx, 'paul'))).toBe(3)
  seen(t, 3)
  expect(t.db.read((tx) => countForYou(tx, 'paul'))).toBe(1)
})

test('an answer that also came by feed is there once', async () => {
  const t = await site()
  const mine = await write(t, 'paul', 'Soup', 1)
  await receive(t, 2, [{ id: 'r', text: 'from afar', replyTo: mine }])
  interaction(t, mine, 'post/r', 3, { site: 'peer.test' })
  expect(page(t).entries.map((e) => e.item?.id)).toEqual([itemId(t, 'r')])
})
