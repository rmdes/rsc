import { test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'

// Lets a test hold up the decoder, which nothing can stop once it has begun.
const decoder = vi.hoisted(() => ({ hold: null as Promise<void> | null }))
vi.mock('../src/cards/draw.ts', async (actual) => {
  const real = await actual<typeof import('../src/cards/draw.ts')>()
  return { ...real, isReadable: async (b: Buffer) => { await decoder.hold; return real.isReadable(b) } }
})
const { createPhotoFetcher, createPhotoLoader } = await import('../src/cards/photo.ts')

const jpeg = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))
const lookupFn = async (host: string) => {
  if (host === 'nowhere.test') throw new Error('ENOTFOUND')
  return [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
}
const to = (location: string) => new Response(null, { status: 302, headers: { location } })

function loader(routes: Record<string, () => Response | Promise<Response>>, over = {}) {
  const fetchFn = vi.fn(async (u: string | URL | Request, _init?: RequestInit) => routes[String(u)]?.() ?? new Response('', { status: 404 }))
  return { fetchFn, load: createPhotoLoader({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isTombstoned: () => false, ...over }) }
}

test('returns the bytes, after a redirect too, and asks for an image', async () => {
  const { load, fetchFn } = loader({ 'https://a.test/p': () => to('https://b.test/p.jpg'), 'https://b.test/p.jpg': () => new Response(jpeg) })
  expect((await load('https://a.test/p'))?.equals(jpeg)).toBe(true)
  expect(new Headers(fetchFn.mock.calls[0][1]?.headers).get('accept')).toMatch(/^image\//)
})

test.each([
  ['a private address', 'https://inside.test/p.jpg'],
  ['a redirect to a private address', 'https://a.test/in'],
  ['plain http', 'http://b.test/p.jpg'],
  ['a redirect to plain http', 'https://a.test/http'],
  ['an error page', 'https://a.test/500'],
  ['a page instead of a picture', 'https://a.test/html'],
  ['SVG', 'https://a.test/svg'],
  ['a tiny icon', 'https://a.test/tiny'],
  ['more than 5 MB', 'https://a.test/big'],
  ['the right first bytes and nothing else', 'https://a.test/fake'],
  ['text that is not an address', 'not a url'],
])('gives nothing for %s', async (_n, url) => {
  const { load, fetchFn } = loader({
    'https://a.test/in': () => to('https://inside.test/p.jpg'),
    'https://a.test/http': () => to('http://b.test/p.jpg'),
    'https://a.test/500': () => new Response(jpeg, { status: 500 }),
    'https://a.test/html': () => new Response('<html>'.repeat(2000)),
    'https://a.test/svg': () => new Response('<svg xmlns="http://www.w3.org/2000/svg">' + ' '.repeat(9000) + '</svg>'),
    'https://a.test/tiny': () => new Response(jpeg.subarray(0, 4000)),
    'https://a.test/big': () => new Response(Buffer.concat([jpeg, Buffer.alloc(5 * 1024 * 1024)])),
    'https://a.test/fake': () => new Response(Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(9000)])),
    'https://inside.test/p.jpg': () => new Response(jpeg),
    'http://b.test/p.jpg': () => new Response(jpeg),
  })
  expect(await load(url)).toBeNull()
  const asked = fetchFn.mock.calls.map((c) => String(c[0]))
  expect(asked.some((u) => u.includes('inside.test') || u.startsWith('http://'))).toBe(false)
})

test('gives up at the deadline, whether the answer or its body is slow', async () => {
  const never = loader({ 'https://a.test/p': () => new Promise<Response>(() => {}) }, { deadlineMs: 50 })
  expect(await never.load('https://a.test/p')).toBeNull()
  const slowBody = loader({ 'https://a.test/p': () => new Response(new ReadableStream({ start: (c) => c.enqueue(jpeg) })) }, { deadlineMs: 50 })
  expect(await slowBody.load('https://a.test/p')).toBeNull()
})

test('a blocked source is never asked', async () => {
  const { load, fetchFn } = loader({ 'https://a.test/p': () => new Response(jpeg) }, { isTombstoned: () => true })
  expect(await load('https://a.test/p')).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()
})

const signalOf = (fetchFn: ReturnType<typeof loader>['fetchFn']) => fetchFn.mock.calls[0][1]?.signal as AbortSignal

test('closes the request at the deadline', async () => {
  const { load, fetchFn } = loader({ 'https://a.test/p': () => new Promise<Response>(() => {}) }, { deadlineMs: 50 })
  await load('https://a.test/p')
  expect(signalOf(fetchFn).aborted).toBe(true)
})

test.each([
  ['a followed redirect', () => to('https://a.test/500')],
  ['a refused redirect', () => to('https://inside.test/p.jpg')],
  ['a redirect to a malformed address', () => to('https://[')],
  ['a declared size over 5 MB', () => new Response('x', { headers: { 'content-length': String(6 * 1024 * 1024) } })],
  ['an error page', () => new Response(jpeg, { status: 500 })],
])('closes the request after %s without waiting for the deadline', async (_n, route) => {
  const { load, fetchFn } = loader({ 'https://a.test/p': route }, { deadlineMs: 60_000 })
  expect(await load('https://a.test/p')).toBeNull()
  expect(signalOf(fetchFn).aborted).toBe(true)
})

test('a redirect to a blocked source is refused without asking it', async () => {
  const { load, fetchFn } = loader(
    { 'https://a.test/p': () => to('https://blocked.test/p.jpg'), 'https://blocked.test/p.jpg': () => new Response(jpeg) },
    { isTombstoned: (u: string) => u.includes('blocked.test') },
  )
  expect(await load('https://a.test/p')).toBeNull()
  expect(fetchFn.mock.calls.map((c) => String(c[0]))).toEqual(['https://a.test/p'])
})

// --- a picture someone chose for a profile: every refusal says why ---

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64')
function fetcher(route: () => Response | Promise<Response>, over = {}) {
  const fetchFn = vi.fn(async (_u: string | URL | Request, _init?: RequestInit) => route())
  return { fetchFn, get: createPhotoFetcher({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isTombstoned: (u) => u.includes('blocked.test'), ...over }, { minBytes: 0, maxOpen: 3 }) }
}

// One sentence for all of these: a different one would tell which names exist on the
// server's own network.
const NO_ANSWER = 'RSC could not get anything from that address. Check it, or try again later.'

test('the fetcher takes a small picture when there is no least size', async () => {
  const small = Buffer.concat([png, Buffer.alloc(2048 - png.length)])
  expect(await fetcher(() => new Response(small)).get('https://a.test/p')).toEqual({ ok: small })
  const strict = createPhotoFetcher({ fetchFn: (async () => new Response(small)) as unknown as typeof fetch, lookupFn, isTombstoned: () => false }, { minBytes: 5000, maxOpen: 3 })
  expect(await strict('https://a.test/p')).toEqual({ why: 'that picture is too small' })
})

test.each<[string, string, () => Response, string]>([
  ['plain http', 'http://a.test/p', () => new Response(png), 'the address of a picture must start with https://'],
  ['a redirect to plain http', 'https://a.test/p', () => to('http://a.test/p'), 'the address of a picture must start with https://'],
  ['a private address', 'https://inside.test/p', () => new Response(png), NO_ANSWER],
  ['a redirect to a private address', 'https://a.test/p', () => to('https://inside.test/p'), NO_ANSWER],
  ['a blocked source, told like a private address', 'https://blocked.test/p', () => new Response(png), NO_ANSWER],
  ['this machine', 'https://localhost/p', () => new Response(png), NO_ANSWER],
  ['credentials', 'https://u:p@a.test/p', () => new Response(png), NO_ANSWER],
  ['a name that does not exist', 'https://nowhere.test/p', () => new Response(png), NO_ANSWER],
  ['a redirect to a name that does not exist', 'https://a.test/p', () => to('https://nowhere.test/p'), NO_ANSWER],
  ['a missing picture', 'https://a.test/p', () => new Response('', { status: 404 }), 'that address answered with error 404'],
  ['a server error', 'https://a.test/p', () => new Response('', { status: 503 }), 'that address answered with error 503'],
  ['a page', 'https://a.test/p', () => new Response('<html>'), 'that address does not give a picture RSC can read (JPEG, PNG, WebP or GIF, at most 16 megapixels)'],
  ['a file over 5 MB', 'https://a.test/p', () => new Response(Buffer.alloc(5 * 1024 * 1024 + 1)), 'that picture is too large: at most 5 MB'],
  ['a failed connection', 'https://a.test/p', () => { throw new Error('ECONNRESET 10.0.0.5') }, NO_ANSWER],
  ['a malformed redirect', 'https://a.test/p', () => to('https://['), NO_ANSWER],
])('the fetcher says why: %s', async (_n, url, route, why) => {
  expect(await fetcher(route).get(url)).toEqual({ why })
})

test.each<[string, () => Response | Promise<Response>, object]>([
  ['answer', () => new Promise<Response>(() => {}), {}],
  ['answer, when the request ends first', () => new Response(png), { fetchFn: (_u: string, { signal }: RequestInit) => new Promise((_, no) => signal!.addEventListener('abort', () => no(signal!.reason))) }],
  ['body', () => new Response(new ReadableStream({ start: (c) => c.enqueue(png) })), {}],
  ['DNS lookup', () => new Response(png), { lookupFn: () => new Promise(() => {}) }],
])('the fetcher says why: a slow %s', async (_n, route, over) => {
  expect(await fetcher(route, { deadlineMs: 50, ...over }).get('https://a.test/p')).toEqual({ why: NO_ANSWER })
})

// --- places: every picture in memory holds one until its work is over ---

const BUSY = { why: 'RSC is busy with other pictures. Try again in a moment.' }
const settled = () => new Promise((r) => setTimeout(r, 300))

test.each(['ends', 'fails'])('a place stays taken after the deadline, until the decoding %s', async (how) => {
  let end = (): void => {}
  decoder.hold = new Promise((ok, no) => { end = how === 'ends' ? ok : () => no(new Error('boom')) })
  try {
    // Real decoding has to fit in the deadline too, also on a busy machine.
    const { get, fetchFn } = fetcher(() => new Response(png), { deadlineMs: 1000 })
    expect(await Promise.all([1, 2, 3].map(() => get('https://a.test/p')))).toEqual([1, 2, 3].map(() => ({ why: NO_ANSWER })))
    expect(await get('https://a.test/p')).toEqual(BUSY)
    expect(fetchFn).toHaveBeenCalledTimes(3) // refused without a request
    end()
    await settled()
    decoder.hold = null
    expect(await Promise.all([1, 2, 3, 4].map(() => get('https://a.test/p')))).toEqual([...[1, 2, 3].map(() => ({ ok: png })), BUSY])
  } finally {
    decoder.hold = null
  }
})

test('a refused address and a failed request give their place back', async () => {
  const { get } = fetcher(() => { throw new Error('ECONNRESET') })
  for (let i = 0; i < 5; i++) for (const url of ['https://a.test/p', 'https://inside.test/p', 'http://a.test/p']) expect(await get(url)).not.toEqual(BUSY)
})

test('cards: four at once, one more goes without its photo', async () => {
  const { load, fetchFn } = loader({ 'https://a.test/p': () => new Response(jpeg) })
  expect((await Promise.all([1, 2, 3, 4, 5].map(() => load('https://a.test/p')))).map((b) => b !== null)).toEqual([true, true, true, true, false])
  expect(fetchFn).toHaveBeenCalledTimes(4)
})

test('a DNS lookup that never ends gives its place back at the deadline', async () => {
  const { get } = fetcher(() => new Response(png), {
    deadlineMs: 1000,
    lookupFn: (host: string) => (host === 'slow.test' ? new Promise(() => {}) : lookupFn(host)),
  })
  expect(await Promise.all([1, 2, 3].map(() => get('https://slow.test/p')))).toEqual([1, 2, 3].map(() => ({ why: NO_ANSWER })))
  await settled()
  expect(await get('https://a.test/p')).toEqual({ ok: png })
})
