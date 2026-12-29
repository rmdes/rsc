import { test, expect, vi } from 'vitest'
import { load } from './+page.server.ts'

// The publisher page reuses core's /timeline?publisher=<stableId> lens (spec §3.6).

const publisherLens = { kind: 'publisher', publisher: { id: 'pub1', displayName: 'Pub One', canonicalFeedUrl: 'https://ex.com/f.xml', identityLevel: 'feed_anchored' } }

const fails = (fetch: unknown, status: number) =>
	expect((load as (e: never) => unknown)({ fetch, params: { publisherId: 'pub1' }, url: new URL('http://x/p/pub1'), parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } }) } as never)).rejects.toMatchObject({ status })

test.each([404, 400])('core answering %i (no public publisher, a bad ?before=) → 404', async (status) => {
	await fails(vi.fn(async () => new Response('nope', { status })), 404)
})

test('a valid v2 envelope whose lens is NOT a publisher → 404 (never /u, never a cast)', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ model: 'logical-v2', lens: { kind: 'public' }, timeline: [], nextCursor: null, journalCursor: 'jc' }), { status: 200 }))
	await fails(fetch, 404)
})

test('an empty descriptor (valid publisher lens, no items) still renders', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ model: 'logical-v2', lens: publisherLens, timeline: [], nextCursor: null, journalCursor: 'jc' }), { status: 200 }))
	const out = (await load({ fetch, params: { publisherId: 'pub1' }, url: new URL('http://x/p/pub1'), parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } }) } as never)) as {
		publisher: { id: string; displayName: string }
		timeline: unknown[]
		nextCursor: string | null
		isFirstPage: boolean
		meta: unknown
	}
	expect(out.meta).toMatchObject({ title: 'Pub One — RSC', description: 'Posts by Pub One on RSC' })
	expect(out.publisher.id).toBe('pub1')
	expect(out.publisher.displayName).toBe('Pub One')
	expect(out.timeline).toEqual([])
	expect(out.nextCursor).toBeNull()
	expect(out.isFirstPage).toBe(true)
})

test.each([
	['a core failure', '{}', 500],
	['a malformed core reply', '{"model":"other"}', 200]
])('%s is a 503, not a missing page', async (_what, body, status) => {
	await fails(vi.fn(async () => new Response(body, { status })), 503)
})
