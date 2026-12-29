import { test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createPhotoLoader } from '../src/cards/photo.ts'

const jpeg = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))
const lookupFn = async (host: string) => [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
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
