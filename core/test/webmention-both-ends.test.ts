// Two sites that do not follow each other talk by webmention: two apps, each with its own
// database, and between them only what one can fetch from the other.
import { test, expect } from 'vitest'
import { mf2 } from 'microformats-parser'
import { createPhotoFetcher } from '../src/cards/photo.ts'
import { createPageFetcher, JSON_ANSWER } from '../src/domain/fetch-page.ts'
import { readPageEndpoint, readPageResponse } from '../src/domain/read-page.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createSender } from '../src/webmentions/send.ts'
import { createWebmentionWorker } from '../src/webmentions/worker.ts'
import type { LogicalItemDto } from '../src/logical/types.ts'
import type { ListedResponse } from '../src/webmentions/store.ts'
import { asLogicalThread, logicalToEntry, placeholderToEntry, threadResponses } from '../../web/src/lib/logical-types.ts'
import { makeTestApp } from './approval-helper.ts'
import { postPage } from './post-page.ts'

const lookupFn = async () => [{ address: '93.184.216.34' }]
type Site = Awaited<ReturnType<typeof site>>

async function site(publicUrl: string, internet: typeof fetch, clock: () => Date, person: string) {
  const web = { fetchFn: internet, lookupFn, isTombstoned: () => false }
  const fetchPage = createPageFetcher(web)
  const t = await makeTestApp({ publicUrl, profiles: {
    fetchPage, fetchJson: createPageFetcher(web, JSON_ANSWER), fetchPicture: createPhotoFetcher(web, { minBytes: 0, maxOpen: 3 }),
    checker: { check: async () => {}, sweep: async () => 0 },
  } })
  const cookie = await t.register(`${person}@x.test`)
  const { user } = await t.me(cookie)
  t.repo.people.stampApproved(user.id, clock().toISOString())
  const worker = createWebmentionWorker({
    store: t.webmentions, publicUrl, now: clock, readPageResponse,
    fetchPage,
    notify: createSender({ fetchFn: internet, lookupFn, readPageEndpoint }),
  })

  const thread = async (id: string) => {
    const res = await t.app.request(`/post/${id}/thread`)
    const env = asLogicalThread(await res.json()) as ReturnType<typeof asLogicalThread> & { responses: unknown; webmentionEndpoint: string | null }
    const entries = env.nodes.map((n) => (n.kind === 'item' ? logicalToEntry(n.item) : placeholderToEntry(n)))
    return { status: res.status, rootId: env.rootId ?? id, entries, replies: threadResponses(env.responses).replies, webmentionEndpoint: env.webmentionEndpoint }
  }
  // As nginx and web answer a stranger.
  const answer = async (url: URL, init?: RequestInit): Promise<Response> => {
    if (url.pathname === '/webmention') return t.app.request('/webmention', init)
    if (url.pathname.startsWith('/users/')) return t.app.request(url.pathname)
    if (!url.pathname.startsWith('/post/')) return new Response(null, { status: 404 }) // profile pages are not copied here
    const postId = url.pathname.replace('/post/', '')
    const { status, entries, ...page } = await thread(postId)
    const { goes = [] } = await (await t.app.request(`/post/${postId}/thread`)).json() as { goes?: { url: string }[] }
    return new Response(postPage({ ...page, postId, thread: entries, goes }), { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
  }
  const ok = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await t.send(method, path, cookie, body)
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return await res.json() as T
  }
  const list = async (state: string) => (await ok<{ items: ListedResponse[] }>('GET', `/me/webmentions?state=${state}`)).items
  return {
    ...t, call: ok, whoami: async () => (await t.me(cookie)).user, worker, answer, thread, list, author: `${publicUrl}/u/${user.handle}`,
    write: async (content: string, to: { inReplyTo?: string; answers?: string; quote?: string; replyPage?: { card: string } } = {}) => (await ok<{ post: { id: string } }>('POST', '/posts', { content, ...to })).post.id,
    act: async (does: string, post: string) => (await ok<{ id: string }>('POST', '/acts', { does, post })).id,
    lookUp: (url: string) => ok<{ kind: string; card: NonNullable<LogicalItemDto['pageCard']> }>('POST', '/me/page-cards', { url }),
    edit: (id: string, content: string) => ok('PATCH', `/posts/${id}`, { content }),
    remove: (id: string) => ok('DELETE', `/posts/${id}`),
    approve: async () => { for (let r; (r = (await list('waiting'))[0]);) await ok('POST', `/me/webmentions/${r.id}`, { action: 'approve', changedAt: r.changedAt }) },
  }
}

// The item is on a third site's feed. That is how a member of one site can come across a post of
// the other and reply to it, though neither site follows the other.
// Follows the other site's member, and reads their feed again on every call.
async function readFeed(s: Site, of: Site, internet: typeof fetch): Promise<void> {
  const now = new Date().toISOString(), url = of.author.replace('/u/', '/users/') + '/feed.xml'
  s.repo.raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at)
     VALUES ('friend', ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?) ON CONFLICT DO NOTHING`,
  ).run(url, now)
  await createAcquisition({ db: s.db, fetchFn: internet, lookupFn }).acquireSource('friend', { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: s.store, now: () => new Date().toISOString() })
}

async function readElsewhere(s: Site, link: string): Promise<string> {
  const now = new Date().toISOString()
  s.repo.raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, created_at)
     VALUES ('planet', 'https://planet.example/feed', 'single_publisher', 'enabled', 'allowed', 'admin_federation', NULL, 0, ?)`,
  ).run(now)
  const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>Planet</title><item><guid>${link}</guid><link>${link}</link><description>d</description></item></channel></rss>`
  const engine = createAcquisition({ db: s.db, fetchFn: (async () => new Response(feed)) as unknown as typeof fetch, lookupFn, now: () => now })
  await engine.acquireSource('planet', { kind: 'scheduled' }, undefined)
  drainReconciliation({ store: s.store, now: () => now })
  return s.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE key = ?`).pluck().get(link) as string
}

async function twoSites() {
  let ahead = 0
  const clock = () => new Date(Date.now() + ahead)
  const asked: string[] = []
  const notices: Record<string, string>[] = []
  const internet = (async (address: string, init?: RequestInit) => {
    const url = new URL(address)
    asked.push(`${init?.method ?? 'GET'} ${url.href}`)
    if (init?.method === 'POST') notices.push(Object.fromEntries(new URLSearchParams(String(init.body))))
    return (url.host === 'a.test' ? a : b).answer(url, init)
  }) as unknown as typeof fetch
  const a = await site('https://a.test', internet, clock, 'ann')
  const b = await site('https://b.test', internet, clock, 'bob')
  // The half minute a post waits, then everything either site has to do about it.
  const settle = async () => {
    ahead += 31_000
    while (await a.worker.runDue() + await b.worker.runDue()) { /* one's notice is the other's job */ }
  }
  return { a, b, asked, notices, settle, internet }
}

test('reply, approve, answer, edit and delete between two sites that do not follow each other', async () => {
  const { a, b, asked, settle } = await twoSites()
  const everywhere = async (s: Site) => JSON.stringify([
    await (await s.app.request('/timeline')).json(), await (await s.app.request('/users/rss.xml')).text(),
  ])

  const post = await b.write('What do you grow?')
  const postAtB = `https://b.test/post/${post}`
  const reply = await a.write('Beans, **mostly**', { inReplyTo: await readElsewhere(a, postAtB) })
  const replyAtA = `https://a.test/post/${reply}`
  await settle()

  // It waits, and only Bob can see it.
  expect(await b.list('waiting')).toMatchObject([{ postId: post, kind: 'reply', page: replyAtA, site: 'a.test', authorUrl: a.author, content: expect.stringContaining('<strong>mostly</strong>') }])
  expect((await b.thread(post)).replies).toEqual([])

  await b.approve()
  const [shown] = (await b.thread(post)).replies
  expect(shown).toMatchObject({ postId: post, page: replyAtA, content: expect.stringContaining('Beans') })
  expect(await everywhere(b)).not.toContain('Beans')

  // Bob answers. Ann's site is told and has it waiting under her reply.
  const answer = await b.write('Which kind?', { inReplyTo: post, answers: shown.id })
  const answerAtB = `https://b.test/post/${answer}`
  await settle()
  expect(await a.list('waiting')).toMatchObject([{ postId: reply, kind: 'reply', page: answerAtB, authorUrl: b.author, content: expect.stringContaining('Which kind?') }])
  await a.approve()
  expect((await a.thread(reply)).replies).toMatchObject([{ postId: reply, page: answerAtB }])

  // Ann's page now also holds Bob's answer; only her own words are her reply. She is allowed, so
  // the new text shows without asking again.
  await a.edit(reply, 'Peas, after all')
  await settle()
  const edited = (await b.thread(post)).replies
  expect(edited).toMatchObject([{ id: shown.id, answers: [answer], content: expect.stringContaining('Peas') }])
  expect(edited[0].content).not.toMatch(/Beans|Which kind/)

  // Deleted with an answer under it: Ann's page still stands, as 410.
  await a.remove(reply)
  await settle()
  expect((await b.thread(post)).replies).toEqual([])
  expect((await b.thread(post)).entries.map((e) => e.id)).toEqual([post, answer]) // Bob's answer stays, under his post

  // What was said to Ann went with her reply, so nobody there needs to hear that the answer goes too.
  expect([await a.list('waiting'), await a.list('shown'), await a.list('hidden')]).toEqual([[], [], []])
  await b.remove(answer)
  await settle()
  expect(a.webmentions.failures(10)).toEqual([])
  expect(b.webmentions.failures(10)).toEqual([]) // Ann's page is gone, so it names no address to tell
  // Nobody asked for anything but these pages and the one address.
  expect(new Set(asked)).toEqual(new Set([
    `GET ${postAtB}`, `GET ${answerAtB}`, `GET ${replyAtA}`, 'POST https://a.test/webmention', 'POST https://b.test/webmention',
  ]))
})

test('a member answers a page of a site this one knows nothing of, by its address', async () => {
  const { a, b, notices, settle } = await twoSites()
  const post = `https://a.test/post/${await a.write('Beans, **mostly**')}`

  const { kind, card } = await b.lookUp(post)
  expect(kind).toBe('card')
  expect(card).toMatchObject({ url: post, site: 'a.test', title: null, summary: 'Beans, mostly', author: { name: (await a.whoami()).displayName, url: a.author } })

  const reply = await b.write('Peas here', { replyPage: { card: card.id } })
  const replyAtB = `https://b.test/post/${reply}`
  await settle()
  expect(notices).toEqual([{ source: replyAtB, target: post }])
  expect(await a.list('waiting')).toMatchObject([{ kind: 'reply', page: replyAtB, site: 'b.test', authorUrl: b.author, content: expect.stringContaining('Peas here') }])

  // Bob's page names that same address, and says whose words stand there.
  const [entry] = mf2(await (await b.answer(new URL(replyAtB))).text(), { baseUrl: replyAtB }).items
  expect(entry.properties['in-reply-to']).toMatchObject([{ type: ['h-cite'], properties: { url: [post], content: ['Beans, mostly'], author: [{ properties: { url: [a.author] } }] } }])
})

test.each(['feed', 'webmention'])('likes, reposts, bookmarks and quotes from one site to the other, %s first: seen and counted once there, and taken back', async (first) => {
  const { a, b, notices, settle, internet } = await twoSites()
  const post = await a.write('Beans, **mostly**'), postAtA = `https://a.test/post/${post}`
  await readFeed(b, a, internet)
  const there = b.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(postAtA) as string
  const numbers = async (s: Site, id: string) => ((await (await s.send('POST', '/numbers', '', { posts: [id] })).json()) as { numbers: Record<string, unknown> }).numbers[id]
  const timeline = async () => ((await (await a.app.request('/timeline')).json()) as { timeline: LogicalItemDto[] }).timeline
  const byFeed = () => readFeed(a, b, internet), byMention = async () => { await settle(); await a.approve() }
  const arrive = async () => { for (const way of first === 'feed' ? [byFeed, byMention] : [byMention, byFeed]) await way() }

  const deeds: Record<string, string> = {}
  for (const does of ['like', 'repost', 'bookmark']) deeds[does] = await b.act(does, there)
  deeds.quote = await b.write('Not peas?', { quote: there })
  await arrive()
  expect(notices).toEqual(Object.values(deeds).map((id) => ({ source: `https://b.test/post/${id}`, target: postAtA })))
  for (const s of [a, b]) expect(await numbers(s, s === a ? post : there)).toEqual({ likes: 1, reposts: 1, mine: null })
  // As posts of Bob's on Ann's site, each of its kind; the bare like and bookmark not for everybody.
  const seen = await timeline()
  expect(seen.map((i) => i.postKind).sort()).toEqual(['note', 'quote', 'repost'])
  for (const i of seen.filter((x) => x.act)) expect(i.act).toMatchObject({ url: postAtA, words: i.postKind === 'quote', item: { id: post, text: 'Beans, mostly' } })
  const kinds = a.repo.raw.prepare(`SELECT does, words, by_feed AS byFeed FROM item_acts ORDER BY does`).all()
  expect(kinds).toEqual([['bookmark', 0], ['like', 0], ['quote', 1], ['repost', 0]].map(([does, words]) => ({ does, words, byFeed: 1 })))

  // Without the feed the webmention still says it, and the other way round. What the feed brought first did not wait until then.
  expect(await a.list('waiting')).toEqual([])
  a.repo.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = 'friend'`).run()
  expect((await a.list('waiting')).map((w) => w.kind).sort()).toEqual(first === 'feed' ? ['bookmark', 'like', 'mention', 'repost'] : [])
  await a.approve()
  expect(await numbers(a, post)).toEqual({ likes: 1, reposts: 1, mine: null })
  a.repo.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'allowed' WHERE id = 'friend'`).run()
  a.repo.raw.prepare(`UPDATE webmentions SET state = 'hidden' WHERE kind = 'like'`).run()
  expect(await numbers(a, post)).toEqual({ likes: 1, reposts: 1, mine: null })
  a.repo.raw.prepare(`UPDATE webmentions SET state = 'shown'`).run()

  for (const id of Object.values(deeds)) await b.remove(id)
  await arrive()
  for (const s of [a, b]) expect(await numbers(s, s === a ? post : there)).toEqual({ likes: 0, reposts: 0, mine: null })
  expect((await timeline()).map((i) => i.id)).toEqual([post])
  expect(await a.list('shown')).toEqual([])
})

test('an answer to an event of the other site; a new date and a cancelling are told to it', async () => {
  const { a, b, asked, settle } = await twoSites(), event = { start: '2099-01-23T10:00+01:00', end: null, place: 'Quay' }
  const id = (await b.call<{ post: { id: string } }>('POST', '/posts', { title: 'Walk', event })).post.id, at = `https://b.test/post/${id}`
  const answer = (await a.call<{ id: string }>('POST', '/acts', { does: 'rsvp', answer: 'yes', url: at })).id, answerAt = `https://a.test/post/${answer}`
  await settle()
  await b.approve()
  const goes = async () => (await (await b.app.request(`/post/${id}/thread`)).json() as { goes: { name: string; answer: string; url: string }[] }).goes
  expect(await goes()).toMatchObject([{ answer: 'yes', url: answerAt, site: 'a.test' }])
  // What A has read of the event, for this answer and for somebody else's.
  const card = (state = 'shown') => a.repo.raw.prepare(`INSERT INTO link_cards (logical_item_id, state, queued_at, due_at, kind, asked, url, title, read_at) VALUES (?, ?, '1', '1', 'link', ?, ?, 'Walk', '2098-01-01') ON CONFLICT (logical_item_id) DO UPDATE SET state = excluded.state, read_at = excluded.read_at, kind = excluded.kind, asked = excluded.asked, url = excluded.url, title = excluded.title`).run(answer, state, at, at)
  const state = () => a.repo.raw.prepare(`SELECT state, read_at AS readAt FROM link_cards WHERE logical_item_id = ?`).get(answer)
  for (const change of [() => b.call('PATCH', `/posts/${id}`, { content: '', title: 'Walk', event: { ...event, start: '2099-01-24' } }), () => b.call('POST', `/posts/${id}/cancel`)]) {
    card()
    asked.length = 0
    await change()
    await settle()
    expect(asked).toContain('POST https://a.test/webmention')
    expect(state()).toEqual({ state: 'waiting', readAt: null })
    // It is no mention that waits for a yes.
    expect([await a.list('waiting'), await a.list('shown')]).toEqual([[], []])
  }
  // Also when the event stands on Bob's own website, which knows nothing of this answer.
  b.repo.raw.prepare(`INSERT INTO post_copies (post_id, network, member_id, form, account_id, server, state) VALUES (?, 'site', ?, 'f', 'https://bob.example/', 'https://bob.example', 'sent')`).run(id, (await b.whoami()).id)
  b.repo.raw.prepare(`UPDATE webmention_jobs SET told = 0 WHERE kind = 'send'`).run()
  asked.length = 0
  await b.call('PATCH', `/posts/${id}`, { content: 'Sorry', title: 'Walk' })
  await settle()
  expect(asked).toContain('POST https://a.test/webmention')
  // Another page that links to the answer is a mention, as ever.
  expect(a.webmentions.tellsOfItself(answer, 'https://b.test/post/other', new Date().toISOString())).toBe(false)
})
