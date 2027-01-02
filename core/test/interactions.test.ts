// Who interacted with a post, each once, whatever way they came (plan 2027-01-02-interactions).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import * as projector from '../src/logical/projector.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import type Database from 'better-sqlite3'
import { createRows } from '../src/api/rows-below.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { bridged } from '../src/webmentions/bridged.ts'
import { readResponse } from '../src/webmentions/read.ts'
import { siteOf } from '../src/webmentions/rules.ts'
import type { ReadResponse } from '../src/webmentions/store.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

vi.mock(import('../src/logical/projector.ts'), async (real) => {
  const all = await real()
  return { ...all, gist: vi.fn(all.gist), projectItem: vi.fn(all.projectItem) }
})

const T = '2027-01-01T00:00:00.000Z', ANN = 'did:plc:ann', PAUL = 'did:plc:paul'
const post = (did: string, key: string) => `at://${did}/app.bsky.feed.post/${key}`, twice = (s: string) => encodeURIComponent(encodeURIComponent(s))
const B = { comment: (id: string) => `https://brid.gy/comment/bluesky/${ANN}/${twice(post(ANN, 'copy'))}/${twice(id)}`, like: (did: string) => `https://brid.gy/like/bluesky/${ANN}/${twice(post(ANN, 'copy'))}/${twice(did)}`, repost: (did: string) => `https://brid.gy/repost/bluesky/${ANN}/${twice(post(ANN, 'copy'))}/${twice(did)}` }
const M = { comment: (id: string) => `https://brid.gy/comment/mastodon/@ann@m.example/7/${id}`, like: (id: string) => `https://brid.gy/like/mastodon/@ann@m.example/7/${id}` }

const net = (s: { raw: Database.Database }) => new NetworkStore(s.raw)

async function setup() {
  const t = await makeTestApp(), raw = t.repo.raw
  const person = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, T)
    raw.prepare(`UPDATE users SET display_name = ? WHERE id = ?`).run(name, user.id)
    return { ...(await t.repo.getUser(user.id))!, cookie }
  }
  const ann = await person('Ann'), bob = await person('Bob')
  const write = async (who: typeof ann, content: string, over: object = {}) => (await t.service.submitPost(who, { content, ...over } as never) as { post: { id: string } }).post.id
  const root = await write(ann, 'root'), at = `${PUB}/post/${root}`
  const sent = (page: string, kind: ReadResponse['kind'], over: Partial<ReadResponse> = {}, state = 'shown', to = root) => {
    t.webmentions.apply({ postId: to, source: page, read: { kind, page, site: siteOf(page), authorName: 'Paul', authorUrl: 'https://bsky.app/profile/paul.example', content: kind === 'reply' ? '<p>hi</p>' : '', publishedAt: T, ...over }, now: T })
    raw.prepare(`UPDATE webmentions SET state = ? WHERE page = ?`).run(state, page)
  }
  raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'bluesky', ?, 'f', ?, 's', 'sent', ?, ?, ?)`).run(root, ann.id, ANN, post(ANN, 'copy'), `https://bsky.app/profile/${ANN}/post/copy`, T)
  const there = (kind: 'answer' | 'like' | 'share', id: string, over: { state?: string; profile?: string; network?: string; byAdmin?: number } = {}) =>
    raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, person, name, handle, profile, text, url, published_at, state, by_admin, changed_at) VALUES (?, ?, ?, ?, ?, 'p', 'Paul', 'paul.example', ?, 'hi', 'https://x.example/', ?, ?, ?, ?)`)
      .run(`n-${kind}-${id}`, root, over.network ?? 'bluesky', kind, id, over.profile ?? `https://bsky.app/profile/${PAUL}`, T, over.state ?? 'shown', over.byAdmin ?? 0, T)
  const rows = (id = root) => t.store.rowsOf(id).map((r) => [r.kind, r.count, r.people.map((p) => `${p.name} ${p.from} ${p.handle ?? p.site}`)])
  const replies = () => t.webmentions.forThread([root]).replies.map((r) => r.page)
  const likes = () => t.store.numbersOf([root], null).get(root)!.likes
  const forYou = () => t.store.snapshot((tx) => tx.projectForYou({ userId: ann.id, before: null, limit: 50 })).entries.map((e) => e.response?.page ?? e.there?.key ?? e.item?.id)
  // more: what follows the link of each entry.
  const feed = async (as: string, { title = 'Fern', site = 'f.example', more = [''], to = at, before = 'Liked' } = {}) => {
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`).run(site, `https://${site}/feed`, T)
    const body = `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title>${more.map((words, i) => `<item><guid>https://${site}/${i + 1}</guid><link>https://${site}/${i + 1}</link><description><![CDATA[<p>${before} <a class="${as}" href="${to}">x</a></p>${words}]]></description></item>`).join('')}</channel></rss>`
    await createAcquisition({ db: t.db, fetchFn: (async () => new Response(body)) as never, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => T }).acquireSource(site, { kind: 'scheduled' }, undefined)
    drainReconciliation({ store: t.store, now: () => T })
  }
  const act = (who: typeof ann, does: string, content = '', more: object = {}) => write(who, content, { does: { does, about: at, ...more } })
  const proven = (who: typeof ann, url: string) => raw.prepare(`INSERT INTO profile_links (user_id, position, url, verified_at) VALUES (?, (SELECT count(*) FROM profile_links), ?, ?)`).run(who.id, url, T)
  // What a line in For you tells `who`.
  const told = (who: typeof ann, kind: 'like' | 'repost' | 'bookmark' = 'like', most = 20) => t.store.rowsOf(root, { kind, leave: t.store.leaving(who.id), most, newest: '' }).map((r) => [r.count, r.people.map((p) => p.name)])
  return { ...t, person, act, proven, told, raw, ann, bob, root, at, write, sent, there, rows, replies, likes, forYou, feed }
}

test('what a bridge\'s address says', () => {
  expect(bridged(B.comment(post(PAUL, 'a')))).toEqual({ network: 'bluesky', id: post(PAUL, 'a') })
  expect(bridged(B.like(PAUL))).toEqual({ network: 'bluesky', id: PAUL })
  expect(bridged(M.comment('117'))).toEqual({ network: 'mastodon', id: '117' })
  for (const no of ['https://brid.gy.evil.example/like/bluesky/a/b/c', 'https://brid.gy/like/flickr/a/b/c', 'https://brid.gy/about', 'https://brid.gy/like/bluesky/a/b', 'https://brid.gy/like/bluesky/a/b/%E0%A4%A', 'https://a.example/like/bluesky/a/b/c', 'x']) expect(bridged(no), no).toBeNull()
})

test('an answer that RSC read there itself stands once, and is counted once', async () => {
  const s = await setup(), reply = B.comment(post(PAUL, 'a'))
  s.sent(reply, 'reply')
  s.sent(B.like(PAUL), 'like')
  s.sent(B.repost(PAUL), 'repost')
  expect([s.replies(), s.likes(), s.rows(), s.forYou()]).toEqual([[reply], 1, [['like', 1, ['Paul bluesky @paul.example']], ['repost', 1, ['Paul bluesky @paul.example']]], [reply]])
  // RSC reads the same there.
  s.there('answer', post(PAUL, 'a'))
  s.there('like', PAUL)
  s.there('share', PAUL)
  expect([s.replies(), s.likes(), s.rows(), s.forYou()]).toEqual([[], 0, [], [`n-answer-${post(PAUL, 'a')}`]])
  expect(s.store.snapshot((tx) => tx.countForYou(s.ann.id))).toBe(1)
  // Another answer, another person, and the same under another post are others.
  s.sent(B.comment(post(PAUL, 'b')), 'reply')
  s.sent(B.like('did:plc:mia'), 'like', { authorName: 'Mia', authorUrl: 'https://bsky.app/profile/mia.example' })
  const other = await s.write(s.ann, 'other')
  s.sent(`${reply}x`, 'reply', {}, 'shown', other)
  expect([s.replies(), s.likes()]).toEqual([[B.comment(post(PAUL, 'b'))], 1])
})

test('Mastodon: an answer by its number, a like by who it is from', async () => {
  const s = await setup(), paul = { authorUrl: 'https://m.example/@paul' }
  s.sent(M.comment('117'), 'reply', paul)
  s.sent(M.like('5'), 'like', paul)
  s.there('answer', '118', { network: 'mastodon' })
  expect([s.replies().length, s.rows()]).toEqual([1, [['like', 1, ['Paul mastodon @paul@m.example']]]])
  s.there('answer', '117', { network: 'mastodon' })
  s.there('like', 'paul@m.example', { network: 'mastodon', profile: 'https://m.example/@paul' })
  expect([s.replies(), s.rows()]).toEqual([[], []])
})

test('what was removed or blocked there does not come back this way; what only waits there hides nothing, and "off" gives all back', async () => {
  const s = await setup(), page = B.comment(post(PAUL, 'a'))
  s.sent(page, 'reply')
  s.there('answer', post(PAUL, 'a'), { state: 'removed' })
  expect(s.replies()).toEqual([])
  const set = (state: string, byAdmin: number) => s.raw.prepare(`UPDATE network_answers SET state = ?, by_admin = ?`).run(state, byAdmin)
  set('shown', 1)
  expect(s.replies()).toEqual([])
  set('waiting', 1)
  expect(s.replies()).toEqual([])
  set('waiting', 0)
  expect(s.replies()).toEqual([page])
  set('shown', 0)
  s.raw.prepare(`INSERT INTO network_modes VALUES (?, 'off')`).run(s.ann.id)
  expect(s.replies()).toEqual([page])
  // but not what was removed
  for (const [state, byAdmin] of [['removed', 0], ['shown', 1]] as const) {
    set(state, byAdmin)
    expect(s.replies()).toEqual([])
  }
})

test('somebody\'s copy on another server, or with an address of another account, hides no answer', async () => {
  const s = await setup(), other = await s.write(s.bob, 'another')
  s.sent(M.comment('117'), 'reply')
  s.sent(B.comment(post(PAUL, 'a')), 'reply')
  const copy = (network: string, account: string, server: string, id: string) => s.raw.prepare(`INSERT OR REPLACE INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, ?, ?, 'h', ?, ?, 'sent', ?, 'u', ?)`).run(other, network, s.bob.id, account, server, id, T)
  copy('mastodon', '1', 'https://evil.example', '117')
  copy('bluesky', 'did:plc:bob', 'https://evil.example', post(PAUL, 'a'))
  expect(s.replies().length).toBe(2)
  copy('mastodon', '1', 'https://m.example', '117') // on the server that the bridge read
  expect(s.replies()).toEqual([B.comment(post(PAUL, 'a'))])
})

test('a like that the network counts without a name, and the bridge names, is one', async () => {
  const s = await setup(), told = (likes: number) => s.raw.prepare(`INSERT OR REPLACE INTO network_reads VALUES (?, 'bluesky', ?, 0, ?)`).run(s.root, likes, T)
  const there = () => net(s).fromNetworks(s.root)?.lines.map((l) => [l.kind, l.count]) ?? []
  s.sent(B.like('did:plc:shy'), 'like', { authorName: 'Shy' })
  told(1)
  expect(there()).toEqual([])
  told(3)
  expect(there()).toEqual([['like', 2]])
  s.there('like', 'did:plc:shy') // named there as well: the one of the bridge is out
  expect([there(), s.likes()]).toEqual([[['like', 3]], 0])
})

test('an answer to the copy of a reply made here stands below that reply', async () => {
  const s = await setup(), mine = await s.write(s.ann, 'my reply', { inReplyTo: s.root })
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'bluesky', ?, 'g', ?, 's', 'sent', ?, 'u', ?)`).run(mine, s.ann.id, ANN, post(ANN, 'mine'), T)
  s.there('answer', 'x')
  s.there('answer', 'y')
  const under = s.raw.prepare(`UPDATE network_answers SET parent_id = ? WHERE remote_id = ?`)
  under.run(post(ANN, 'mine'), 'x')
  under.run(post(ANN, 'copy'), 'y')
  expect(net(s).fromNetworks(s.root)!.answers.map((a) => a.parentKey)).toEqual([mine, null])
})

test('a quote that came by feed and by webmention is one', async () => {
  const s = await setup()
  await s.feed('u-quotation-of')
  s.sent('https://f.example/1', 'mention', { authorName: 'The same' })
  expect(s.rows()).toEqual([['quote', 1, ['Fern web f.example']]])
})

test('one\'s own words coming back from there are no answer', async () => {
  const s = await setup(), mine = await s.write(s.ann, 'my reply', { inReplyTo: s.root })
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'bluesky', ?, 'g', ?, 's', 'sent', ?, 'u', ?)`).run(mine, s.ann.id, ANN, post(ANN, 'mine'), T)
  s.sent(B.comment(post(ANN, 'mine')), 'reply')
  expect(s.replies()).toEqual([])
  await s.service.deletePost(mine, { kind: 'author' })
  expect(s.replies()).toEqual([B.comment(post(ANN, 'mine'))]) // then only that one says it
})

test('rows: members first told apart, quotes lead to what was written, and who bookmarked stands there without a number at the button', async () => {
  const s = await setup()
  await s.act(s.bob, 'like')
  await s.act(s.bob, 'bookmark')
  const quote = await s.act(s.bob, 'quote', 'So true')
  s.sent('https://w.example/1', 'like', { authorName: 'Wim', authorUrl: 'https://w.example/', picture: 'https://w.example/me.jpg' })
  s.sent('https://w.example/2', 'bookmark', { authorName: 'Wim' })
  s.sent('https://w.example/3', 'mention', { authorName: 'Wim' })
  s.sent('https://w.example/4', 'like', { authorName: 'Waits' }, 'waiting')
  expect(s.rows()).toEqual([
    ['like', 2, [`Bob null @${s.bob.handle}`, 'Wim web w.example']], ['quote', 1, [`Bob null @${s.bob.handle}`]], ['bookmark', 2, [`Bob null @${s.bob.handle}`, 'Wim web w.example']], ['mention', 1, ['Wim web w.example']]])
  const people = s.store.rowsOf(s.root).map((r) => r.people.at(-1)!)
  expect([people[0].picture, people[1].url, people[3].url]).toEqual(['https://w.example/me.jpg', `/post/${quote}`, 'https://w.example/3'])
  expect((await (await s.send('POST', '/numbers', s.ann.cookie, { posts: [s.root] })).json() as any).numbers).toEqual({ [s.root]: { likes: 2, reposts: 0, mine: { like: null, repost: null, bookmark: null } } })
  // A like without words has the numbers of what it is about, but no rows of its own.
  const like = s.raw.prepare(`SELECT logical_item_id FROM item_acts WHERE does = 'like'`).pluck().get() as string
  expect([s.store.numbersOf([like], null).get(like)!.likes, s.rows(like)]).toEqual([2, []])
  await s.service.banPerson(s.bob.id, true)
  expect(s.rows().map((r) => r[0])).toEqual(['like', 'bookmark', 'mention'])
  expect(s.rows()[0][1]).toBe(1)
})

test('a like by feed is there too, with the feed\'s person', async () => {
  const s = await setup()
  await s.feed('u-like-of')
  s.sent('https://www.f.example/1', 'like', { authorName: 'The same' }) // and by webmention
  expect(s.rows()).toEqual([['like', 1, ['Fern web f.example']]])
})

test('bookmarks: by feed too, and nobody who waits', async () => {
  const s = await setup()
  await s.act(s.bob, 'bookmark')
  await s.feed('u-bookmark-of')
  expect(s.rows()).toEqual([['bookmark', 2, [`Bob null @${s.bob.handle}`, 'Fern web f.example']]])
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = ?`).run(s.bob.id)
  expect(s.rows()).toEqual([['bookmark', 1, ['Fern web f.example']]])
})

test('whom a line leaves out: one\'s own, from here and from one\'s own websites', async () => {
  const s = await setup(), paul = await s.person('Paul')
  s.proven(paul, 'https://www.paul.example/')
  s.proven(paul, 'https://code.example/paul') // no front page: says nothing of the others there
  await s.act(paul, 'like')
  await s.act(s.ann, 'like')
  await s.act(s.ann, 'repost')
  s.sent('https://paul.example/1', 'like', { authorName: 'Paul there' })
  s.sent('https://code.example/mia/1', 'like', { authorName: 'Mia' })
  await s.feed('u-like-of', { title: 'Paul by feed', site: 'paul.example', more: ['', ''] })
  expect(s.told(paul)).toEqual([[2, ['Ann', 'Mia']]])
  expect(s.told(s.ann)).toEqual([[4, ['Paul', 'Paul', 'Paul', 'Mia']]]) // his feed is known as his
  expect(s.rows()[0].slice(0, 2)).toEqual(['like', 5])
  expect(s.told(paul, 'bookmark')).toEqual([])
})

test('a line leaves out what is an entry already, whatever ways it came', async () => {
  const s = await setup()
  await s.act(s.bob, 'like', 'Lovely')
  await s.feed('u-like-of', { more: ['<p>So good.</p>', '', ''] })
  s.sent('https://f.example/1', 'like', { authorName: 'With words, again' })
  // The second names Ann.
  s.raw.prepare(`INSERT INTO mentions (logical_item_id, user_id, created_at) SELECT logical_item_id, ?, ? FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = 'https://f.example/2'`).run(s.ann.id, T)
  expect(s.rows()[0].slice(0, 2)).toEqual(['like', 4])
  expect(s.told(s.ann)).toEqual([[1, ['Fern']]])
  s.raw.prepare(`UPDATE mentions SET gone = 1`).run()
  expect(s.told(s.ann)).toEqual([[2, ['Fern', 'Fern']]])
})

test('one\'s own like on a site that is not proven does not come back as somebody else\'s', async () => {
  const s = await setup(), like = await s.act(s.bob, 'like')
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'site', ?, 'f', 'https://bob.example/', 's', 'sent', 'r', 'https://bob.example/1', ?)`).run(like, s.bob.id, T)
  s.raw.prepare(`INSERT OR IGNORE INTO site_addresses (post_id, url) VALUES (?, 'https://bob.example/1')`).run(like)
  s.sent('https://bob.example/1', 'like', { authorName: 'Bob there' })
  expect(s.told(s.bob)).toEqual([])
  expect(s.told(s.ann)).toEqual([[1, ['Bob']]])
})

test('of a long list only those who are named are read, without counting replies', async () => {
  const s = await setup()
  await s.feed('u-like-of', { more: Array(130).fill('') })
  const read = (fn: () => unknown) => {
    vi.mocked(projector.gist).mockClear()
    vi.mocked(projector.projectItem).mockClear()
    fn()
    return [vi.mocked(projector.gist).mock.calls.length, vi.mocked(projector.projectItem).mock.calls.length]
  }
  expect(read(() => expect(s.rows()[0].slice(0, 2)).toEqual(['like', 130]))).toEqual([100, 0])
  expect(read(() => expect(s.told(s.ann)[0][0]).toBe(130))).toEqual([20, 0])
})

test('the people of a line: those of other networks too, at most 20, and the newest among them', async () => {
  const s = await setup(), { one, below } = createRows({ store: s.store, networks: net(s) })
  const leave = s.store.leaving(s.ann.id), last = (name: string) => s.raw.prepare(`SELECT id FROM webmentions WHERE author_name = ?`).pluck().get(name) as string ?? (name === 'Paul' ? 'n-like-did:plc:mia' : 'x')
  expect(one(s.root, 'like', leave, last('x'))).toBeNull()
  for (let i = 1; i <= 25; i++) s.sent(`https://w${i}.example/1`, 'like', { authorName: `W${i}`, publishedAt: `2026-01-${String(i).padStart(2, '0')}T00:00:00.000Z` })
  s.there('like', 'did:plc:mia')
  s.there('share', 'did:plc:mia')
  s.raw.prepare(`INSERT INTO network_reads VALUES (?, 'bluesky', 1, 1, ?)`).run(s.root, T)
  const names = (newest: string) => one(s.root, 'like', leave, last(newest))!.people.map((p) => p.name)
  expect(one(s.root, 'like', leave, last('W25'))).toMatchObject({ newest: 'W25', count: 26 })
  expect([names('W25').length, names('W25')[0], names('W25').at(-1)]).toEqual([20, 'W25', 'W6'])
  expect([names('W1').length, names('W1').at(-1)]).toEqual([20, 'W1']) // the last of all under the post
  expect([names('Paul').length, names('Paul').at(-1)]).toEqual([20, 'Paul']) // on Bluesky
  expect(one(s.root, 'repost', leave, last('Paul'))).toMatchObject({ newest: 'Paul', count: 1, people: [{ name: 'Paul', from: 'bluesky' }] })
  expect(one(s.root, 'bookmark', leave, last('Paul'))).toBeNull()
  expect(below(s.root, net(s).fromNetworks(s.root)).map((r) => [r.kind, r.count])).toEqual([['like', 26], ['repost', 1]])
})

test('a page\'s picture is an https address or none, and a new one needs no approval', async () => {
  const s = await setup()
  const page = (photo: string) => `<div class="h-entry"><a class="u-in-reply-to" href="${s.at}">x</a><p class="e-content">hi</p><div class="p-author h-card"><a class="p-name u-url" href="https://w.example/">Wim</a>${photo}</div></div>`
  const read = (photo: string) => readResponse(page(photo), 'https://w.example/5', s.at)!.picture
  expect([read('<img class="u-photo" src="/me.jpg">'), read(''), read('<img class="u-photo" src="http://w.example/me.jpg">'), read('<img class="u-photo" src="data:image/png;base64,AA">')]).toEqual(['https://w.example/me.jpg', null, null, null])
  s.sent('https://w.example/5', 'reply', { picture: 'https://w.example/a.jpg' })
  const now = () => s.webmentions.forThread([s.root]).replies.map((r) => r.picture)
  expect(now()).toEqual(['https://w.example/a.jpg'])
  const again = (picture: string | null) => s.webmentions.apply({ postId: s.root, source: 'https://w.example/5', read: { kind: 'reply', page: 'https://w.example/5', site: 'w.example', authorName: 'Paul', authorUrl: 'https://bsky.app/profile/paul.example', content: '<p>hi</p>', publishedAt: T, picture }, now: T })
  again('https://w.example/b.jpg')
  expect(now()).toEqual(['https://w.example/b.jpg'])
  again(null)
  expect(now()).toEqual([null])
})

test('a version-55 database learns what the bridge had sent; going back and forward again keeps all', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db'), first = await createSqliteRepository(file)
  first.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('ann', 'local', 'ann', 'ann', ?)`).run(T)
  first.raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at) VALUES ('p', 'ann', 'local', 'p', 'x', ?, ?)`).run(T, T)
  const put = (id: string, page: string) => first.raw.prepare(`INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state) VALUES (?, 'p', ?, ?, 'brid.gy', 'like', 'P', '', '', ?, ?, 'shown')`).run(id, page, page, T, T)
  put('a', B.like(PAUL))
  put('b', 'https://brid.gy/about')
  first.raw.exec(`UPDATE logical_activation_v2 SET converted_at = 'x'`)
  first.raw.exec(`DROP TABLE webmention_bridged; DROP TABLE webmention_pictures; DROP TABLE network_pictures`)
  first.raw.pragma('user_version = 55')
  first.raw.close()
  for (let i = 0; i < 2; i++) {
    const next = await createSqliteRepository(file)
    expect(next.raw.pragma('user_version', { simple: true })).toBe(57)
    expect(next.raw.prepare(`SELECT * FROM webmention_bridged`).all()).toEqual([{ webmention_id: 'a', network: 'bluesky', there_id: PAUL }])
    next.raw.pragma('user_version = 55')
    next.raw.close()
  }
})
