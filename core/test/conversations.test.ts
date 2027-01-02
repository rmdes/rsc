// One conversation on every RSC: what a site tells in the comments feed of a post, and what a connected one shows of it.
import { parseFeed } from 'feedsmith'
import { expect, test } from 'vitest'
import { createTeller } from '../src/conversations/teller.ts'
import { createConversationWorker } from '../src/conversations/worker.ts'
import { readConversation } from '../src/conversations/read.ts'
import { withoutTexts } from '../src/conversations/texts.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { makeTestApp } from './approval-helper.ts'

const A = 'https://a.example', B = 'https://b.example', T = '2027-01-01T00:00:00.000Z'
const at = (min: number) => new Date(Date.parse(T) + min * 60_000).toISOString()

async function site(publicUrl: string) {
  const t = await makeTestApp({ publicUrl }), raw = t.repo.raw
  const person = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, T)
    raw.prepare(`UPDATE users SET display_name = ?, handle = ? WHERE id = ?`).run(name, name.toLowerCase(), user.id)
    return { id: user.id, cookie }
  }
  const write = async (who: { cookie: string }, content: string, inReplyTo?: string, answers?: string) =>
    ((await (await t.app.request('/posts', { method: 'POST', headers: { cookie: who.cookie, 'content-type': 'application/json', origin: publicUrl }, body: JSON.stringify({ content, inReplyTo, answers }) })).json()) as { post: { id: string } }).post.id
  const sent = (post: string, page: string, name: string, over: object = {}, state = 'shown') => {
    t.webmentions.apply({ postId: post, source: page, read: { kind: 'reply', page, site: new URL(page).hostname, authorName: name, authorUrl: `${new URL(page).origin}/`, content: `<p>${name} says</p>`, publishedAt: at(1), picture: `${new URL(page).origin}/me.jpg`, ...over } as never, now: T })
    raw.prepare(`UPDATE webmentions SET state = ? WHERE page = ?`).run(state, page)
    return raw.prepare(`SELECT id FROM webmentions WHERE page = ?`).pluck().get(page) as string
  }
  const copied = (post: string, who: { id: string }, remote: string) => {
    raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state, remote_id, url, sent_at) VALUES (?, 'bluesky', ?, ?, 'did:plc:ann', 'https://pds.example', 'sent', ?, ?, ?)`).run(post, who.id, remote, `at://did:plc:ann/app.bsky.feed.post/${remote}`, `https://bsky.app/profile/did:plc:ann/post/${remote}`, T)
    raw.prepare(`INSERT INTO network_reads VALUES (?, 'bluesky', 0, 0, ?)`).run(post, T)
  }
  const there = (post: string, n: string, name: string, over: { parent?: string; state?: string; min?: number } = {}) =>
    raw.prepare(`INSERT INTO network_answers (id, post_id, network, kind, remote_id, parent_id, person, name, handle, profile, text, url, published_at, state, changed_at) VALUES (?, ?, 'bluesky', 'answer', ?, ?, 'did:plc:paul', ?, 'paul.example', 'https://bsky.app/profile/did:plc:paul', ?, ?, ?, ?, ?)`)
      .run(`n${n}`, post, `at://did:plc:paul/app.bsky.feed.post/${n}`, over.parent ? `at://did:plc:paul/app.bsky.feed.post/${over.parent}` : null, name, `${name} & co`, `https://bsky.app/profile/did:plc:paul/post/${n}`, at(over.min ?? 2), over.state ?? 'shown', T)
  const get = async (path: string, cookie?: string) => t.app.request(path, { headers: cookie ? { cookie } : {} })
  const xml = async (path: string) => (await get(path)).text()
  // Who stands below whom.
  const thread = async (id: string) => {
    const { nodes, responses } = (await (await get(`/post/${id}/thread`)).json()) as { nodes: { item: any }[]; responses: { replies: any[] } }, names = new Map<string, string>()
    for (const n of nodes) names.set(n.item.id, n.item.content.replace(/<[^>]+>/g, ''))
    for (const r of responses.replies) names.set(r.id, r.authorName)
    return { nodes, replies: responses.replies, tree: responses.replies.map((r) => `${r.authorName} < ${names.get(r.postId) ?? '?'}`).sort() }
  }
  return { ...t, raw, person, write, sent, copied, there, get, xml, thread }
}

// B is connected to A, and reads its feed of all posts.
async function two() {
  const a = await site(A), b = await site(B), ann = await a.person('Ann'), root = await a.write(ann, 'root'), asked: string[] = []
  b.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES ('a', ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`).run(`${A}/users/rss.xml`, T)
  b.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES ('a', 'approved', ?, ?)`).run(T, T)
  const fetchFn = (async (u: string | URL | Request) => { const { pathname, search } = new URL(String(u)); asked.push(pathname + search); return a.app.request(pathname + search) }) as never
  let clock = Date.parse(T)
  const worker = createConversationWorker({ store: b.conversations, now: () => new Date(clock), fetchFeed: async (url) => {
    const res = await (fetchFn as (u: string) => Promise<Response>)(url)
    return res.ok ? { kind: 'page', html: await res.text(), url } : res.status === 404 ? { kind: 'gone' } : { kind: 'unreachable', why: '' }
  } })
  const poll = async () => {
    await createAcquisition({ db: b.db, fetchFn, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => new Date(clock).toISOString() }).acquireSource('a', { kind: 'scheduled' }, undefined)
    drainReconciliation({ store: b.store, now: () => new Date(clock).toISOString() })
    for (let claim = b.store.claimOrphanWork(); claim; claim = b.store.claimOrphanWork()) b.store.adoptOrphans({ claim, now: new Date(clock).toISOString(), limit: 50 }) // a reply can come before its post
    await worker.runDue()
  }
  const here = (id: string) => b.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(`${A}/post/${id}`) as string
  return { a, b, ann, root, poll, here, asked, worker, later: (ms: number) => (clock += ms) }
}

test('the comments feed of a post carries what is shown below it, each with its author, and the way on to what answers that', async () => {
  const a = await site(A), ann = await a.person('Ann'), root = await a.write(ann, 'root')
  a.copied(root, ann, 'copy')
  const w = a.sent(root, 'https://w.example/1', 'Wim', { content: '<p>Hi <b>there</b></p><script>x</script>' })
  a.sent(root, 'https://x.example/2', 'Waits', {}, 'waiting')
  a.there(root, '1', 'Paul'); a.there(root, '2', 'Pia', { parent: '1', min: 3 }); a.there(root, '3', 'Gone', { state: 'removed' })
  const yup = await a.write(ann, 'yup', root, w), feed = await a.xml(`/post/${root}/comments.xml`), items = (parseFeed(feed).feed as any).items as any[]
  expect(items.map((i) => [i.guid.value, i.source.title, i.source.url, i.description, i.sourceNs.inReplyTo.value])).toEqual([
    [`${A}/post/${yup}`, 'Ann', `${A}/users/ann/feed.xml`, '<p>yup</p>', `${A}/post/${root}`],
    ['https://bsky.app/profile/did:plc:paul/post/1', 'Paul', 'https://bsky.app/profile/did:plc:paul/rss', '<p>Paul &amp; co</p>', `${A}/post/${root}`],
    ['https://w.example/1', 'Wim', 'https://w.example/', '<p>Hi <b>there</b></p>', `${A}/post/${root}`],
  ])
  expect(feed).toContain(`<rsc:author network="bluesky" handle="@paul.example" url="https://bsky.app/profile/did:plc:paul"/>`)
  expect(feed).toContain(`<rsc:answers>https://w.example/1</rsc:answers>`)
  expect(feed).not.toMatch(/Waits|Gone|<script/)
  // What answers Paul, as the feed says: a walker finds it, and the post's own feed counts the direct ones.
  const next = /<source:comments count="1" feedUrl="([^"]+\?answer=[^"]+)"/.exec(feed)![1]
  expect((parseFeed(await a.xml(next.slice(A.length))).feed as any).items).toMatchObject([{ source: { title: 'Pia' }, sourceNs: { inReplyTo: { value: 'https://bsky.app/profile/did:plc:paul/post/1' } } }])
  expect((await a.get(`/post/${root}/comments.xml?answer=no`)).status).toBe(404)
  const own = await a.xml('/users/ann/feed.xml')
  expect(own).toMatch(new RegExp(`<source:comments count="3" feedUrl="${A}/post/${root}/comments.xml" rsc:version="\\w{12}"/>`))
  // In no feed of posts.
  for (const path of ['/users/ann/feed.xml', '/users/rss.xml']) expect(await a.xml(path)).not.toMatch(/Wim|Paul/)
})

test('a connected site shows the same conversation; what is removed there goes, and a new answer comes', async () => {
  const s = await two(), { a, b, ann, root } = s
  a.copied(root, ann, 'copy')
  const w = a.sent(root, 'https://w.example/1', 'Wim')
  a.there(root, '1', 'Paul'); a.there(root, '2', 'Pia', { parent: '1', min: 3 })
  await a.write(ann, 'yup', root, w)
  await s.poll()
  const id = s.here(root), { tree, replies, nodes } = await b.thread(id)
  expect(tree).toEqual(['Paul < root', 'Pia < Paul', 'Wim < root'])
  const yup = nodes.find((n) => n.item.content.includes('yup'))!.item
  expect(replies.find((r) => r.authorName === 'Wim')).toMatchObject({ far: true, page: 'https://w.example/1', site: 'w.example', picture: 'https://w.example/me.jpg', answers: [yup.id] })
  expect(replies.find((r) => r.authorName === 'Paul')).toMatchObject({ network: 'bluesky', handle: '@paul.example', content: '<p>Paul &amp; co</p>' })
  expect((await b.thread(yup.id)).nodes.find((n) => n.item.id === yup.id)!.item.answers).toMatchObject({ name: 'Wim', text: 'Wim says' })
  // Nowhere else: no timeline, no feed.
  for (const path of ['/timeline', '/timeline?federated=true', '/users/rss.xml', `/post/${id}/comments.xml`]) expect(await b.xml(path)).not.toMatch(/Wim|Paul/)
  // Nothing new, nothing asked.
  const n = s.asked.length
  await s.poll()
  expect(s.asked.slice(n).filter((p) => p.includes('comments'))).toEqual([])
  a.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  a.there(root, '4', 'New', { min: 9 })
  await s.poll()
  expect((await b.thread(id)).tree).toEqual(['New < root', 'Paul < root', 'Pia < Paul'])
  a.raw.prepare(`UPDATE network_answers SET state = 'removed'`).run()
  await s.poll()
  expect([(await b.thread(id)).tree, b.raw.prepare(`SELECT count(*) FROM conversations`).pluck().get()]).toEqual([[], 0])
})

test('what left the feed is asked for once a day; a post that is gone takes its answers along', async () => {
  const s = await two(), { a, b, root } = s
  a.sent(root, 'https://w.example/1', 'Wim')
  await s.poll()
  const id = s.here(root)
  a.raw.prepare(`UPDATE webmentions SET state = 'hidden'`).run()
  s.later(3_600_000)
  expect([await s.worker.runDue(), (await b.thread(id)).tree]).toEqual([0, ['Wim < root']])
  s.later(86_400_000)
  expect([await s.worker.runDue(), (await b.thread(id)).tree]).toEqual([1, []])
})

test('left out: what this site has itself, whoever an admin blocked, what an admin hid; and all of it once the site is connected no more', async () => {
  const s = await two(), { a, b, root } = s, boss = await b.admin(), bob = await b.person('Bob')
  a.sent(root, 'https://w.example/1', 'Wim'); a.sent(root, 'https://x.example/2', 'Xia'); a.sent(root, `${B}/post/123`, 'Own')
  a.copied(root, s.ann, 'copy'); a.there(root, '1', 'Paul')
  await s.poll()
  const id = s.here(root), names = async () => (await b.thread(id)).replies.map((r) => r.authorName).sort()
  expect(await names()).toEqual(['Paul', 'Wim', 'Xia'])
  // Bob's reply here has the answer from Bluesky too.
  const mine = await b.write(bob, 'mine', id)
  b.copied(mine, bob, 'b'); b.there(mine, '1', 'Paul')
  expect(await names()).toEqual(['Wim', 'Xia'])
  b.raw.prepare(`UPDATE network_answers SET state = 'removed'`).run()
  expect(await names()).toEqual(['Wim', 'Xia'])
  expect((await b.send('POST', '/admin/webmentions/rules', boss, { action: 'block', site: 'x.example' })).status).toBe(200)
  expect(await names()).toEqual(['Wim'])
  // Hidden by an admin, also after the site says it again; and shown again.
  const wim = 'https://w.example/1', hide = (hidden: boolean, cookie = boss) => b.send('POST', '/admin/conversations/hidden', cookie, { address: wim, hidden })
  expect((await hide(true, bob.cookie)).status).toBe(403)
  expect((await hide(true)).status).toBe(200)
  s.later(86_400_000)
  await s.worker.runDue()
  expect(await names()).toEqual([])
  expect((await (await b.send('GET', '/admin/conversations/hidden', boss)).json()).answers).toMatchObject([{ address: wim, name: 'Wim', text: 'Wim says', post: id }])
  // Connected no more: all goes, but not what the admin had decided.
  const governed = (to: string) => b.raw.prepare(`UPDATE remote_sources_v2 SET governance = ?`).run(to)
  governed('blocked')
  s.later(3 * 86_400_000)
  await s.worker.runDue()
  expect(b.raw.prepare(`SELECT count(*) FROM conversation_answers`).pluck().get()).toBe(0)
  governed('allowed')
  await s.poll()
  expect(await names()).toEqual([])
  await hide(false)
  expect(await names()).toEqual(['Wim'])
})

test('only connected sites, only of their own posts, and only by RSC\'s own mark', async () => {
  const s = await two(), { b } = s, read = async (id: string, url: string, body: string) => {
    b.raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`).run(id, url, T)
    await createAcquisition({ db: b.db, fetchFn: (async () => new Response(body)) as never, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => T }).acquireSource(id, { kind: 'scheduled' }, undefined)
  }
  const item = (guid: string, mark: string, at = `${new URL(guid).origin}/c.xml`) => `<item><guid>${guid}</guid><description>x</description><source:comments count="1" feedUrl="${at}"${mark}/></item>`
  const feed = (items: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:source="https://source.scripting.com/" xmlns:rsc="https://github.com/rmdes/rsc/ns"><channel><title>x</title>${items}</channel></rss>`
  await read('c', 'https://c.example/feed', feed(item('https://c.example/post/1', ' rsc:version="aaa"')))
  await read('a', `${A}/users/rss.xml`, feed(item('https://other.example/post/1', ' rsc:version="aaa"') + item(`${A}/post/2`, '') + item(`${A}/post/../admin`, ' rsc:version="aaa"') + item(`${A}/post/3`, ' rsc:version="aaa"', 'https://inside.test/x')))
  expect(b.raw.prepare(`SELECT address, feed_url FROM conversations`).all()).toEqual([{ address: `${A}/post/3`, feed_url: `${A}/post/3/comments.xml` }]) // never the address the feed gives
})

test('a comments feed made to harm: addresses, rounds, and markup in a text', async () => {
  const item = (guid: string, to: string, more = '') => `<item><guid>${guid}</guid><source url="javascript:x">N</source><description>t</description><pubDate>never</pubDate><source:inReplyTo>${to}</source:inReplyTo>${more}</item>`
  const doc = `<?xml version="1.0"?><rss version="2.0" xmlns:source="https://source.scripting.com/" xmlns:rsc="https://github.com/rmdes/rsc/ns"><channel><title>x</title>${item('javascript:alert(1)', `${A}/post/1`)}${item('https://p.example/1', 'https://p.example/2')}${item('https://p.example/2', 'https://p.example/1')}${item('https://p.example/3', `${A}/post/1`, '<rsc:author network="evil" url="javascript:x" picture="http://p.example/a.jpg"/>')}<item><guid>https://p.example/4</guid><description><![CDATA[</item><item><rsc:author network="bluesky"/>]]></description></item></channel></rss>`
  const { answers } = readConversation(doc, `${A}/post/1`)
  expect(answers.map((a) => [a.address, a.network, a.profile, a.picture, a.feed, a.publishedAt])).toEqual(['1', '2', '3', '4'].map((n) => [`https://p.example/${n}`, null, null, null, null, '1970-01-01T00:00:00.000Z']))
  // Two that answer each other stand below the post, and nothing goes round.
  const s = await two()
  s.a.sent(s.root, 'https://w.example/1', 'Wim')
  await s.poll()
  s.b.conversations.save({ address: `${A}/post/${s.root}`, feedUrl: '', version: s.b.raw.prepare(`SELECT version FROM conversations`).pluck().get() as string, attempts: 0 }, { answers, replies: [] }, T)
  expect((await s.b.thread(s.here(s.root))).tree).toEqual(['N < root', 'N < root', 'N < root', 'p.example < root'])
})

test('a reply from a third site, which only the first one knows, comes along', async () => {
  const s = await two(), { a, b, root } = s, C = 'https://c.example'
  a.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES ('c', ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`).run(`${C}/users/cyd/feed.xml`, T)
  const body = `<?xml version="1.0"?><rss version="2.0" xmlns:source="https://source.scripting.com/"><channel><title>Cyd</title><item><guid>${C}/post/1</guid><link>${C}/post/1</link><pubDate>Fri, 01 Jan 2027 00:05:00 GMT</pubDate><description>from c</description><source:inReplyTo>${A}/post/${root}</source:inReplyTo></item></channel></rss>`
  await createAcquisition({ db: a.db, fetchFn: (async () => new Response(body)) as never, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => T }).acquireSource('c', { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: a.store, now: () => T })
  await s.poll()
  expect((await b.thread(s.here(root))).replies).toMatchObject([{ authorName: 'Cyd', page: `${C}/post/1`, site: 'c.example', network: null, content: 'from c' }])
  a.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE origin = 'remote'`).run(T)
  await s.poll()
  expect((await b.thread(s.here(root))).tree).toEqual([])
})

// What the review of this found.
const entry = (guid: string, to: string, more = '', by = '<source url="https://n.example/">N</source>') => `<item><guid>${guid}</guid>${by}<description>t ${guid}</description><source:inReplyTo>${to}</source:inReplyTo>${more}</item>`
const comments = (items: string) => `<?xml version="1.0"?><rss version="2.0" xmlns:source="https://source.scripting.com/" xmlns:rsc="https://github.com/rmdes/rsc/ns"><channel><title>x</title>${items}</channel></rss>`
const give = (s: Awaited<ReturnType<typeof two>>, items: string, post = s.root) => {
  const address = `${A}/post/${post}`
  s.b.raw.prepare(`INSERT OR IGNORE INTO conversations (address, feed_url, version, due_at) VALUES (?, '', 'v', '9999')`).run(address)
  s.b.conversations.save({ address, feedUrl: '', version: s.b.raw.prepare(`SELECT version FROM conversations WHERE address = ?`).pluck().get(address) as string, attempts: 0 }, readConversation(comments(items), address), T)
}

test('a site says only of its own posts what they answer', async () => {
  const s = await two(), { b, root } = s, bob = await b.person('Bob')
  await s.poll()
  const id = s.here(root), mine = await b.write(bob, 'mine', id), says = (reply: string) => entry(reply, `${A}/post/${root}`, '<rsc:answers>https://evil.example/1</rsc:answers>')
  give(s, entry('https://evil.example/1', `${A}/post/${root}`) + says(`${B}/post/${mine}`) + says('https://c.example/post/5'))
  expect(b.raw.prepare(`SELECT count(*) FROM conversation_replies`).pluck().get()).toBe(0)
  expect((await b.thread(mine)).nodes.find((n) => n.item.id === mine)!.item.answers).toMatchObject({ name: 'Ann' })
})

test('the blocks of an admin hold for a whole site, a deleted feed, and somebody that a bridge names', async () => {
  const s = await two(), { b, root } = s
  await s.poll()
  const by = (feed: string, name: string) => `<source url="${feed}">${name}</source>`, to = `${A}/post/${root}`
  give(s, entry('https://c.example/post/1', to, '', by('https://c.example/users/cyd/feed.xml', 'Cyd')) + entry('https://d.example/1', to, '', by('https://d.example/feed', 'Dee'))
    + entry('https://brid.gy/comment/bluesky/did:plc:ann/x/y', to, '<rsc:author network="bluesky" handle="@paul.example" url="https://bsky.app/profile/paul.example"/>', by('https://bsky.app/profile/paul.example/rss', 'Paul')))
  const names = async () => (await b.thread(s.here(root))).replies.map((r) => r.authorName).sort()
  expect(await names()).toEqual(['Cyd', 'Dee', 'Paul'])
  b.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES ('c', 'https://c.example/users/rss.xml', 'aggregate', 'enabled', 'blocked', 'admin_federation', NULL, 0, ?)`).run(T)
  expect(await names()).toEqual(['Dee', 'Paul'])
  const mine = await b.write(await b.person('Bob'), 'mine')
  b.there(mine, '9', 'Paul')
  b.raw.prepare(`INSERT INTO network_blocks (member_id, network, person, name, created_at) VALUES (NULL, 'bluesky', 'did:plc:paul', 'Paul', ?)`).run(T)
  expect(await names()).toEqual(['Dee'])
})

test('an answer stays when its page is here for another reason; told of two posts it stands once, as the earlier one\'s site has it, and is hidden once', async () => {
  const s = await two(), { b, a, ann, root } = s, second = await a.write(ann, 'second', root)
  a.sent(root, 'https://w.example/1', 'Wim')
  await s.poll()
  const id = s.here(root), body = comments('<item><guid>https://w.example/1</guid><link>https://w.example/1</link><description>on my blog</description></item>')
  b.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at) VALUES ('w', 'https://w.example/feed', 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`).run(T)
  await createAcquisition({ db: b.db, fetchFn: (async () => new Response(body)) as never, lookupFn: async () => [{ address: '93.184.216.34' }], now: () => T }).acquireSource('w', { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: b.store, now: () => T })
  expect((await b.thread(id)).tree).toEqual(['Wim < root'])
  // The other one says it earlier, and says something else.
  give(s, entry('https://w.example/1', `${A}/post/${second}`, '<pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>', '<source url="https://w.example/">False</source>'), second)
  expect((await b.thread(id)).replies.map((r) => r.authorName)).toEqual(['Wim'])
  b.conversations.hide('https://w.example/1', true, T)
  expect((await b.thread(id)).replies).toEqual([])
})

test('what the page of the post does not show is not told: what answers a reply that was deleted', async () => {
  const a = await site(A), ann = await a.person('Ann'), root = await a.write(ann, 'root'), reply = await a.write(ann, 'reply', root)
  a.copied(root, ann, 'copy'); a.copied(reply, ann, 'r')
  a.there(root, '1', 'Paul'); a.there(root, '2', 'Pia', { min: 3 })
  a.raw.prepare(`UPDATE network_answers SET parent_id = 'at://did:plc:ann/app.bsky.feed.post/r' WHERE id = 'n1'`).run()
  a.raw.prepare(`UPDATE network_answers SET parent_id = 'at://did:plc:paul/app.bsky.feed.post/1' WHERE id = 'n2'`).run()
  const deep = () => a.xml(`/post/${root}/comments.xml?deep=1`)
  expect(await deep()).toMatch(/Paul[\s\S]*Pia|Pia[\s\S]*Paul/)
  await a.send('DELETE', `/posts/${reply}`, ann.cookie)
  expect(await deep()).not.toMatch(/Paul|Pia/)
})

test('a reply to somebody on Bluesky changes the mark, and the other site places it', async () => {
  const s = await two(), { a, b, ann, root } = s
  a.copied(root, ann, 'copy'); a.there(root, '1', 'Paul')
  const mark = async () => /rsc:version="(\w+)"/.exec(await a.xml('/users/ann/feed.xml'))![1], before = await mark()
  a.raw.prepare(`INSERT INTO network_replies (post_id, answer) VALUES (?, 'n1')`).run(await a.write(ann, 'to you', root))
  expect(await mark()).not.toBe(before)
  await s.poll()
  const { replies, nodes } = await b.thread(s.here(root))
  expect(replies).toMatchObject([{ authorName: 'Paul', answers: [nodes.find((n) => n.item.content.includes('to you'))!.item.id] }])
})

test('the reader: a guid that is no address, a #, the posts of the site itself, and who is on a network', () => {
  const post = `${A}/post/1`, own = Array.from({ length: 220 }, (_, i) => entry(`${A}/post/o${i}`, post)).join('')
  const { answers } = readConversation(comments(own + `<item><guid isPermaLink="false">tag:x,1</guid><link>https://t.example/1</link><description>t</description></item>` + entry('https://day.example/1#n1', post) + entry('https://day.example/1#n2', 'https://day.example/1#n1')
    + entry('https://evil.example/1', post, '<rsc:author network="bluesky" handle="@bob" url="https://bsky.app/profile/bob"/>') + entry('https://m.example/@paul/9', post, '<rsc:author network="mastodon" handle="@paul@m.example" url="https://m.example/@paul"/>')), post)
  expect(answers.map((a) => [a.address, a.parent, a.network])).toEqual([['https://t.example/1', null, null], ['https://day.example/1#n1', null, null], ['https://day.example/1#n2', 'https://day.example/1#n1', null], ['https://evil.example/1', null, null], ['https://m.example/@paul/9', null, 'mastodon']])
})

test('a very long chain stands on the page all the same, and a text made to keep the server busy does not', async () => {
  const s = await two(), chain = Array.from({ length: 150 }, (_, i) => entry(`https://p.example/${i}`, i ? `https://p.example/${i - 1}` : `${A}/post/${s.root}`)).join('')
  await s.poll()
  give(s, chain)
  const { replies } = await s.b.thread(s.here(s.root)), at = new Map(replies.map((r) => [r.id, r.postId])), deep = (id: string): number => (at.has(id) ? 1 + deep(at.get(id)!) : 0)
  expect(replies).toHaveLength(150)
  expect(Math.max(...replies.map((r) => deep(r.id)))).toBeLessThan(40)
  for (const text of [`<![CDATA[${'<!--'.repeat(300_000)}]]>${'y'.repeat(1_000_000)}`, '<![CDATA['.repeat(200_000)]) {
    const t = performance.now()
    withoutTexts(text)
    expect(performance.now() - t).toBeLessThan(300)
  }
})

test('how often is asked: not of a paused site, not for a post that is not here, less and less while nothing changes, and a full hour puts all off at once', async () => {
  const s = await two(), { a, b, root } = s, due = () => b.raw.prepare(`SELECT due_at FROM conversations`).pluck().get() as string
  a.sent(root, 'https://w.example/1', 'Wim')
  await s.poll()
  const days: number[] = []
  let now = Date.parse(T)
  for (let i = 0; i < 7; i++) {
    const wait = Date.parse(due()) - now
    days.push(wait / 86_400_000)
    now = s.later(wait)
    await s.worker.runDue()
  }
  expect(days).toEqual([1, 2, 4, 8, 16, 30, 30])
  const n = s.asked.length
  b.raw.prepare(`UPDATE remote_sources_v2 SET operation = 'paused'`).run()
  s.later(40 * 86_400_000)
  await s.worker.runDue()
  expect([s.asked.length, (await b.thread(s.here(root))).tree]).toEqual([n, ['Wim < root']])
  b.raw.prepare(`UPDATE remote_sources_v2 SET operation = 'enabled'`).run()
  b.raw.prepare(`DELETE FROM conversations`).run()
  for (let i = 0; i < 300; i++) b.raw.prepare(`INSERT INTO conversations (address, feed_url, version, due_at) VALUES (?, ?, 'v', ?)`).run(`${A}/post/none${i}`, `${A}/post/none${i}/comments.xml`, T)
  for (let i = 0; i < 5; i++) { s.later(86_400_000); await s.worker.runDue() }
  expect([s.asked.length, b.raw.prepare(`SELECT count(*) FROM conversations`).pluck().get()]).toEqual([n, 0])
})

test('the same answer on Mastodon, with the number of another server and by a bridge, stands once', async () => {
  const s = await two(), { a, b, root } = s, bob = await b.person('Bob'), paul = 'https://mastodon.social/@paul', bridge = 'https://brid.gy/comment/mastodon/@bob@indie.example/1/'
  a.copied(root, s.ann, 'copy'); a.there(root, '71', 'Paul'); a.there(root, '72', 'Paul again', { min: 3 })
  a.raw.transaction(() => {
    a.raw.pragma('defer_foreign_keys = ON')
    for (const t of ['post_copies', 'network_answers', 'network_reads']) a.raw.prepare(`UPDATE ${t} SET network = 'mastodon'`).run()
  })()
  a.raw.prepare(`UPDATE network_answers SET profile = ?, url = ? || '/' || substr(id, 2)`).run(paul, paul)
  await s.poll()
  const id = s.here(root), names = async () => (await b.thread(id)).replies.map((r) => r.authorName).sort(), mine = await b.write(bob, 'mine', id)
  expect(await names()).toEqual(['Paul', 'Paul again'])
  b.sent(mine, 'https://w.example/claims', 'Somebody', { authorUrl: paul, publishedAt: at(3) }) // any page can name any author
  expect(await names()).toEqual(['Paul', 'Paul again', 'Somebody'])
  b.sent(mine, `${bridge}9071`, 'By bridge', { authorUrl: paul, publishedAt: at(2) })
  expect(await names()).toEqual(['By bridge', 'Paul again', 'Somebody'])
})

test('a change of what is shown below a post pushes its author\'s feed once, and nothing else does', async () => {
  const a = await site(A), ann = await a.person('Ann'), bob = await a.person('Bob'), one = await a.write(ann, 'one'), two = await a.write(ann, 'two'), his = await a.write(bob, 'his')
  let clock = Date.parse(T)
  const pushed: string[] = [], now = () => new Date(clock), change = (sql: string) => a.raw.prepare(sql).run(now().toISOString())
  const teller = createTeller({ raw: a.raw, told: a.told, push: async (e) => void pushed.push(e.handle), now })
  const look = async () => { clock += 5000; await teller.look(); return pushed.splice(0).sort() }
  expect(await look()).toEqual([])
  clock += 1000
  a.sent(one, 'https://w.example/1', 'Wim'); a.sent(two, 'https://w.example/2', 'Wim'); a.sent(his, 'https://w.example/3', 'Waits', {}, 'waiting')
  change(`UPDATE webmentions SET changed_at = ?`)
  expect(await look()).toEqual(['ann', 'bob']) // after a start nobody knows what was told before
  expect(await look()).toEqual([])
  change(`UPDATE webmentions SET state = 'shown', changed_at = ? WHERE state = 'waiting'`)
  expect(await look()).toEqual(['bob'])
  change(`UPDATE webmentions SET changed_at = ?`) // touched, but the same
  expect(await look()).toEqual([])
  change(`UPDATE webmentions SET state = 'hidden', changed_at = ? WHERE page = 'https://w.example/1'`)
  expect(await look()).toEqual(['ann'])
  a.raw.prepare(`UPDATE webmentions SET state = 'shown', changed_at = ? WHERE page = 'https://w.example/1'`).run(new Date(clock - 1).toISOString()) // saved after the look, with a time before it
  expect(await look()).toEqual(['ann'])
  a.raw.prepare(`UPDATE posts SET local_only = 1 WHERE id = ?`).run(two)
  change(`UPDATE webmentions SET state = 'hidden', changed_at = ? WHERE page = 'https://w.example/2'`)
  expect(await look()).toEqual([])
})
