import { expect, test, vi } from 'vitest'
import { createAnswers, type CopyThere } from '../src/networks/answers.ts'

const M = 'https://social.example', B = 'https://public.api.bsky.app'
const NOW = Date.parse('2026-12-30T12:00:00.000Z'), T = '2026-12-30T10:00:00.000Z'
const ANN = 'did:plc:ann', MIA = 'did:plc:mia', TOM = 'did:plc:tom'
const uri = (did: string, key: string) => `at://${did}/app.bsky.feed.post/${key}`
const masto: CopyThere = { network: 'mastodon', server: M, accountId: '1', remoteId: '900' }
const bsky: CopyThere = { network: 'bluesky', server: 'https://pds.example', accountId: ANN, remoteId: uri(ANN, 'copy') }
const json = (body: unknown, status = 200) => Response.json(body, { status })
type Said = Response | Error

// Answers by path and, for Bluesky, the address asked for. What is not listed does not exist.
function setup(says: Record<string, () => Said>) {
  const asked: URL[] = []
  const fetchFn = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input), at = url.searchParams.get('uri')
    asked.push(url)
    expect(new Headers(init.headers).has('authorization')).toBe(false)
    const route = url.pathname.replace('/api/v1/statuses/', '').replace('/xrpc/app.bsky.feed.', '') + (at ? ` ${at}` : '')
    const said = says[route]?.() ?? (at ? json({ error: 'NotFound', message: 'Post not found' }, 400) : json({ error: 'Record not found' }, 404))
    if (said instanceof Error) throw said
    return said
  }) as unknown as typeof fetch
  return { asked, ...createAnswers({ fetchFn, lookupFn: async () => [{ address: '93.184.216.34' }], deadlineMs: 60, now: () => NOW }) }
}

const mia = { id: '2', acct: 'Mia@Fern.example', display_name: 'Mia\u202E Fern', url: 'https://fern.example/@Mia', avatar: 'https://fern.example/moves.gif', avatar_static: 'https://fern.example/mia.png' }
const status = (id: string, over: object = {}) => ({
  id, in_reply_to_id: '900', visibility: 'public', created_at: T, content: `<p>${id}</p>`, spoiler_text: '', url: `https://fern.example/@Mia/${id}`, account: mia, ...over,
})
const onMastodon = (descendants: unknown[], copy: object = {}, more: Record<string, () => Said> = {}) => setup({
  900: () => json({ id: '900', favourites_count: 0, reblogs_count: 0, ...copy }), '900/context': () => json({ ancestors: [status('1')], descendants }), ...more,
})

const author = (did: string, handle: string, over: object = {}) => ({ did, handle, displayName: handle.split('.')[0], avatar: `https://cdn.bsky.app/img/avatar/plain/${did}/x`, ...over })
const hides = { labels: [{ src: MIA, val: '!no-unauthenticated' }] }
const view = (did: string, key: string, over: { parent?: string; record?: object; author?: object; replies?: unknown[]; post?: object } = {}) => ({
  post: {
    uri: uri(did, key), author: author(did, `${did.slice(8)}.example`, over.author), indexedAt: T, likeCount: 0, repostCount: 0,
    record: { text: key, createdAt: T, reply: { parent: { uri: over.parent ?? uri(ANN, 'copy') } }, ...over.record }, ...over.post,
  },
  replies: over.replies ?? [],
})
const onBluesky = (replies: unknown[], more: Record<string, () => Said> = {}, copy = {}) => setup({
  [`getPostThread ${uri(ANN, 'copy')}`]: () => json({ thread: view(ANN, 'copy', { replies, post: copy }) }), ...more,
})

test('Mastodon: the copy and what stands below it, asked at the member\'s server without a key', async () => {
  const s = onMastodon([status('901'), status('902', { in_reply_to_id: '901', account: { ...mia, id: '3', acct: 'tom', display_name: '', url: `${M}/@tom`, avatar: 'http://fern.example/tom.gif', avatar_static: undefined }, url: null, uri: `${M}/users/tom/902#x` })], { favourites_count: 3, reblogs_count: 2 })
  expect(await s.mastodon.thread(masto)).toEqual({
    likes: 3, shares: 2, notTaken: [],
    answers: [
      { id: '901', parentId: '900', person: 'mia@fern.example', name: 'Mia Fern', handle: 'Mia@Fern.example', profile: 'https://fern.example/@Mia', picture: 'https://fern.example/mia.png', text: '901', url: 'https://fern.example/@Mia/901', publishedAt: T },
      { id: '902', parentId: '901', person: 'tom@social.example', name: 'tom', handle: 'tom@social.example', profile: `${M}/@tom`, picture: null, text: '902', url: `${M}/users/tom/902`, publishedAt: T },
    ],
  })
  expect(s.asked.map((u) => u.href)).toEqual([`${M}/api/v1/statuses/900`, `${M}/api/v1/statuses/900/context`, `${M}/api/v2/instance`])
})

test('Mastodon: one name for a person, whichever server tells of them, and never a guessed one', async () => {
  const local = { ...mia, acct: 'mia', url: `${M}/@mia` }
  let up = false
  const s = onMastodon([status('901', { account: local })], {}, { '/api/v2/instance': () => (up ? json({ domain: 'Example.com' }) : json({}, 503)), '900/favourited_by': () => json([local]), 901: () => json(status('901', { account: local })) })
  expect([await s.mastodon.thread(masto), await s.mastodon.one(masto, '901'), await s.mastodon.people(masto, 'like')]).toEqual([null, null, null])
  up = true
  expect((await s.mastodon.thread(masto))!.answers[0]).toMatchObject({ person: 'mia@example.com', handle: 'mia@Example.com' })
  expect((await s.mastodon.people(masto, 'like'))![0].person).toBe('mia@example.com')
  expect(s.asked.filter((u) => u.pathname === '/api/v2/instance')).toHaveLength(4) // known from then on
})

test('Bluesky: the thread at any depth, asked in public', async () => {
  const s = onBluesky([view(MIA, 'a', { replies: [view(TOM, 'c', { parent: uri(MIA, 'a') })] }), view(TOM, 'b')], {}, { likeCount: 5, repostCount: 1 })
  const got = (await s.bluesky.thread(bsky))!
  expect([got.likes, got.shares]).toEqual([5, 1])
  expect(got.answers.map((a) => [a.id, a.parentId])).toEqual([[uri(MIA, 'a'), uri(ANN, 'copy')], [uri(TOM, 'b'), uri(ANN, 'copy')], [uri(TOM, 'c'), uri(MIA, 'a')]])
  expect(got.answers[0]).toEqual({
    id: uri(MIA, 'a'), parentId: uri(ANN, 'copy'), person: MIA, name: 'mia', handle: 'mia.example', profile: `https://bsky.app/profile/${MIA}`, picture: `https://cdn.bsky.app/img/avatar_thumbnail/plain/${MIA}/x`,
    text: 'a', url: `https://bsky.app/profile/${MIA}/post/a`, publishedAt: T,
  })
  expect(s.asked).toHaveLength(1)
  expect(s.asked[0].origin).toBe(B)
  expect(Object.fromEntries(s.asked[0].searchParams)).toEqual({ uri: uri(ANN, 'copy'), depth: '1000', parentHeight: '0' })
})

test('not taken: the member\'s own, and what is not public on Mastodon; what stands below them is', async () => {
  const s = onMastodon([
    status('901', { account: { ...mia, id: '1' } }), status('902', { in_reply_to_id: '901' }), status('903', { visibility: 'unlisted' }),
    status('904', { visibility: 'private' }), status('905', { visibility: 'direct' }), status('906', { visibility: undefined }),
  ])
  const got = (await s.mastodon.thread(masto))!
  expect(got.answers.map((a) => a.id)).toEqual(['902', '903'])
  expect(got.notTaken).toEqual(['901', '904', '905', '906'])
})

test('not taken on Bluesky: the member\'s own, and people who ask not to be shown to visitors', async () => {
  const s = onBluesky([
    view(ANN, 'own', { replies: [view(TOM, 'below')] }), view(MIA, 'shy', { author: hides }),
    { $type: 'app.bsky.feed.defs#blockedPost', uri: uri(TOM, 'x'), blocked: true, author: { did: TOM } }, { $type: 'app.bsky.feed.defs#notFoundPost', uri: uri(TOM, 'y'), notFound: true },
  ], {
    [`getLikes ${uri(ANN, 'copy')}`]: () => json({ likes: [{ actor: author(MIA, 'mia.example', hides) }, { actor: author(ANN, 'ann.example') }, { actor: author(TOM, 'tom.example') }] }),
    [`getPostThread ${uri(MIA, 'shy')}`]: () => json({ thread: view(MIA, 'shy', { author: hides }) }),
  })
  const got = (await s.bluesky.thread(bsky))!
  expect([got.answers.map((a) => a.id), got.notTaken]).toEqual([[uri(TOM, 'below')], [uri(ANN, 'own'), uri(MIA, 'shy')]])
  expect((await s.bluesky.people(bsky, 'like'))!.map((p) => p.person)).toEqual([TOM])
  expect(await s.bluesky.one(bsky, uri(MIA, 'shy'))).toBe('not taken')
})

test('a server that sends megabytes does not hold up the site', async () => {
  const s = onMastodon(Array.from({ length: 40 }, (_, i) => status(`${i}`, { content: '</p>'.repeat(25_000) })))
  let last = performance.now(), longest = 0
  const tick = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now() }, 1)
  await s.mastodon.thread(masto)
  clearInterval(tick)
  expect(longest).toBeLessThan(250) // in one go it takes far longer
  const one = setup({ 5: () => json(status('5', { content: `a${'</p>'.repeat(1_000_000)}` })) })
  const began = performance.now()
  expect(await one.mastodon.one(masto, '5')).toMatchObject({ text: expect.stringMatching(/^a/) })
  expect(performance.now() - began).toBeLessThan(300)
})

test('at most 1000 answers are read, those nearest to the post first', async () => {
  const many = Array.from({ length: 600 }, (_, i) => view(MIA, `a${i}`, { replies: [view(TOM, `b${i}`)] }))
  const got = (await onBluesky(many).bluesky.thread(bsky))!
  expect(got.answers).toHaveLength(1000)
  expect(got.answers.filter((a) => a.person === MIA)).toHaveLength(600)
  expect((await onMastodon(Array.from({ length: 1050 }, (_, i) => status(`${i}`))).mastodon.thread(masto))!.answers).toHaveLength(1000)
})

test('the names of likes and shares, at most 100', async () => {
  const accounts = Array.from({ length: 130 }, (_, i) => ({ ...mia, id: `${i + 2}`, acct: `p${i}` }))
  const m = setup({ '900/favourited_by': () => json([{ ...mia, id: '1' }, ...accounts]), '900/reblogged_by': () => json([mia, null, { acct: 'no address' }]) })
  const likes = await m.mastodon.people(masto, 'like')
  expect([likes!.length, likes![0].name]).toEqual([100, 'Mia Fern'])
  expect(likes!.some((p) => p.handle === 'Mia@Fern.example')).toBe(false) // number 1 is the member
  expect(await m.mastodon.people(masto, 'share')).toEqual([{ person: 'mia@fern.example', name: 'Mia Fern', handle: 'Mia@Fern.example', profile: 'https://fern.example/@Mia', picture: 'https://fern.example/mia.png' }])
  expect(m.asked.map((u) => u.search).filter(Boolean)).toEqual(['?limit=80', '?limit=80'])
  const b = setup({ [`getRepostedBy ${bsky.remoteId}`]: () => json({ repostedBy: [author(MIA, 'handle.invalid', { displayName: '\u200B ' })] }) })
  expect(await b.bluesky.people(bsky, 'share')).toEqual([{ person: MIA, name: MIA, handle: MIA, profile: `https://bsky.app/profile/${MIA}`, picture: `https://cdn.bsky.app/img/avatar_thumbnail/plain/${MIA}/x` }])
  expect(b.asked[0].searchParams.get('limit')).toBe('100')
  expect(await b.bluesky.people(bsky, 'like')).toBeNull()
})

test('text only, with its lines, without invisible characters, at most 20,000', async () => {
  const html = '<p>One <b>two</b><br>three &lt;b&gt;</p><p><a href="https://x.example/a"><span class="invisible">https://</span>x.example/a</a>\u202E</p><script>'
  const s = onMastodon([status('901', { content: html }), status('902', { content: `<p>${'ab '.repeat(9000)}</p>` }), status('903', { content: 5 }), status('904', { spoiler_text: 'Snakes' })])
  const texts = (await s.mastodon.thread(masto))!.answers.map((a) => a.text)
  expect(texts[0]).toBe('One two\nthree <b>\n\nhttps://x.example/a')
  expect(texts[1].length).toBeLessThanOrEqual(20_000)
  expect(texts.slice(2)).toEqual(['', 'Snakes\n\n904'])
  const b = onBluesky([view(MIA, 'a', { record: { text: 'I <b>like</b> &amp;\n\n\n\nit\u2066' } }), view(MIA, 'b', { record: { text: 'x'.repeat(30_000) } })])
  const [plain, long] = (await b.bluesky.thread(bsky))!.answers.map((a) => a.text)
  expect([plain, long.length]).toEqual(['I <b>like</b> &amp;\n\nit', 20_000])
})

test('nothing a server says is believed unread', async () => {
  const bad = [
    null, 7, [], status('../1'), status('901', { url: 'javascript:alert(1)' }), status('902', { account: null }), status('903', { account: { ...mia, acct: 'a b' } }),
    status('904', { account: { ...mia, url: 'data:x' } }), status('905', { account: { ...mia, acct: `${'x'.repeat(600)}` } }), status('906', { created_at: '2999-01-01T00:00:00Z' }),
  ]
  const m = (await onMastodon(bad, { favourites_count: -1, reblogs_count: '7' }).mastodon.thread(masto))!
  expect([m.likes, m.shares, m.answers.map((a) => [a.id, a.publishedAt])]).toEqual([0, 0, [['906', new Date(NOW).toISOString()]]])
  const b = (await onBluesky([
    null, 'x', { post: 7 }, view(MIA, 'a/b'), view('did:x', 'c'), view(MIA, 'd', { post: { uri: uri(TOM, 'd') } }), view(MIA, 'e', { post: { record: null } }),
    view(MIA, 'f', { record: { createdAt: '2020-01-01T00:00:00Z' } }),
  ]).bluesky.thread(bsky))!
  expect(b.answers.map((a) => [a.id, a.text, a.publishedAt])).toEqual([[uri(MIA, 'e'), '', T], [uri(MIA, 'f'), 'f', '2020-01-01T00:00:00.000Z']])
  expect(await onMastodon([], { id: '901' }).mastodon.thread(masto)).toBeNull()
})

test('one answer by itself: as it is now, or gone only if the network says so', async () => {
  const id = uri(MIA, 'a')
  const m = (said: () => Said) => setup({ 901: said }).mastodon.one(masto, '901')
  const b = (said: () => Said) => setup({ [`getPostThread ${id}`]: said }).bluesky.one(bsky, id)
  expect(await m(() => json(status('901', { content: '<p>new</p>' })))).toMatchObject({ id: '901', text: 'new' })
  expect(await b(() => json({ thread: view(MIA, 'a') }))).toMatchObject({ id, text: 'a' })
  expect([await m(() => json({ error: 'Record not found' }, 404)), await m(() => json({ error: 'gone' }, 410)), await b(() => json({ error: 'NotFound' }, 400))]).toEqual(['gone', 'gone', 'gone'])
  const unclear: (() => Said)[] = [
    () => json({}, 429), () => json({ error: 'x' }, 500), () => json({ error: 'x' }, 401), () => json({ error: 'x' }, 403), () => new Response('<h1>Not found</h1>', { status: 404 }),
    () => new Response('{', { status: 200 }), () => json({ error: 'InvalidRequest' }, 400), () => new Error('no'), () => new Response(null, { status: 302, headers: { location: 'https://x.example' } }),
  ]
  for (const said of unclear) expect([await m(said), await b(said)]).toEqual([null, null])
  expect(await b(() => json({ error: 'XRPCNotSupported' }, 404))).toBeNull()
  expect(await m(() => json(status('902')))).toBeNull()
  expect(await b(() => json({ thread: view(MIA, 'other') }))).toBeNull()
})

test('a copy that is gone there has nothing below it; no answer is no answer', async () => {
  const none = { likes: 0, shares: 0, answers: [], notTaken: [] }
  expect([await setup({}).mastodon.thread(masto), await setup({}).bluesky.thread(bsky)]).toEqual([none, none])
  expect(await onMastodon([], {}, { '900/context': () => json({}, 429) }).mastodon.thread(masto)).toBeNull()
  expect(await setup({ [`getPostThread ${bsky.remoteId}`]: () => json({}, 429) }).bluesky.thread(bsky)).toBeNull()
})
