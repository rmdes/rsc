import { test, expect, vi } from 'vitest'
import { createCheckGate, createFeedChecker, isCommentFeed } from '../src/domain/check-feed.ts'

const lookupFn = async (host: string) => {
  if (host === 'nowhere.test') throw new Error('ENOTFOUND')
  return [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
}
const item = (link: string, date = 'Mon, 01 Dec 2025 10:00:00 GMT') => `<item><title>t</title><link>${link}</link><pubDate>${date}</pubDate></item>`
const rss = (title: string, links: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://a.test/</link><description>d</description>${links.map((l) => item(l)).join('')}</channel></rss>`
const atom = (title: string, links: string[]) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${title}</title><id>x</id><updated>2025-12-01T10:00:00Z</updated>${links.map((l) => `<entry><title>t</title><id>${l}</id><link href="${l}"/><updated>2025-12-01T10:00:00Z</updated></entry>`).join('')}</feed>`
const link = (href: string, title = '', type = 'rss') => `<link rel="alternate" type="application/${type}+xml" title="${title}" href="${href}">`
const page = (head: string, body = '<p>hi</p>') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
const entry = (n: number) => `<div class="h-entry"><p class="e-content">note ${n}</p><a class="u-url" href="https://a.test/${n}">l</a><time class="dt-published" datetime="2025-12-0${n}T10:00:00Z"></time></div>`
const POSTS = ['https://a.test/1', 'https://a.test/2']

type Answer = string | (() => Response | Promise<Response>)
function setup(site: Record<string, Answer>, over = {}) {
  const fetchFn = vi.fn(async (u: string | URL | Request, _i?: RequestInit) => {
    const a = site[String(u)]
    if (a === undefined) return new Response('<html><body><p>no</p></body></html>', { status: 404 })
    return typeof a === 'string' ? new Response(a) : a()
  })
  const check = createFeedChecker({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isRefused: (u) => u.includes('blocked.test'), ...over })
  return { check, asked: () => fetchFn.mock.calls.map((c) => String(c[0])) }
}
const redirect = (to: string) => () => new Response(null, { status: 301, headers: { location: to } })

test('a feed is a feed, also one without posts', async () => {
  const { check } = setup({ 'https://a.test/f': rss('Ann', POSTS), 'https://a.test/empty': rss('Ann', []) })
  expect(await check('https://a.test/f')).toMatchObject({ kind: 'feed', choice: { url: 'https://a.test/f', format: 'rss', title: 'Ann', posts: 2, newestAt: '2025-12-01T10:00:00.000Z' } })
  expect(await check('https://a.test/empty')).toMatchObject({ kind: 'feed', choice: { posts: 0, newestAt: null } })
})

test('a WordPress page: the feed of posts is picked, the feed of comments never, whatever the order', async () => {
  const { check } = setup({
    'https://a.test/': page(link('/comments/feed/', 'Ann » Flux des commentaires') + link('/feed/', 'Ann » Flux') + link('/atom', 'Ann', 'atom')),
    'https://a.test/comments/feed/': rss('Commentaires', ['https://a.test/1#comment-7', 'https://a.test/2#comment-8']),
    'https://a.test/feed/': rss('Ann', POSTS),
    'https://a.test/atom': atom('Ann', POSTS),
  })
  const r = await check('https://a.test/')
  if (r.kind !== 'choices') throw new Error(r.kind)
  expect(r.choices.map((c) => [new URL(c.url).pathname, c.comments, c.samePosts, c.picked])).toEqual([
    ['/comments/feed/', true, false, false], ['/feed/', false, false, true], ['/atom', false, true, false],
  ])
})

test('a feed of comments typed directly is shown, not subscribed', async () => {
  const { check } = setup({ 'https://a.test/x': rss('X', ['https://a.test/1#comment-7']) })
  expect(await check('https://a.test/x')).toMatchObject({ kind: 'choices', choices: [{ comments: true, picked: false }] })
})

test('a page that names no feed: the usual addresses are tried, and one feed behind two of them is shown once', async () => {
  const { check, asked } = setup({ 'https://a.test/blog': page(''), 'https://a.test/feed/': redirect('https://a.test/rss.xml'), 'https://a.test/rss.xml': rss('Ann', POSTS) })
  const r = await check('https://a.test/blog')
  expect(r).toMatchObject({ kind: 'choices', choices: [{ url: 'https://a.test/feed/', landedOn: 'https://a.test/rss.xml', hops: ['https://a.test/rss.xml'], picked: true }] })
  expect(r.kind === 'choices' && r.choices).toHaveLength(1)
  expect(asked()).toContain('https://a.test/index.xml')
})

test('posts on the page itself: picked without a feed if there are two, offered beside a feed', async () => {
  const bare = setup({ 'https://a.test/': page('', entry(1) + entry(2)), 'https://b.test/': page('', entry(1)) })
  expect(await bare.check('https://a.test/')).toMatchObject({ choices: [{ url: 'https://a.test/', format: 'hfeed', posts: 2, picked: true, reason: null }] })
  expect(await bare.check('https://b.test/')).toMatchObject({ choices: [{ format: 'hfeed', posts: 1, picked: false }] })
  const undated = setup({ 'https://a.test/': page('', '<div class="h-entry"><p class="e-content">x</p></div>') })
  expect(await undated.check('https://a.test/')).toMatchObject({ choices: [{ posts: 1, newestAt: null }] })
  const both = setup({ 'https://a.test/': page(link('/f'), entry(1) + entry(2)), 'https://a.test/f': rss('Ann', POSTS) })
  expect(await both.check('https://a.test/')).toMatchObject({ choices: [{ format: 'rss', picked: true }, { format: 'hfeed', picked: false, samePosts: true }] })
})

test('a feed the page names but nobody can read is listed with its reason', async () => {
  const { check } = setup({ 'https://a.test/': page(link('https://inside.test/f') + link('https://blocked.test/f') + link('/gone') + link('/hop')), 'https://a.test/hop': redirect('https://inside.test/x') })
  const r = await check('https://a.test/')
  if (r.kind !== 'choices') throw new Error(r.kind)
  expect(r.choices.map((c) => [c.reason, c.status, c.picked])).toEqual([['unavailable', null, false], ['unavailable', null, false], ['not_found', 404, false], ['unavailable', null, false]])
})

test('a private address, an unknown name and a blocked feed give one and the same answer, without a request', async () => {
  const { check, asked } = setup({})
  const answers = await Promise.all(['https://inside.test/f', 'https://nowhere.test/f', 'https://blocked.test/f', 'http://localhost/f'].map(check))
  for (const a of answers) expect(a).toEqual({ kind: 'failed', reason: 'unavailable', status: null })
  expect(asked()).toEqual([])
})

const html = (status: number, headers = {}, body = '<html><body><p>no</p></body></html>') => () => new Response(body, { status, headers })
test.each<[string, Answer, string, number | null]>([
  ['Cloudflare asks for a browser', html(403, { 'cf-mitigated': 'challenge', server: 'cloudflare' }), 'cloudflare', 403],
  ['Cloudflare block page', html(403, { server: 'cloudflare' }, '<html><title>Attention Required! | Cloudflare</title></html>'), 'cloudflare', 403],
  ['another bot check behind Cloudflare', html(403, { server: 'cloudflare', 'x-datadome': 'protected' }), 'refused', 403],
  ['login', html(401), 'refused', 401],
  ['gone', html(410), 'not_found', 410],
  ['busy', html(429), 'too_many', 429],
  ['Cloudflare cannot reach the site', html(522, { server: 'cloudflare' }), 'site_error', 522],
  ['a page without a feed', page(''), 'not_a_feed', null],
  ['a loop', redirect('https://a.test/'), 'redirects', null],
  ['a dead connection', () => { throw new Error('ECONNRESET') }, 'no_answer', null],
  ['over the limit', 'x'.repeat(5 * 1024 * 1024 + 1), 'too_large', null],
  ['never answers', () => new Promise<Response>(() => {}), 'timeout', null],
])('%s', async (_n, answer, reason, status) => {
  const { check } = setup({ 'https://a.test/': answer }, { pageMs: 200 })
  expect(await check('https://a.test/')).toEqual({ kind: 'failed', reason, status })
})

test('one slow feed does not lose the others', async () => {
  const { check } = setup({ 'https://a.test/': page(link('/slow') + link('/f')), 'https://a.test/slow': () => new Promise<Response>(() => {}), 'https://a.test/f': rss('Ann', POSTS) }, { pageMs: 200 })
  expect(await check('https://a.test/')).toMatchObject({ choices: [{ reason: 'timeout', picked: false }, { posts: 2, picked: true }] })
})

test('a feed with an odd status is a feed; a page with one is not read for posts', async () => {
  const { check } = setup({ 'https://a.test/f': html(404, {}, rss('Ann', POSTS)), 'https://a.test/p': html(500, {}, page('', entry(1) + entry(2))) })
  expect(await check('https://a.test/f')).toMatchObject({ kind: 'feed' })
  expect(await check('https://a.test/p')).toEqual({ kind: 'failed', reason: 'site_error', status: 500 })
})

test('a long podcast feed over the limit is read as far as it goes', async () => {
  const long = rss('Pod', POSTS).replace('</channel></rss>', item('https://a.test/0', 'Mon, 03 Nov 2025 10:00:00 GMT') + `<!--${'x'.repeat(5 * 1024 * 1024)}--></channel></rss>`)
  expect(await setup({ 'https://a.test/f': long }).check('https://a.test/f')).toMatchObject({ kind: 'feed', choice: { posts: 3 } })
})

test('comment feeds by name or address, when they have no posts yet', () => {
  const f = (url: string, name: string | null) => isCommentFeed({ url, names: [name], items: [] })
  expect([f('https://a.test/comments/feed/', null), f('https://a.test/x', 'Comments for Ann'), f('https://a.test/x', 'Ann » Comments Feed')]).toEqual([true, true, true])
  expect([f('https://a.test/feed/', 'Ann'), f('https://a.test/feed/', 'No Comments')]).toEqual([false, false])
})

test('one check at a time, 30 an hour, and a failed one counts', async () => {
  let now = 0
  const gate = createCheckGate(() => now)
  let release = () => {}
  const first = gate('u', () => new Promise<string>((r) => { release = () => r('ok') }))
  expect(await gate('u', async () => 'no')).toMatchObject({ kind: 'limited' })
  release()
  expect(await first).toBe('ok')
  for (let i = 0; i < 29; i++) await gate('u', async () => { throw new Error('x') }).catch(() => {})
  expect(await gate('u', async () => 'no')).toMatchObject({ kind: 'limited' })
  expect(await gate('other', async () => 'yes')).toBe('yes')
  now = 60 * 60_000
  expect(await gate('u', async () => 'yes')).toBe('yes')
})
