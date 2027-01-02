// Whom a post answers, in lists and on its page (page "Who answers whom", 2027-01-02).
import { parseFeed } from 'feedsmith'
import { expect, test } from 'vitest'
import { renderCommentsFeed, renderRssFeed } from '../src/domain/feed.ts'
import { createAcquisition, parseCandidates } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import type { AnsweredDto } from '../src/logical/types.ts'
import { LinkCardStore } from '../src/link-cards/store.ts'
import { pickPage } from '../src/link-cards/pick.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

const T = '2027-01-01T00:00:00.000Z', ANY = { localAccountId: null }
const feed = (items: string, title = 'Fern Blog') => `<?xml version="1.0"?><rss version="2.0" xmlns:source="https://source.scripting.com/"><channel><title>${title}</title>${items}</channel></rss>`
const entry = (n: number, text: string, more = '', site = 'f.example') => `<item><guid>https://${site}/${n}</guid><link>https://${site}/${n}</link><pubDate>Fri, 01 Jan 2027 00:0${n}:00 GMT</pubDate><description>${text}</description>${more}</item>`
const answers = (url: string, attrs = '') => `<source:inReplyTo${attrs}>${url}</source:inReplyTo>`

async function setup() {
  const t = await makeTestApp(), raw = t.repo.raw
  const person = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, T)
    raw.prepare(`UPDATE users SET display_name = ? WHERE id = ?`).run(name, user.id)
    return { ...(await t.repo.getUser(user.id))!, cookie }
  }
  const ann = await person('Ann'), bob = await person('Bob')
  // As the browser does it.
  const write = async (who: typeof ann, content: string, inReplyTo?: string, answers?: string) => {
    const res = await t.app.request('/posts', { method: 'POST', headers: { cookie: who.cookie, 'content-type': 'application/json', origin: PUB }, body: JSON.stringify({ content, inReplyTo, answers }) })
    return ((await res.json()) as { post: { id: string } }).post.id
  }
  const read = async (body: string, id = 'f', url = 'https://f.example/feed') => {
    raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`).run(id, url, T)
    await createAcquisition({ db: t.db, fetchFn: (async () => new Response(body)) as never, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => T }).acquireSource(id, { kind: 'scheduled' }, undefined)
    drainReconciliation({ store: t.store, now: () => T })
  }
  const idOf = (url: string) => raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(url) as string
  const get = async (path: string, cookie?: string) => (await t.app.request(path, { headers: cookie ? { cookie } : {} })).json() as Promise<any>
  const page = async (id: string): Promise<AnsweredDto | null> => (await get(`/post/${id}/thread`)).nodes.find((n: any) => n.item?.id === id).item.answers
  const mention = (post: string, url: string, name: string, over: object = {}) => t.webmentions.apply({ postId: post, source: url, read: { kind: 'reply', page: url, site: new URL(url).hostname, authorName: name, authorUrl: `${new URL(url).origin}/`, content: '<p>Probably</p>', publishedAt: T, picture: null, ...over } as never, now: T })
  return { ...t, raw, ann, bob, write, read, idOf, get, page, mention }
}

test('a reply says whom it answers: a member, or a feed, which has no handle', async () => {
  const s = await setup()
  const root = await s.write(s.ann, 'the **first** words'), here = await s.write(s.bob, 'yes', root)
  expect(await s.page(here)).toEqual({ name: 'Ann', from: null, handle: `@${s.ann.handle}`, site: null, picture: null, person: true, text: 'the first words', url: `/post/${root}`, address: `${PUB}/post/${root}`, gone: false, start: null })
  await s.read(feed(entry(1, 'Long ago')))
  const far = s.idOf('https://f.example/1'), toFar = await s.write(s.ann, 'nice', far)
  expect(await s.page(toFar)).toMatchObject({ name: 'Fern Blog', from: 'web', handle: null, site: 'f.example', person: false, text: 'Long ago', url: `/post/${far}`, start: null })
  // In the list of its author too, and only replies have it.
  const list = (await s.get(`/timeline?author=${s.ann.handle}`)).timeline as any[]
  expect(list.map((i) => [i.content, i.answers?.name ?? null])).toEqual([['nice', 'Fern Blog'], ['the **first** words', null]])
  // Hidden since: nobody learns whose it was.
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(T, far)
  expect(await s.page(toFar)).toMatchObject({ name: '', text: '', url: null, gone: true, start: null })
})

test('three steps across sites: the page shows the one that is answered, and the list says where it began', async () => {
  const s = await setup()
  await s.read(feed(entry(1, 'Wellington got its name')))
  const post = s.idOf('https://f.example/1'), mine = await s.write(s.ann, 'Cats and dogs?', post)
  s.mention(mine, 'https://micro.example/1', 'John')
  s.raw.prepare(`UPDATE webmentions SET state = 'shown'`).run()
  const wm = s.raw.prepare(`SELECT id, page FROM webmentions`).get() as { id: string; page: string }
  const yup = await s.write(s.ann, 'YUP', mine, wm.id)
  const thread = await s.get(`/post/${yup}/thread`)
  expect(thread.responses.replies).toMatchObject([{ id: wm.id, postId: mine, answers: [yup] }])
  expect(await s.page(yup)).toMatchObject({ name: 'John', from: 'web', site: 'micro.example', text: 'Probably', url: wm.page, start: { name: 'Fern Blog', text: 'Wellington got its name', url: `/post/${post}` } })
  // For you and both lists of answers say it of the post that was answered.
  s.mention(mine, 'https://other.example/2', 'Mia')
  expect((await s.get('/me/webmentions', s.ann.cookie)).items).toMatchObject([{ authorName: 'Mia', start: { name: 'Fern Blog' } }])
  expect((await s.get('/me/for-you', s.ann.cookie)).entries).toMatchObject([{ response: { authorName: 'John' }, yours: { id: mine, start: { name: 'Fern Blog', url: `/post/${post}` } } }])
  // While it waits again, the reply answers the post itself.
  s.raw.prepare(`UPDATE webmentions SET state = 'waiting' WHERE id = ?`).run(wm.id)
  expect(await s.page(yup)).toMatchObject({ name: 'Ann', text: 'Cats and dogs?' })
})

test('a page that RSC does not have: the name the feed gives, and the words of the page once it was read', async () => {
  const s = await setup()
  await s.read(feed(entry(1, 'No spying', answers('https://news.example/?p=5', ' feedUrl="https://news.example/feed" feedTitle="News &amp; more"')) + entry(2, 'Bare', answers('https://bare.example/x'))))
  const [named, bare] = [1, 2].map((n) => s.idOf(`https://f.example/${n}`))
  expect(await s.page(named)).toMatchObject({ name: 'News & more', site: 'news.example', text: '', url: 'https://news.example/?p=5', start: null })
  expect(await s.page(bare)).toMatchObject({ name: 'bare.example', text: '', url: 'https://bare.example/x' })
  const item = () => s.store.snapshot((tx) => tx.projectItem(bare, ANY))!
  expect(pickPage(item(), PUB)).toEqual({ kind: 'link', asked: 'https://bare.example/x' })
  const cards = new LinkCardStore(s.raw)
  s.raw.prepare(`INSERT OR REPLACE INTO link_cards (logical_item_id, state, queued_at, due_at) VALUES (?, 'waiting', ?, ?)`).run(bare, T, T)
  const job = cards.next(T)!
  cards.finish({ ...job, itemId: bare, queuedAt: T }, { kind: 'link', asked: 'https://bare.example/x', url: 'https://bare.example/x', title: 'Smart TVs', summary: null, picture: null, whole: false, readAt: T })
  expect(await s.page(bare)).toMatchObject({ name: 'bare.example', text: 'Smart TVs' })
  // Then RSC gets that post: it speaks for itself, and the card goes.
  await s.read(feed(entry(3, 'x', '', 'bare.example').replaceAll('bare.example/3', 'bare.example/x'), 'Bare Blog'), 'b', 'https://bare.example/feed')
  const claim = s.store.claimOrphanWork()!
  s.store.adoptOrphans({ claim, now: T, limit: 50 })
  const now = item()
  expect([now.linkCard, (await s.page(bare))!.name]).toEqual([null, 'Bare Blog'])
})

test('an answer read below two copies stands once, and not at all once it was removed from one of them', async () => {
  const s = await setup(), root = await s.write(s.ann, 'root'), reply = await s.write(s.ann, 'reply', root), net = new NetworkStore(s.raw)
  for (const [post, id] of [[root, '1'], [reply, '2']]) {
    s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'mastodon', ?, ?, '1', 'https://m.example', 'sent', ?, ?, ?)`).run(post, s.ann.id, id, id, `https://m.example/${id}`, T)
    s.raw.prepare(`INSERT INTO network_reads VALUES (?, 'mastodon', 0, 0, ?)`).run(post, T)
    s.raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, parent_id, person, name, handle, profile, text, url, published_at, state, changed_at) VALUES (?, ?, 'mastodon', 'answer', '9', '2', 'p', 'Paul', 'paul@m.example', 'https://m.example/@paul', 'seen', 'https://m.example/@paul/9', ?, 'shown', ?)`).run(`a${id}`, post, T, T)
  }
  expect(net.answersIn([root, reply])).toMatchObject([{ key: 'a1', postId: root, parentKey: reply }])
  expect(net.answersIn([reply, root])).toMatchObject([{ key: 'a2', postId: reply, parentKey: null }])
  s.raw.prepare(`UPDATE network_answers SET state = 'removed' WHERE id = 'a1'`).run()
  expect(net.answersIn([reply, root])).toEqual([])
})

test('our feeds say whose post is answered, and a text begins on its own line', async () => {
  const s = await setup()
  await s.read(feed(entry(1, 'Long ago'), 'Fern "&" Co'))
  const far = s.idOf('https://f.example/1')
  const mine = await s.write(s.ann, 'Tea & cake, <source:markdown>\n   <![CDATA[x]]> stays', far), theirs = await s.write(s.bob, 'ok', mine)
  const ctx = { publicUrl: PUB, hubUrl: null, rssCloud: false }, items = [theirs, mine].map((id) => s.store.snapshot((tx) => tx.projectItem(id, ANY))!)
  for (const xml of [renderRssFeed({ handle: 'ann', displayName: 'Ann' } as never, items, ctx as never), renderCommentsFeed(items[1], items, ctx as never)]) {
    expect(xml).toContain(`<source:inReplyTo feedUrl="https://f.example/feed" feedTitle="Fern &quot;&amp;&quot; Co">https://f.example/1</source:inReplyTo>`)
    expect(xml).toContain(`<source:inReplyTo feedUrl="${PUB}/users/${s.ann.handle}/feed.xml" feedTitle="Ann">${PUB}/post/${mine}</source:inReplyTo>`)
    const texts = parseFeed(xml).feed as any
    expect(texts.items.map((i: any) => i.sourceNs.markdown)).toEqual(['ok', items[1].content])
    expect(xml).not.toMatch(/>\s+<!\[CDATA\[(?!x\])/)
    // And RSC reads back what it writes.
    const { candidates } = await parseCandidates(xml)
    expect(candidates.map((c) => JSON.parse(c.normalizedJson).replyContextAuthor)).toEqual(['Ann', 'Fern "&" Co'])
  }
})

// What the review of this found.
test('many replies in one conversation: each answered post is read once, and its replies are not counted for it', async () => {
  const s = await setup()
  await s.read(feed(entry(1, 'Long ago')))
  const far = s.idOf('https://f.example/1')
  await s.read(feed(Array.from({ length: 150 }, (_, i) => `<item><guid>https://r.example/${i}</guid><link>https://r.example/${i}</link><description>re ${i}</description>${answers('https://f.example/1')}</item>`).join(''), 'R'), 'r', 'https://r.example/feed')
  for (let i = 0; i < 30; i++) await s.write(s.ann, `mine ${i}`, far)
  const prepare = s.raw.prepare.bind(s.raw)
  let n = 0
  s.raw.prepare = ((sql: string) => (n++, prepare(sql))) as never
  const { timeline } = await s.get(`/timeline?author=${s.ann.handle}&limit=100`)
  s.raw.prepare = prepare
  expect([timeline.length, timeline[0].answers.name]).toEqual([30, 'Fern Blog'])
  expect(n).toBeLessThan(2000) // it was 210,000 for 50 replies in a conversation of 400
})

test('a feed made to keep the reader busy is read in no time', async () => {
  const busy = (inside: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:source="https://source.scripting.com/"><channel><title>x</title>${inside}<item><guid>https://a.example/1</guid>${answers('https://b.example/', ' feedTitle="B"')}<description>d</description></item></channel></rss>`
  for (const inside of [`<!-- feedTitle= ${'<![CDATA['.repeat(150_000)} -->`, `<description><![CDATA[${'<!-- '.repeat(200_000)}]]></description>`]) {
    const t = performance.now(), { candidates } = await parseCandidates(busy(inside))
    expect(performance.now() - t).toBeLessThan(1500)
    expect(JSON.parse(candidates[0].normalizedJson).replyContextAuthor).toBe('B')
  }
})

test('two entries with one guid: each says whose post it answers, and the feed stays well-formed', async () => {
  const s = await setup(), root = await s.write(s.ann, 'root'), other = await s.write(s.bob, 'other')
  const item = (to: string, text: string) => `<item><guid isPermaLink="false">same</guid><description>${text}</description>${answers(`${PUB}/post/${to}`)}</item>`
  await s.read(feed(item(root, 'one')), 'f')
  await s.read(feed(item(other, 'two')), 'g', 'https://g.example/feed')
  const items = (s.raw.prepare(`SELECT id FROM logical_items_v2 WHERE origin = 'remote' ORDER BY rowid`).pluck().all() as string[]).map((id) => s.store.snapshot((tx) => tx.projectItem(id, ANY))!)
  const xml = renderCommentsFeed(items[0], items, { publicUrl: PUB, hubUrl: null, rssCloud: false } as never)
  expect([...xml.matchAll(/<source:inReplyTo([^>]*)>/g)].map((m) => m[1])).toEqual([[s.ann, 'Ann'], [s.bob, 'Bob']].map(([w, name]) => ` feedUrl="${PUB}/users/${(w as typeof s.ann).handle}/feed.xml" feedTitle="${name as string}"`))
})

test('an answer read twice: what answers it follows it, and what was removed from one page stays away on the other', async () => {
  const s = await setup(), root = await s.write(s.ann, 'root'), r1 = await s.write(s.bob, 'r1', root), net = new NetworkStore(s.raw)
  for (const [post, who, id] of [[root, s.ann, '1'], [r1, s.bob, '2']] as const) {
    s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'mastodon', ?, ?, '1', 'https://m.example', 'sent', ?, ?, ?)`).run(post, who.id, id, id, `https://m.example/${id}`, T)
    s.raw.prepare(`INSERT INTO network_reads VALUES (?, 'mastodon', 0, 0, ?)`).run(post, T)
    for (const [n, parent, at] of [['9', '2', T], ['10', '9', '2027-01-01T01:00:00.000Z']])
      s.raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, parent_id, person, name, handle, profile, text, url, published_at, state, changed_at) VALUES (?, ?, 'mastodon', 'answer', ?, ?, 'p', 'Paul', 'paul@m.example', 'https://m.example/@paul', 'seen', ?, ?, 'shown', ?)`).run(`a${id}-${n}`, post, n, parent, `https://m.example/@paul/${n}`, at, T)
  }
  // Both copies read both: each stands once, and the second still below the first.
  expect(net.answersIn([r1, root]).map((a) => [a.key, a.parentKey])).toEqual([['a2-9', null], ['a2-10', 'a2-9']])
  expect(net.answersIn([root, r1]).map((a) => [a.key, a.parentKey])).toEqual([['a1-9', r1], ['a1-10', 'a1-9']])
  s.raw.prepare(`UPDATE network_answers SET state = 'removed' WHERE id = 'a2-9'`).run()
  expect(net.answersIn([root]).map((a) => [a.key, a.parentKey])).toEqual([['a1-10', null]])
  s.raw.prepare(`UPDATE network_answers SET state = 'shown'`).run()
})

test('For you: a mention in a reply to somebody else says whom that answers', async () => {
  const s = await setup()
  await s.read(feed(entry(1, 'Long ago')))
  await s.write(s.bob, `hey @${s.ann.handle}`, s.idOf('https://f.example/1'))
  expect((await s.get('/me/for-you', s.ann.cookie)).entries).toMatchObject([{ why: 'mention', yours: null, item: { answers: { name: 'Fern Blog', text: 'Long ago' } } }])
})

test('the first post of a conversation says it too, when it answers a page; a guest is named in no feed', async () => {
  const s = await setup()
  await s.read(feed(entry(1, 'No spying', answers('https://news.example/5', ' feedTitle="News"'))))
  const first = s.idOf('https://f.example/1'), mine = await s.write(s.ann, 'true', first)
  const nodes = (await s.get(`/post/${mine}/thread`)).nodes
  expect(nodes.map((n: any) => n.item.answers?.name)).toEqual(['News', 'Fern Blog'])
  expect(nodes[1].item.answers.start).toMatchObject({ name: 'News', url: 'https://news.example/5' })
  const post = await s.write(s.bob, 'here only'), reply = await s.write(s.ann, 'yes', post), feedOf = () => s.store.snapshot((tx) => tx.projectItem(reply, ANY))!.parentFeed
  expect(feedOf()).toMatchObject({ handle: s.bob.handle })
  s.raw.prepare(`UPDATE posts SET local_only = 1 WHERE id = ?`).run(post)
  expect(feedOf()).toBeNull()
})
