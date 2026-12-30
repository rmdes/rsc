import { test, expect, vi } from 'vitest'
import { GET as post } from './post/[id]/card.jpg/+server.ts'
import { GET as person } from './u/[handle]/card.jpg/+server.ts'
import { GET as publisher } from './p/[publisherId]/card.jpg/+server.ts'
import { GET as cardAuthor } from './page-card/[id]/author.jpg/+server.ts'
import { GET as cardPicture } from './page-card/[id]/picture.jpg/+server.ts'
import { GET as linkPicture } from './link-card/[id]/picture.jpg/+server.ts'

const core = (status = 200) => vi.fn(async (..._a: unknown[]) => new Response('jpg', { status, headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=600', 'retry-after': '30', 'set-cookie': 'a=b' } }))

test.each([
	[post, { id: 'a/../b' }, '/post/a%2F..%2Fb/card.jpg'],
	[person, { handle: 'ann' }, '/users/ann/card.jpg'],
	[publisher, { publisherId: 'p1' }, '/publishers/p1/card.jpg'],
	[cardAuthor, { id: 'a/../b' }, '/page-cards/a%2F..%2Fb/author.jpg'],
	[cardPicture, { id: 'c1' }, '/page-cards/c1/picture.jpg'],
	[linkPicture, { id: 'a/../b' }, '/link-cards/a%2F..%2Fb/picture.jpg']
])('passes the card on, without cookies or the query', async (GET, params, path) => {
	const fetch = core()
	const res = await GET({ params, fetch, url: new URL('http://x/?v=1') } as never)
	expect(String(fetch.mock.calls[0][0]).endsWith(path)).toBe(true)
	expect(fetch.mock.calls[0][1]).toEqual({ credentials: 'omit' })
	expect(res.headers.get('cache-control')).toBe('public, max-age=600')
	expect(res.headers.get('x-content-type-options')).toBe('nosniff')
	expect(res.headers.get('set-cookie')).toBeNull()
})

test('an error keeps its status', async () => {
	const res = await post({ params: { id: 'x' }, fetch: core(503) } as never)
	expect([res.status, res.headers.get('retry-after')]).toEqual([503, '30'])
})

test('core unreachable asks to come back', async () => {
	const res = await post({ params: { id: 'x' }, fetch: vi.fn(async () => { throw new TypeError('fetch failed') }) } as never)
	expect([res.status, res.headers.get('retry-after')]).toEqual([503, '30'])
})
