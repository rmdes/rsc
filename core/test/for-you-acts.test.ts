// Likes, reposts, bookmarks and answers to events in "For you" (spec 2027-01-02-for-you-acts).
import { afterEach, expect, test, vi } from 'vitest'
import { Hono } from 'hono'
import { mountForYouRoutes } from '../src/api/for-you-routes.ts'
import { NetworkStore } from '../src/networks/store.ts'
import { PUB } from './approval-helper.ts'
import { at, itemId, naming, person, receive, seen, site, write } from './for-you-helper.ts'

type Does = 'like' | 'repost' | 'bookmark' | 'quote' | 'rsvp'
const DOES = ['like', 'repost', 'bookmark', 'rsvp'] as const
const urlOf = (post: string) => `${PUB}/post/${post}`

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

async function setup() {
  const t = await site(), { raw } = t.repo, net = new NetworkStore(raw)
  const member = (id: string, name: string) => { person(raw, id); raw.prepare(`UPDATE users SET display_name = ? WHERE id = ?`).run(name, id) }
  for (const [id, name] of [['bob', 'Bob'], ['cleo', 'Cleo'], ['dan', 'Dan']]) member(id, name)
  raw.prepare(`UPDATE users SET display_name = 'Ann' WHERE id = 'ann'`).run()
  const act = async (who: string, does: Does, post: string, minute: number, content = '') =>
    t.store.createAct({ author: (await t.repo.getUser(who))!, act: { does, about: urlOf(post), ...(does === 'rsvp' && { answer: 'yes' as const }) }, content, now: at(minute) })!.id
  const event = (post: string) => { raw.prepare(`INSERT INTO post_events (post_id, event) VALUES (?, '{"start":"2099-01-23","end":null,"place":null}')`).run(post); return post }
  const prove = (who: string, url: string) => raw.prepare(`INSERT INTO profile_links (user_id, position, url, verified_at) VALUES (?, (SELECT count(*) FROM profile_links), ?, ?)`).run(who, url, at(0))
  const web = (post: string, page: string, kind: string, minute: number, over: { name?: string; state?: string; content?: string; answer?: string } = {}) => {
    raw.prepare(`INSERT INTO webmentions (id, post_id, source, page, site, kind, author_name, author_url, content, published_at, changed_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`)
      .run(`w:${page}`, post, page, page, new URL(page).host, kind, over.name ?? 'Greg', over.content ?? '', at(minute), at(minute), over.state ?? 'shown')
    if (over.answer) raw.prepare(`INSERT INTO webmention_answers VALUES (?, ?, ?)`).run(`w:${page}`, over.answer, at(minute))
    return page
  }
  const feed = (host: string, does: Does, post: string, minute: number, words = '') =>
    receive(t, minute, [{ id: 'a', text: does === 'rsvp'
      ? `<p><data class="p-rsvp" value="yes">Going</data> to <a class="u-in-reply-to" href="${urlOf(post)}">x</a></p>${words}`
      : `<p><a class="u-${does === 'quote' ? 'quotation' : does}-of" href="${urlOf(post)}">x</a></p>${words}` }], `${host}/feed.xml`)
  const fed = (host: string) => raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(`https://${host}/post/a`) as string
  const there = (post: string, network: string, kind: 'like' | 'share', name: string, minute: number, state = 'shown') =>
    raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, person, name, handle, profile, published_at, state, changed_at) VALUES (@id, @post, @network, @kind, @name, @name, @name, 'mia@m.test', 'https://m.test/@mia', @t, @state, @t)`)
      .run({ id: `n:${network}:${kind}:${name}`, post, network, kind, name, t: at(minute), state })
  // The page as web gets it, for Paul.
  const app = new Hono()
  mountForYouRoutes(app, { store: t.store, networks: net, authed: async (c, next) => { c.set('coreUser', (await t.repo.getUser(c.req.header('x-who') ?? 'paul'))!); c.set('sessionIsAnonymous', false); await next() } })
  const get = async (before: string | null = null, who = 'paul') => {
    const r = await app.request(`/me/for-you${before ? `?before=${before}` : ''}`, { headers: { 'x-who': who } })
    expect(r.status).toBe(200)
    return await r.json() as { entries: any[]; nextCursor: string | null; asOf: string | null; seenAt: string | null }
  }
  const number = (who = 'paul') => t.store.snapshot((tx) => tx.countForYou(who))
  const told = (e: any) => (e.why === 'acts' ? `${e.acts.does} ${e.acts.newest} ${e.acts.count}` : `${e.why} ${(e.item ?? e.response ?? { id: e.there?.key }).id}`)
  const news = async (who = 'paul') => (await get(null, who)).entries.map(told)
  return { ...t, raw, net, member, act, event, prove, web, feed, fed, there, get, number, news }
}

test.each(DOES)('%s: a line for a member, a feed and a website', async (does) => {
  const s = await setup(), ways = [
    (post: string) => s.act('ann', does, post, 5),
    (post: string) => s.feed('fern.example', does, post, 5),
    (post: string) => s.web(post, 'https://greg.example/1', does === 'rsvp' ? 'reply' : does, 5, does === 'rsvp' ? { answer: 'maybe' } : {}),
  ]
  const people = [
    { name: 'Ann', from: null, handle: '@ann', site: null, url: '/u/ann', picture: null }, { name: 'Peer', from: 'web', site: 'fern.example' }, { name: 'Greg', from: 'web', site: 'greg.example' },
  ]
  for (const [i, way] of ways.entries()) {
    const post = await write(s, 'paul', `mine ${i}`, 1)
    if (does === 'rsvp') s.event(post)
    await way(post)
    const e = (await s.get()).entries.find((x) => x.yours?.id === post)
    expect(e).toEqual({
      why: 'acts', arrivedAt: at(5), item: null, response: null, there: null, yours: { id: post, text: `mine ${i}`, start: null },
      acts: { does, newest: people[i].name, count: 1, people: [expect.objectContaining(people[i])], ...(does === 'rsvp' && { said: { yes: i < 2 ? 1 : 0, maybe: i < 2 ? 0 : 1, no: 0 } }) },
    })
  }
  expect(s.number()).toBe(0)
})

test('likes and shares on Mastodon and Bluesky', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  s.there(post, 'mastodon', 'like', 'Mia', 3)
  s.there(post, 'bluesky', 'like', 'Tom', 4)
  s.there(post, 'bluesky', 'share', 'Mia', 5)
  s.there(post, 'bluesky', 'share', 'Waits', 6, 'waiting')
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'mastodon', 'paul', 'f', '1', 's', 'sent', 'r', 'u', ?), (?, 'bluesky', 'paul', 'f', 'did:x', 's', 'sent', 'r', 'u', ?)`).run(post, at(1), post, at(1))
  s.raw.prepare(`INSERT INTO network_reads VALUES (?, 'mastodon', 4, 0, ?), (?, 'bluesky', 0, 0, ?)`).run(post, at(1), post, at(1))
  expect(await s.news()).toEqual(['repost Mia 1', 'like Tom 5']) // the network knows of three more
  expect((await s.get()).entries[1].acts.people.map((p: any) => [p.name, p.from])).toEqual([['Mia', 'mastodon'], ['Tom', 'bluesky']])
  s.net.setMode('paul', 'off')
  expect(await s.news()).toEqual([])
  expect(s.number()).toBe(0)
})

test('many on one post are one line, which a new one brings up again', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  await s.act('ann', 'like', post, 1); await s.act('bob', 'like', post, 9); await s.act('cleo', 'like', post, 5)
  const reply = await write(s, 'ann', 'an answer', 10, post)
  const page = await s.get()
  expect(page.entries.map((e) => e.arrivedAt)).toEqual([at(10), at(9)])
  expect(await s.news()).toEqual([`reply ${reply}`, 'like Bob 3'])
  await s.act('dan', 'like', post, 11)
  expect(await s.news()).toEqual(['like Dan 4', `reply ${reply}`])
  expect([s.number(), (await s.get()).asOf]).toEqual([1, at(11)])
  // Seen up to the line: nothing is new.
  seen(s, 11)
  expect((await s.get()).seenAt).toBe(at(11))
  expect(s.number()).toBe(0)
})

test('the newest is among the people also when many others stand before them, and is that person', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  const like = (i: number, minute: number, name: string) => { s.web(post, `https://w${i}.example/1`, 'like', minute, { name }); return `w:https://w${i}.example/1` }
  for (let i = 1; i <= 130; i++) like(i, 500 - i, `W${i}`)
  // Published long ago, approved only now: the last one under the post.
  const late = like(131, 0, '')
  s.raw.prepare(`UPDATE webmentions SET changed_at = ? WHERE id = ?`).run(at(900), late)
  const [{ acts }] = (await s.get()).entries
  expect([acts.newest, acts.count, acts.people.length, acts.people.at(-1)]).toEqual(['w131.example', 131, 20, expect.objectContaining({ name: 'w131.example', site: 'w131.example' })])
})

test('not there: one\'s own, who waits, what is hidden, blocked, taken back or still waits', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  s.prove('paul', 'https://www.paul.example/')
  await s.act('paul', 'like', post, 2)
  s.web(post, 'https://paul.example/1', 'like', 2)
  await s.feed('paul.example', 'like', post, 2)
  s.web(post, 'https://w.example/1', 'like', 2, { state: 'waiting' })
  s.web(post, 'https://w.example/2', 'like', 2, { state: 'hidden' })
  person(s.raw, 'eve', false)
  await s.act('eve', 'like', post, 2)
  expect(await s.news()).toEqual([])
  const like = await s.act('ann', 'like', post, 3)
  expect(await s.news()).toEqual(['like Ann 1'])
  s.store.deleteLocalPost({ postId: like, actor: { kind: 'author' }, now: at(4) })
  expect(await s.news()).toEqual([])
  // By feed, without words and with: hidden by an admin, then from a blocked source.
  await s.feed('fern.example', 'like', post, 5)
  await s.feed('moss.example', 'quote', post, 6, '<p>So true.</p>')
  expect([await s.news(), s.number()]).toEqual([[`act ${s.fed('moss.example')}`, 'like Peer 1'], 1])
  const govern = (to: string) => s.raw.prepare(`UPDATE remote_sources_v2 SET governance = ?`).run(to)
  govern('blocked')
  expect([await s.news(), s.number()]).toEqual([[], 0])
  govern('allowed')
  for (const host of ['fern.example', 'moss.example']) s.store.hideItem({ command: { actorScope: 'administrator', actorId: 'boss', commandId: host, requestFingerprint: host }, logicalItemId: s.fed(host), category: 'spam', note: null, now: at(8) })
  expect([await s.news(), s.number()]).toEqual([[], 0])
})

test('no answer to what is no event, and no like of a like without words', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), hers = await write(s, 'ann', 'hers', 1)
  await s.act('ann', 'rsvp', post, 2)
  await s.act('bob', 'rsvp', post, 2, 'Sure')
  await s.feed('fern.example', 'rsvp', post, 2)
  const like = await s.act('paul', 'like', hers, 2)
  s.raw.prepare(`INSERT INTO item_acts (logical_item_id, does, about, about_key, words, by_feed) SELECT id, 'like', @url, about_key(@url), 0, 1 FROM logical_items_v2 WHERE id = @hers`).run({ url: urlOf(like), hers })
  expect([await s.news(), s.number()]).toEqual([[], 0])
  // The webmention of an answer with words is the reply it was.
  s.web(post, 'https://fern.example/post/a', 'reply', 3, { content: '<p>Sure</p>', answer: 'yes' })
  expect([await s.news(), s.number()]).toEqual([['reply w:https://fern.example/post/a'], 1])
})

test('with words it is an entry, in the number and in no line', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1))
  const ids = [await s.act('ann', 'quote', post, 2, 'So true'), await s.act('bob', 'rsvp', post, 3, 'I bring cake'), await s.act('cleo', 'like', post, 4, 'Lovely')]
  await s.feed('fern.example', 'quote', post, 5, '<p>Words</p>')
  await s.feed('moss.example', 'rsvp', post, 6, '<p>Words</p>')
  await s.feed('reed.example', 'like', post, 7, '<p>Words</p>')
  const entries = (await s.get()).entries
  expect(entries.map((e) => [e.why, e.act, e.item.id, e.yours])).toEqual([
    ['act', { does: 'like' }, s.fed('reed.example'), null], ['act', { does: 'rsvp' }, s.fed('moss.example'), null], ['act', { does: 'quote' }, s.fed('fern.example'), null],
    ['act', { does: 'like' }, ids[2], null], ['act', { does: 'rsvp' }, ids[1], null], ['act', { does: 'quote' }, ids[0], null],
  ])
  expect(entries[5].item.act).toMatchObject({ does: 'quote', item: { id: post } })
  expect(s.number()).toBe(6)
  // Others do the same without words.
  await s.act('dan', 'like', post, 8)
  await s.act('dan', 'rsvp', post, 9)
  expect((await s.news()).slice(0, 2)).toEqual(['rsvp Dan 1', 'like Dan 1'])
  expect(s.number()).toBe(6)
})

test('a like that gets its words later is news then', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), like = await s.act('ann', 'like', post, 2)
  seen(s, 5)
  await s.act('ann', 'like', post, 7, 'Lovely')
  expect((await s.get()).entries.map((e) => [e.why, e.item?.id, e.arrivedAt])).toEqual([['act', like, at(7)]])
  expect(s.number()).toBe(1)
})

test('a quote that names the member is a mention, once; so is a like', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), quote = await s.act('ann', 'quote', post, 2, 'So true, @paul')
  const names = (id: string, minute: number) => s.raw.prepare(`INSERT INTO mentions (logical_item_id, user_id, created_at) VALUES (?, 'paul', ?)`).run(id, at(minute))
  await s.feed('fern.example', 'quote', post, 3, `<p>${naming('paul')}</p>`)
  names(s.fed('fern.example'), 3)
  expect([await s.news(), s.number()]).toEqual([[`mention ${s.fed('fern.example')}`, `mention ${quote}`], 2])
  const like = await s.act('bob', 'like', post, 4)
  names(like, 4)
  expect((await s.news())[0]).toBe(`mention ${like}`)
  // It says what it does with a post of the member, and of nobody else's.
  const hers = await s.act('bob', 'quote', await write(s, 'ann', 'hers', 1), 5, 'Look, @paul'), plain = await write(s, 'ann', 'hi @paul', 6)
  expect((await s.get()).entries.map((e) => [e.item.id, e.act?.does])).toEqual([[plain, undefined], [hers, undefined], [like, 'like'], [s.fed('fern.example'), 'quote'], [quote, 'quote']])
})

test('the own post is named by its title, where it has one that does not stand in its words', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', '', 1))
  const text = async (title: string, content: string) => {
    s.raw.prepare(`UPDATE posts SET title = ?, content = ? WHERE id = ?`).run(title, content, post)
    return (await s.get()).entries[0].yours.text
  }
  await s.act('ann', 'rsvp', post, 2)
  expect(await text('Fern walk', '')).toBe('Fern walk')
  expect(await text('Fern walk', 'Bring boots')).toBe('Fern walk')
  expect(await text('Bring boots…', 'Bring boots, and a map')).toBe('Bring boots, and a map')
  expect([...await text('word '.repeat(60), 'x')].length).toBeLessThanOrEqual(140)
})

test('an answer with words by webmention is a reply, and in no line also when others answer', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1))
  s.web(post, 'https://greg.example/1', 'reply', 2, { content: '<p>With my dog</p>', answer: 'yes' })
  expect([await s.news(), s.number()]).toEqual([['reply w:https://greg.example/1'], 1])
  await s.act('ann', 'rsvp', post, 3)
  expect(await s.news()).toEqual(['rsvp Ann 1', 'reply w:https://greg.example/1'])
  // Its feed knows no words of it: what the page says stays an entry, and waits if it has to.
  await s.feed('moss.example', 'rsvp', post, 4)
  s.web(post, 'https://moss.example/post/a', 'reply', 5, { content: '<p>Late</p>', answer: 'yes' })
  expect((await s.news()).filter((n) => n.startsWith('reply'))).toHaveLength(2)
  s.raw.prepare(`UPDATE webmentions SET state = 'waiting' WHERE site = 'moss.example'`).run()
  expect(s.webmentions.countWaiting('paul')).toBe(1)
})

test('by feed and by webmention: once, under the name and with the picture of one person', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1))
  const both = async (host: string, does: Does, kind: string, minute: number, words = '') => {
    await s.feed(host, does, post, minute, words)
    s.web(post, `https://${host}/post/a`, kind, minute + 10, { name: 'Another name', content: words, ...(does === 'rsvp' && { answer: 'yes' }) })
  }
  await both('fern.example', 'quote', 'mention', 2, '<p>So true</p>')
  await both('moss.example', 'rsvp', 'reply', 3, '<p>I come</p>')
  expect([await s.news(), s.number()]).toEqual([[`act ${s.fed('moss.example')}`, `act ${s.fed('fern.example')}`], 2])
  await both('reed.example', 'like', 'like', 4)
  const [line] = (await s.get()).entries
  expect(line).toMatchObject({ arrivedAt: at(4), acts: { newest: 'Peer', count: 1, people: [{ name: 'Peer', site: 'reed.example' }] } })
  await both('iris.example', 'rsvp', 'reply', 5)
  // Of answers the latest counts, as on the page of the event, which has this name too.
  expect((await s.get()).entries[0]).toMatchObject({ arrivedAt: at(5), acts: { does: 'rsvp', newest: 'Another name', count: 1, people: [{ name: 'Another name' }], said: { yes: 1, maybe: 0, no: 0 } } })
})

test('a like here and its copy on the member\'s own website: once, when it was given here', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), like = await s.act('ann', 'like', post, 2), copy = 'https://ann.example/likes/1'
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'site', 'ann', 'f', 'https://ann.example/', 's', 'sent', 'r', ?, ?)`).run(like, copy, at(2))
  s.raw.prepare(`INSERT OR IGNORE INTO site_addresses (post_id, url) VALUES (?, ?)`).run(like, copy)
  s.web(post, copy, 'like', 30, { name: 'Ann Other' })
  expect((await s.get()).entries).toMatchObject([{ arrivedAt: at(2), acts: { newest: 'Ann', count: 1, people: [{ name: 'Ann', from: null }] } }])
})

test('what a feed brought does not wait as a webmention; when the feed goes, it waits', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1))
  const waiting = () => [s.webmentions.list('paul', { state: 'waiting', limit: 50 }).items.length, s.webmentions.countWaiting('paul')]
  const kinds = [['like', 'like'], ['repost', 'repost'], ['bookmark', 'bookmark'], ['quote', 'mention'], ['rsvp', 'reply']] as const
  for (const [i, [does, kind]] of kinds.entries()) {
    await s.feed(`f${i}.example`, does, post, 2, does === 'quote' ? '<p>x</p>' : '')
    s.web(post, `https://f${i}.example/post/a`, kind, 3, { state: 'waiting', ...(does === 'rsvp' && { answer: 'yes' }) })
  }
  expect(waiting()).toEqual([0, 0])
  s.web(post, 'https://other.example/post/a', 'like', 3, { state: 'waiting' })
  expect(waiting()).toEqual([1, 1])
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked'`).run()
  expect(waiting()).toEqual([6, 6])
})

test('by a bridge, and read on Mastodon as well: what waits there does not wait here too', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), page = 'https://brid.gy/like/mastodon/@paul@m.test/7/5'
  s.web(post, page, 'like', 2, { state: 'waiting' })
  s.raw.prepare(`INSERT INTO webmention_bridged (webmention_id, network, there_id) VALUES (?, 'mastodon', '5')`).run(`w:${page}`)
  const waiting = () => s.webmentions.countWaiting('paul')
  expect(waiting()).toBe(1)
  s.there(post, 'mastodon', 'like', '5', 3, 'waiting')
  expect([waiting(), s.webmentions.list('paul', { state: 'waiting', limit: 5 }).items]).toEqual([0, []])
  s.net.setMode('paul', 'off')
  expect(waiting()).toBe(1)
})

test('one\'s own like on Mastodon or Bluesky is no news, by a bridge neither', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'mastodon', 'paul', 'f', '5', 'https://m.test', 'sent', '7', 'u', ?), (?, 'bluesky', 'paul', 'f', 'did:plc:paul', 'https://pds.test', 'sent', 'r', 'u', ?)`).run(post, at(1), post, at(1))
  const bridge = (network: string, id: string, path: string, minute: number) => {
    const page = `https://brid.gy/like/${network}/${path}/${id}`
    s.web(post, page, 'like', minute, { name: `${network} ${id}` })
    s.raw.prepare(`INSERT INTO webmention_bridged (webmention_id, network, there_id) VALUES (?, ?, ?)`).run(`w:${page}`, network, id)
  }
  bridge('mastodon', '5', '@paul@m.test/7', 2)
  bridge('bluesky', 'did:plc:paul', 'did:plc:paul/r', 3)
  expect(await s.news()).toEqual([])
  bridge('mastodon', '5', '@x@other.test/7', 4) // number 5 of another server
  bridge('bluesky', 'did:plc:mia', 'did:plc:paul/r', 5)
  expect(await s.news()).toEqual(['like bluesky did:plc:mia 2'])
})

test('a line whose people cannot be read is left out, and the page stays', async () => {
  const s = await setup(), log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const a = await write(s, 'paul', 'a', 1), b = await write(s, 'paul', 'b', 1)
  await s.act('ann', 'like', a, 2); await s.act('bob', 'like', b, 3)
  vi.spyOn(s.store, 'rowsOf').mockImplementationOnce(() => { throw new Error('broken') })
  expect(await s.news()).toEqual(['like Ann 1'])
  expect(log).toHaveBeenCalledTimes(1)
  expect(await s.news()).toEqual(['like Bob 1', 'like Ann 1'])
})

test('entries and lines over two pages: no gap, none twice', async () => {
  const s = await setup(), root = await write(s, 'paul', 'root', 1), want: string[] = []
  for (let i = 0; i < 31; i++) {
    if (i % 2) want.push(await write(s, 'ann', `${i}`, 10 + Math.floor(i / 4), root))
    else {
      const post = await write(s, 'paul', `p${i}`, 2)
      await s.act('ann', 'like', post, 10 + Math.floor(i / 4))
      want.push(post)
    }
  }
  const first = await s.get(), second = await s.get(first.nextCursor)
  expect([first.entries.length, second.entries.length, second.nextCursor]).toEqual([30, 1, null])
  expect([...first.entries, ...second.entries].map((e) => (e.why === 'acts' ? e.yours.id : e.item.id)).sort()).toEqual([...want].sort())
  expect(s.number()).toBe(15)
})

test('a member who waits again is in no reply, mention, entry or line', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  await write(s, 'ann', 'an answer', 2, post); await write(s, 'ann', 'hi @paul', 3); await s.act('ann', 'quote', post, 4, 'So true'); await s.act('ann', 'like', post, 5)
  expect((await s.news()).map((n) => n.split(' ')[0])).toEqual(['like', 'act', 'mention', 'reply'])
  s.raw.prepare(`UPDATE users SET approved_at = NULL WHERE id = 'ann'`).run()
  expect([await s.news(), s.number()]).toEqual([[], 0])
})

test('a quote by feed without words is an entry all the same', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  await s.feed('fern.example', 'quote', post, 2)
  expect(s.raw.prepare(`SELECT does, words FROM item_acts`).get()).toEqual({ does: 'quote', words: 0 })
  expect([await s.news(), s.number()]).toEqual([[`act ${s.fed('fern.example')}`], 1])
})

test.each(['https://', 'http://www.'])('by webmention first and by feed later: nothing is new again (%s)', async (start) => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1))
  const ways = [['like', 'like', '', ''], ['quote', 'mention', '', '<p>So true</p>'], ['rsvp', 'reply', 'yes', '<p>I come</p>'], ['rsvp', 'reply', 'yes', '']] as const
  for (const [i, [, kind, answer, content]] of ways.entries()) s.web(post, `${start}f${i}.example/post/a`, kind, 5, { content, ...(answer && { answer }) })
  seen(s, 6)
  for (const [i, [does, , , content]] of ways.entries()) await s.feed(`f${i}.example`, does, post, 35, content)
  expect([(await s.get()).entries.map((e) => e.arrivedAt), s.number()]).toEqual([[at(5), at(5), at(5), at(5)], 0])
  expect((await s.news()).sort()).toEqual([`act ${s.fed('f1.example')}`, `act ${s.fed('f2.example')}`, 'like Peer 1', 'rsvp Peer 1'].sort())
  // One that only waited was no news yet.
  s.web(post, `${start}f9.example/post/a`, 'like', 7, { state: 'waiting' })
  await s.feed('f9.example', 'like', post, 40)
  expect((await s.get()).entries[0]).toMatchObject({ arrivedAt: at(40), acts: { does: 'like', count: 2 } })
})

test('a like by a bridge that RSC then reads on Mastodon itself is not new again', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), page = 'https://brid.gy/like/mastodon/@paul@m.test/7/5'
  s.web(post, page, 'like', 2, { name: 'Mia' })
  s.raw.prepare(`INSERT INTO webmention_bridged (webmention_id, network, there_id) VALUES (?, 'mastodon', '5')`).run(`w:${page}`)
  s.raw.prepare(`UPDATE webmentions SET author_url = 'https://m.test/@mia'`).run()
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'mastodon', 'paul', 'f', '1', 'https://m.test', 'sent', '7', 'u', ?)`).run(post, at(1))
  s.raw.prepare(`INSERT INTO network_reads VALUES (?, 'mastodon', 1, 0, ?)`).run(post, at(1))
  expect((await s.get()).entries).toMatchObject([{ arrivedAt: at(2), acts: { newest: 'Mia' } }])
  s.there(post, 'mastodon', 'like', 'Mia', 40)
  expect((await s.get()).entries).toMatchObject([{ arrivedAt: at(2), acts: { newest: 'Mia', count: 1, people: [{ from: 'mastodon' }] } }])
})

// A feed of other people's posts: its entries have addresses of other sites.
const planet = (s: Awaited<ReturnType<typeof setup>>, host: string, minute: number, link: string, text: string) => {
  s.raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', ?)`).run(`${host}/feed.xml`, `https://${host}/feed.xml`, at(0))
  return receive(s, minute, [{ id: 'x', text, link }], `${host}/feed.xml`)
}

test('one\'s own post through somebody else\'s feed is no news', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), does = (how: string, words: string) => `<p><a class="u-${how}-of" href="${urlOf(post)}">x</a></p>${words}`
  s.prove('paul', 'https://paul.example/')
  await planet(s, 'planet.example', 2, 'https://paul.example/7', does('like', ''))
  await planet(s, 'other.example', 3, 'https://www.paul.example/8', does('quotation', '<p>So true</p>'))
  expect(s.raw.prepare(`SELECT does FROM item_acts ORDER BY does`).pluck().all()).toEqual(['like', 'quote'])
  expect([await s.news(), s.number()]).toEqual([[], 0])
})

test('the same like in two feeds is one, from when the first came', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  await s.feed('fern.example', 'like', post, 5)
  await planet(s, 'planet.example', 30, 'https://fern.example/post/a', `<p><a class="u-like-of" href="${urlOf(post)}">x</a></p>`)
  expect(s.raw.prepare(`SELECT count(*) FROM item_acts`).pluck().get()).toBe(2)
  expect((await s.get()).entries).toMatchObject([{ arrivedAt: at(5), acts: { count: 1, people: [{}] } }])
})

test.each(['accept', 'allow'])('what waits with the networks is not let in by a wider yes: %s', async (how) => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), page = 'https://brid.gy/like/mastodon/@paul@m.test/7/5', other = 'https://brid.gy/like/mastodon/@paul@m.test/7/6'
  s.webmentions.setMode('paul', 'hold')
  for (const [p, id] of [[page, '5'], [other, '6']]) {
    s.web(post, p, 'like', 2, { state: 'waiting' })
    s.raw.prepare(`INSERT INTO webmention_bridged (webmention_id, network, there_id) VALUES (?, 'mastodon', ?)`).run(`w:${p}`, id)
  }
  s.there(post, 'mastodon', 'like', '5', 3, 'waiting')
  s.raw.prepare(`INSERT INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES ('paul', 'allow', 'site', 'brid.gy', '', ?)`).run(at(1))
  s.raw.prepare(`INSERT OR REPLACE INTO webmention_modes (user_id, mode) VALUES ('paul', ?)`).run(how === 'accept' ? 'hold' : 'accept')
  if (how === 'accept') s.webmentions.setMode('paul', 'accept')
  else s.webmentions.addSiteRule('paul', 'paul', { action: 'allow', site: 'brid.gy', now: at(4) })
  expect(s.raw.prepare(`SELECT page, state FROM webmentions ORDER BY page`).all()).toEqual([{ page, state: 'waiting' }, { page: other, state: 'shown' }])
})

test('an answer with words that is changed is new again, as one without is', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1)), answer = await s.act('ann', 'rsvp', post, 2, 'I bring cake'), quote = await s.act('bob', 'quote', post, 3, 'So true')
  seen(s, 5)
  s.store.createAct({ author: (await s.repo.getUser('ann'))!, act: { does: 'rsvp', about: urlOf(post), answer: 'no' }, content: 'My knee!', now: at(7) })
  s.store.editLocalPost({ postId: quote, authorId: 'bob', content: 'So very true', now: at(8) })
  expect([(await s.get()).entries.map((e) => [e.item.id, e.arrivedAt]), s.number()]).toEqual([[[answer, at(7)], [quote, at(3)]], 1])
})

test('two people of one name: the newest is the one who came last', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1))
  for (const [kind, over] of [['like', {}], ['reply', { answer: 'yes' }]] as const) {
    for (let i = 1; i <= 30; i++) s.web(post, `https://w${i}.example/${kind}`, kind, 100 + (kind === 'like' ? -i : i), { name: i === 1 || i === 30 ? 'Greg' : `W${i}`, ...over })
    s.raw.prepare(`UPDATE webmentions SET changed_at = ? WHERE page = ?`).run(at(900), `https://w30.example/${kind}`)
  }
  for (const e of (await s.get()).entries) {
    expect([e.acts.newest, e.acts.people.length]).toEqual(['Greg', 20])
    expect(e.acts.people.filter((p: any) => p.name === 'Greg').map((p: any) => p.site), e.acts.does).toEqual(['w1.example', 'w30.example'])
    expect(Object.keys(e.acts.people[0]).sort()).toEqual(['from', 'handle', 'name', 'picture', 'site', 'url'])
  }
})

test('a line whose newest cannot be read is left out, and the page stays', async () => {
  const s = await setup(), log = vi.spyOn(console, 'error').mockImplementation(() => {}), post = await write(s, 'paul', 'mine', 1), reply = await write(s, 'ann', 'an answer', 2, post)
  await s.feed('fern.example', 'like', post, 3)
  s.raw.prepare(`UPDATE observation_versions_v2 SET normalized_json = '{'`).run()
  expect(await s.news()).toEqual([`reply ${reply}`])
  expect(log).toHaveBeenCalledTimes(1)
})

test('words that only the feed has are new, though a webmention told the rest before', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1))
  s.web(post, 'https://fern.example/post/a', 'like', 5)
  s.web(post, 'https://moss.example/post/a', 'reply', 5, { answer: 'yes' })
  expect((await s.news()).sort()).toEqual(['like Greg 1', 'rsvp Greg 1'])
  seen(s, 6)
  await s.feed('fern.example', 'like', post, 35, '<p>Lovely</p>')
  await s.feed('moss.example', 'rsvp', post, 36, '<p>I bring cake</p>')
  expect([(await s.get()).entries.map((e) => [e.why, e.arrivedAt]), s.number()]).toEqual([[['act', at(36)], ['act', at(35)]], 2])
})

test('a reply by webmention first and by feed later is new once', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1)
  s.web(post, 'https://peer.test/post/r', 'reply', 5, { content: '<p>Hi</p>' })
  seen(s, 6)
  await receive(s, 35, [{ id: 'r', text: 'Hi', replyTo: post }])
  expect([(await s.get()).entries.map((e) => [e.why, e.item?.id, e.arrivedAt]), s.number()]).toEqual([[['reply', itemId(s, 'r'), at(5)]], 0])
})

test('an answer by a bridge first and read on the network later is new once', async () => {
  const s = await setup(), post = await write(s, 'paul', 'mine', 1), page = 'https://brid.gy/comment/mastodon/@paul@m.test/7/117'
  s.web(post, page, 'reply', 6, { content: '<p>Hi</p>' })
  s.raw.prepare(`INSERT INTO webmention_bridged (webmention_id, network, there_id) VALUES (?, 'mastodon', '117')`).run(`w:${page}`)
  seen(s, 7)
  s.raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, person, name, handle, profile, text, url, published_at, state, changed_at)
    VALUES ('a', ?, 'mastodon', 'answer', '117', 'mia', 'Mia', 'mia@m.test', 'https://m.test/@mia', 'Hi', 'https://m.test/1', @t, 'shown', @t)`).run(post, { t: at(40) })
  expect([(await s.get()).entries.map((e) => [e.there?.key, e.arrivedAt]), s.number()]).toEqual([[['a', at(6)]], 0])
})

test('an answer by both ways that changes brings the line up again, and only then', async () => {
  const s = await setup(), post = s.event(await write(s, 'paul', 'mine', 1)), page = 'https://fern.example/post/a'
  s.webmentions.setMode('paul', 'accept')
  s.raw.prepare(`INSERT INTO webmention_rules (owner_id, action, covers, site, author_url, created_at) VALUES ('paul', 'allow', 'site', 'fern.example', '', ?)`).run(at(1))
  const sent = (answer: 'yes' | 'no', minute: number) => s.webmentions.apply({ postId: post, source: page, now: at(minute), read: { kind: 'reply', page, site: 'fern.example', authorName: 'Rosa', authorUrl: '', content: '', publishedAt: at(2), answer, wordless: true } })
  const when = async () => (await s.get()).entries.map((e) => [e.arrivedAt, e.acts.said])
  await s.feed('fern.example', 'rsvp', post, 5)
  sent('yes', 20)
  expect(await when()).toEqual([[at(5), { yes: 1, maybe: 0, no: 0 }]])
  sent('no', 50)
  expect((await when())[0][0]).toBe(at(50))
  sent('no', 60)
  expect((await when())[0][0]).toBe(at(50))
})

test.each(['', 'so true'])('made here and come back by the feed of its author\'s own site: once (%s)', async (words) => {
  const s = await setup(), mine = await write(s, 'paul', 'mine', 1), does = words ? 'quote' : 'like'
  const here = await s.act('ann', does, mine, 2, words), copy = 'https://ann.example/post/a'
  s.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'site', 'ann', 'f', 'https://ann.example/', 's', 'sent', 'r', ?, ?)`).run(here, copy, at(2))
  s.raw.prepare(`INSERT OR IGNORE INTO site_addresses (post_id, url) VALUES (?, ?)`).run(here, copy)
  await s.feed('ann.example', does, mine, 30, words)
  expect(s.fed('ann.example')).toBeTruthy()
  const { entries } = await s.get()
  expect(entries.map((e) => [e.why, e.arrivedAt])).toEqual([[words ? 'act' : 'acts', at(2)]])
  expect(await s.number()).toBe(words ? 1 : 0)
})
