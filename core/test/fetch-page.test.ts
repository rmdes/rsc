import { test, expect, vi } from 'vitest'
import { createPageFetcher, HTML_BEGINNING, JSON_ANSWER } from '../src/domain/fetch-page.ts'

const lookupFn = async (host: string) => {
  if (host === 'nowhere.test') throw new Error('ENOTFOUND')
  return [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
}
const to = (location: string) => new Response(null, { status: 302, headers: { location } })
const html = (body: string, status = 200, type = 'text/html; charset=utf-8') => new Response(body, { status, headers: { 'content-type': type } })

function fetcher(route: () => Response | Promise<Response>, over = {}) {
  const fetchFn = vi.fn(async (u: string | URL | Request, _init?: RequestInit) => (String(u) === 'https://a.test/' ? route() : html('second')))
  const fetchPage = createPageFetcher({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isTombstoned: (u) => u.includes('blocked.test'), ...over })
  return { fetchFn, fetchPage, asked: () => fetchFn.mock.calls.map((c) => String(c[0])), signal: () => fetchFn.mock.calls[0][1]?.signal as AbortSignal }
}

test('returns the page and where it ended up, and asks for HTML', async () => {
  const direct = fetcher(() => html('<p>é</p>'))
  expect(await direct.fetchPage('https://a.test/')).toEqual({ kind: 'page', html: '<p>é</p>', url: 'https://a.test/' })
  expect(new Headers(direct.fetchFn.mock.calls[0][1]?.headers).get('accept')).toMatch(/^text\/html/)
  expect(await fetcher(() => to('http://b.test/x')).fetchPage('https://a.test/')).toEqual({ kind: 'page', html: 'second', url: 'http://b.test/x' })
  expect(await fetcher(() => html('x', 200, 'application/xhtml+xml')).fetchPage('https://a.test/')).toMatchObject({ kind: 'page' })
})

test.each<[string, () => Response, string]>([
  ['404', () => html('x', 404), 'gone'],
  ['410', () => html('x', 410), 'gone'],
  ['403', () => html('x', 403), 'unreachable'],
  ['429', () => html('x', 429), 'unreachable'],
  ['500', () => html('x', 500), 'unreachable'],
  ['304', () => new Response(null, { status: 304 }), 'unreachable'],
  ['a failed connection', () => { throw new Error('ECONNRESET') }, 'unreachable'],
  ['a redirect loop', () => to('https://a.test/'), 'unreachable'],
  ['a malformed redirect', () => to('https://['), 'unreachable'],
  ['a redirect to a host that does not exist', () => to('https://nowhere.test/'), 'unreachable'],
  ['a redirect to a private address', () => to('https://inside.test/'), 'refused'],
  ['a redirect to a blocked source', () => to('https://blocked.test/'), 'refused'],
  ['a picture', () => html('x', 200, 'image/png'), 'refused'],
  ['a type that only begins like HTML', () => html('x', 200, 'text/html-ish'), 'refused'],
  ['no type', () => new Response(new Uint8Array([60])), 'refused'],
  ['more than 2 MB', () => html('x'.repeat(2 * 1024 * 1024 + 1)), 'refused'],
  ['more than 5 MB', () => html('x'.repeat(5 * 1024 * 1024 + 1)), 'refused'],
  ['a page', () => html('x'), 'page'],
])('%s: the kind of answer, with the request closed', async (_n, route, kind) => {
  const { fetchPage, asked, signal } = fetcher(route, { deadlineMs: 60_000 })
  expect((await fetchPage('https://a.test/')).kind).toBe(kind)
  expect(signal().aborted).toBe(true)
  expect(asked()).toEqual(['https://a.test/'])
})

test.each([
  ['a private address', 'https://inside.test/', 'refused'],
  ['this machine', 'http://localhost:3000/', 'refused'],
  ['credentials', 'https://u:p@a.test/', 'refused'],
  ['another scheme', 'file:///etc/passwd', 'refused'],
  ['text that is not an address', 'not a url', 'refused'],
  ['a blocked source', 'https://blocked.test/', 'refused'],
  ['a host that does not exist', 'https://nowhere.test/', 'unreachable'],
])('never asks %s', async (_n, url, kind) => {
  const { fetchPage, fetchFn } = fetcher(() => html('x'))
  expect((await fetchPage(url)).kind).toBe(kind)
  expect(fetchFn).not.toHaveBeenCalled()
})

// One sentence for all of these: a different one would tell which names exist on the
// server's own network. The kind differs, for core's own use.
test.each<[string, string, () => Response | Promise<Response>, string]>([
  ['a private address', 'https://inside.test/', () => html('x'), 'refused'],
  ['this machine', 'http://localhost:3000/', () => html('x'), 'refused'],
  ['a blocked source', 'https://blocked.test/', () => html('x'), 'refused'],
  ['a redirect to a private address', 'https://a.test/', () => to('https://inside.test/'), 'refused'],
  ['a name that does not exist', 'https://nowhere.test/', () => html('x'), 'unreachable'],
  ['a redirect to a name that does not exist', 'https://a.test/', () => to('https://nowhere.test/'), 'unreachable'],
  ['a failed connection', 'https://a.test/', () => { throw new Error('ECONNRESET') }, 'unreachable'],
  ['a malformed redirect', 'https://a.test/', () => to('https://['), 'unreachable'],
  ['the time limit', 'https://a.test/', () => new Promise<Response>(() => {}), 'unreachable'],
])('says the same sentence for %s', async (_n, url, route, kind) => {
  expect(await fetcher(route, { deadlineMs: 50 }).fetchPage(url)).toEqual({ kind, why: 'RSC could not get anything from that address. Check it, or try again later.' })
})

test.each<[string, () => Response | Promise<Response>, object]>([
  ['answer', () => new Promise<Response>(() => {}), {}],
  ['body', () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([60])) }), { headers: { 'content-type': 'text/html' } }), {}],
  ['DNS lookup', () => html('x'), { lookupFn: () => new Promise(() => {}) }],
])('gives up at the deadline on a slow %s', async (_n, route, over) => {
  const { fetchPage, fetchFn, signal } = fetcher(route, { deadlineMs: 50, ...over })
  expect((await fetchPage('https://a.test/')).kind).toBe('unreachable')
  if (fetchFn.mock.calls.length) expect(signal().aborted).toBe(true)
})

test('asked for JSON, it takes only JSON, and little of it', async () => {
  const json = (type: string, body = '{}') => {
    const fetchFn = vi.fn(async (_u: string | URL | Request, _init?: RequestInit) => html(body, 200, type))
    return { fetchFn, get: createPageFetcher({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isTombstoned: () => false }, JSON_ANSWER) }
  }
  const a = json('application/json; charset=utf-8')
  expect(await a.get('https://a.test/o')).toEqual({ kind: 'page', html: '{}', url: 'https://a.test/o' })
  expect(new Headers(a.fetchFn.mock.calls[0][1]?.headers).get('accept')).toBe('application/json')
  for (const type of ['application/json+oembed', 'application/activity+json', 'text/json', 'text/javascript']) expect((await json(type).get('https://a.test/o')).kind, type).toBe('page')
  expect(await json('text/html').get('https://a.test/o')).toEqual({ kind: 'refused', why: 'that address does not give JSON' })
  expect((await json('application/json', 'x'.repeat(100_001)).get('https://a.test/o')).kind).toBe('refused')
  expect((await a.get('https://inside.test/')).kind).toBe('refused')
})

test.each<[string, string, Buffer, string]>([
  ['the answer names it', 'text/html; charset=Shift_JIS', Buffer.concat([Buffer.from('<title>'), Buffer.from([0x93, 0xfa, 0x96, 0x7b]), Buffer.from('</title>')]), '<title>日本</title>'],
  ['only the page names it', 'text/html', Buffer.concat([Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=EUC-JP"><title>'), Buffer.from([0xc6, 0xfc, 0xcb, 0xdc]), Buffer.from('</title>')]), '<meta http-equiv="Content-Type" content="text/html; charset=EUC-JP"><title>日本</title>'],
  ['a script names another', 'text/html', Buffer.from('<script charset="iso-8859-1" src="/a.js"></script><!-- charset=latin1 --><title>日本</title>'), '<script charset="iso-8859-1" src="/a.js"></script><!-- charset=latin1 --><title>日本</title>'],
  ['a description talks of one', 'text/html', Buffer.from('<meta name="description" content="Why charset=iso-8859-1 fails"><meta charset="utf-8"><title>日本</title>'), '<meta name="description" content="Why charset=iso-8859-1 fails"><meta charset="utf-8"><title>日本</title>'],
  ['the page says UTF-16 in UTF-8', 'text/html', Buffer.from('<meta charset="utf-16"><title>日本</title>'), '<meta charset="utf-16"><title>日本</title>'],
  ['a mark goes before the answer', 'text/html; charset=iso-8859-1', Buffer.from('\ufeff<title>日本</title>'), '<title>日本</title>'],
  ['nobody does', 'text/html', Buffer.from('<title>日本</title>'), '<title>日本</title>'],
  ['there is no such encoding', 'text/html; charset=nonsense', Buffer.from('<title>日本</title>'), '<title>日本</title>'],
])('a page in another encoding: %s', async (_n, type, bytes, want) => {
  const got = await fetcher(() => new Response(new Uint8Array(bytes), { headers: { 'content-type': type } })).fetchPage('https://a.test/')
  expect(got).toMatchObject({ kind: 'page', html: want })
})

test('of a long page the beginning, where only that is asked for', async () => {
  const long = `<title>Long</title>${'x'.repeat(3 * 1024 * 1024)}`
  const fetchFn = (async () => html(long)) as unknown as typeof fetch
  expect(await createPageFetcher({ fetchFn, lookupFn, isTombstoned: () => false })('https://a.test/')).toMatchObject({ kind: 'refused' })
  const got = await createPageFetcher({ fetchFn, lookupFn, isTombstoned: () => false }, HTML_BEGINNING)('https://a.test/')
  expect(got.kind === 'page' && [got.html.startsWith('<title>Long'), got.html.length]).toEqual([true, 2 * 1024 * 1024])
})
