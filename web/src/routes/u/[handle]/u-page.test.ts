import { test, expect, vi } from 'vitest'
import { load, actions } from './+page.server.ts'

// V4 §3.5 — the permanent reserved-handle redirect. /u is local accounts only;
// a legacy remote handle converted from a single_publisher source is reserved
// at conversion and redirects to its publisher page (an aggregate source's
// handle is never reserved, so it just 404s as any unreserved handle would).

const isHandle = (u: unknown) => String(u).includes('/handles/')
const isStats = (u: unknown) => String(u).includes('/stats')
const reserved = (publisherId: string) =>
	new Response(JSON.stringify({ model: 'logical-v2', handle: 'alice', reserved: true, publisherId }), { status: 200 })
const notReserved = () => new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
const stats = () => new Response(JSON.stringify({ posts: 0, followers: 0, following: 0, feeds: 0, kind: 'local' }), { status: 200 })

const item = {
	kind: 'logical_item',
	id: 'i1',
	origin: 'local',
	parentResolutionState: 'none',
	parentLogicalItemId: null,
	threadRootId: null,
	selectedAuthor: { kind: 'local', id: 'l1', handle: 'alice', displayName: 'Alice' },
	title: null,
	content: 'hello from alice',
	contentMarkdown: null,
	permalink: '/post/i1',
	sourceLink: null,
	replyContext: null,
	enclosures: [],
	publishedAt: '2026-07-20T00:00:00.000Z',
	updatedAt: null,
	updatedAtProvenance: null,
	directReplyCount: 0,
	conversationReplyCount: 0,
	classification: { personal: false, federated: false }
}
const river = () =>
	new Response(
		JSON.stringify({
			model: 'logical-v2',
			lens: { kind: 'local_author', account: { id: 'l1', handle: 'alice', displayName: 'Alice' } },
			timeline: [item],
			nextCursor: null,
			journalCursor: 'jc'
		}),
		{ status: 200 }
	)

const call = (load: unknown, fetch: unknown) =>
	(load as (e: never) => Promise<unknown>)({ fetch, cookies: { getAll: () => [] }, params: { handle: 'alice' }, url: new URL('http://x/u/alice'), parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } }) } as never)

test('a reserved handle 308-redirects to its publisher page', async () => {
	const fetch = vi.fn(async (u: string | URL) => (isHandle(u) ? reserved('pub1') : isStats(u) ? stats() : river()))
	await expect(call(load, fetch)).rejects.toMatchObject({ status: 308, location: '/p/pub1' })
	// the lookup is asked before the river — a page we are about to leave is never fetched
	expect(fetch.mock.calls.some((c) => String(c[0]).includes('/handles/alice'))).toBe(true)
})

test('a live local handle renders as today — no redirect', async () => {
	const fetch = vi.fn(async (u: string | URL) => (isHandle(u) ? notReserved() : isStats(u) ? stats() : river()))
	const out = (await call(load, fetch)) as {
		handle: string
		timeline: Array<{ id: string; contentHtml?: string }>
		coreDown?: boolean
		meta?: unknown
	}
	expect(out.coreDown).toBeUndefined()
	expect(out.meta).toMatchObject({ title: '@alice — RSC', ogTitle: 'Alice' })
	expect(out.handle).toBe('alice')
	expect(out.timeline[0].id).toBe('i1')
	expect(out.timeline[0].contentHtml).toContain('hello from alice') // enriched through the sanitize twin
	expect(fetch.mock.calls.some((c) => String(c[0]).includes('author=alice'))).toBe(true)
})

test('an uppercase address names the account by its own handle', async () => {
	const fetch = vi.fn(async (u: string | URL) => (isHandle(u) ? notReserved() : isStats(u) ? stats() : river()))
	const event = { fetch, cookies: { getAll: () => [] }, params: { handle: 'Alice' }, url: new URL('http://x/u/Alice'), parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } }) }
	const { meta } = (await load(event as never)) as { meta: { image: string } }
	expect(meta).toMatchObject({ title: '@alice — RSC', canonical: 'http://x/u/alice' })
	expect(meta.image).toMatch(/^\/u\/alice\/card\.jpg\?v=/)
})

test('an unknown handle 404s instead of rendering a blank river', async () => {
	// core /users/:handle/stats 404s an unresolved handle; the page must surface
	// that as a not-found, not a blank timeline. The river is never fetched.
	const stats404 = () => new Response(JSON.stringify({ error: 'unknown user' }), { status: 404 })
	const fetch = vi.fn(async (u: string | URL) => (isHandle(u) ? notReserved() : isStats(u) ? stats404() : river()))
	await expect(call(load, fetch)).rejects.toMatchObject({ status: 404 })
	expect(fetch.mock.calls.some((c) => String(c[0]).includes('author=alice'))).toBe(false)
})

test('the redirect still fires after the target is purged — no post-purge branch (spec WP5)', async () => {
	// The reservation outlives source removal and purge; core keeps answering the
	// lookup, and /p/:publisherId 404s through the ordinary not-found path.
	const fetch = vi.fn(async (u: string | URL) => (isHandle(u) ? reserved('gone1') : isStats(u) ? stats() : river()))
	await expect(call(load, fetch)).rejects.toMatchObject({ status: 308, location: '/p/gone1' })
})

test('a lookup failure degrades to the ordinary page instead of a redirect', async () => {
	const fetch = vi.fn(async (u: string | URL) => (isHandle(u) ? new Response('boom', { status: 500 }) : isStats(u) ? stats() : river()))
	const out = (await call(load, fetch)) as { timeline: unknown[]; coreDown?: boolean }
	expect(out.coreDown).toBeUndefined()
	expect(out.timeline).toHaveLength(1)
})

// --- who is looking, and Follow --------------------------------------------------

const ann = { user: { id: 'a', handle: 'ann', displayName: 'Ann', kind: 'local' }, isAnonymous: false }
const alice = { ...ann, user: { ...ann.user, handle: 'alice' } }
const cookies = (...names: string[]) => ({ getAll: () => names.map((name) => ({ name, value: 's' })) })
function core(over: Record<string, () => Response> = {}) {
	const profile = { bio: 'Bakes bread.', role: '', pronouns: '', place: '', links: [], avatar: null }
	const answers: Record<string, () => Response> = {
		'/users/alice/stats': () => Response.json({ posts: 0, followers: 0, following: 0, kind: 'local', displayName: 'Alice', profile }),
		'/timeline': river, '/me/profile': () => Response.json({ profile, picture: 'data:image/jpeg;base64,AA==' }),
		'/me/following': () => Response.json({ localFollows: [{ kind: 'local', id: 'l1', handle: 'alice', displayName: 'Alice' }], sourceSubscriptions: [] }), ...over
	}
	return vi.fn(async (u: string, _init?: RequestInit) => (answers[new URL(u).pathname] ?? notReserved)())
}
const visit = async (me: unknown, fetch: ReturnType<typeof core>) =>
	(await load({ fetch, cookies: cookies('rsc.session_token'), params: { handle: 'alice' }, url: new URL('http://x/u/alice'), parent: async () => ({ me, site: { name: 'RSC', description: '', imageUrl: null } }) } as never)) as Record<string, unknown>
const asked = (fetch: ReturnType<typeof core>) => fetch.mock.calls.map(([u]) => new URL(u).pathname)

test('a member is told whether they follow; a guest or visitor is not', async () => {
	expect(await visit(ann, core())).toMatchObject({ following: true, isOwner: false, picture: null, displayName: 'Alice', meta: { description: 'Bakes bread.' } })
	expect(await visit(ann, core({ '/me/following': () => Response.json({ localFollows: [], sourceSubscriptions: [] }) }))).toMatchObject({ following: false })
	expect(await visit(ann, core({ '/me/following': () => new Response('', { status: 500 }) }))).toMatchObject({ following: null, displayName: 'Alice' })
	for (const me of [null, { ...ann, isAnonymous: true }]) {
		const fetch = core()
		expect(await visit(me, fetch)).toMatchObject({ following: null })
		expect(asked(fetch)).not.toContain('/me/following')
	}
})

test('your own page is asked for as you, with your own picture', async () => {
	const fetch = core()
	expect(await visit(alice, fetch)).toMatchObject({ isOwner: true, following: null, picture: 'data:image/jpeg;base64,AA==' })
	const [, init] = fetch.mock.calls.find(([u]) => u.includes('/stats'))!
	expect(new Headers(init?.headers).get('cookie')).toBe('rsc.session_token=s')
	expect(await visit(alice, core({ '/me/profile': () => new Response('', { status: 500 }) }))).toMatchObject({ picture: null, displayName: 'Alice' })
})

const press = (fetch: unknown, ...names: string[]) => ({ fetch, cookies: cookies(...names), params: { handle: 'alice' }, url: new URL('http://x/u/alice') }) as never

test('follow and unfollow act on the person of the page', async () => {
	const fetch = vi.fn(async (_u: string, _init?: RequestInit) => Response.json({ ok: true }))
	expect(await actions.follow(press(fetch, 'rsc.session_token'))).toEqual({ ok: true })
	expect(await actions.unfollow(press(fetch, 'rsc.session_token'))).toEqual({ ok: true })
	expect(fetch.mock.calls.map(([u, i]) => [i?.method, new URL(u).pathname, i?.body])).toEqual([['POST', '/me/follows', '{"handle":"alice"}'], ['DELETE', '/me/follows/alice', undefined]])
})

test('without a session nothing is sent, and no guest is made', async () => {
	const fetch = vi.fn()
	expect(await actions.follow(press(fetch))).toMatchObject({ status: 401 })
	expect(await actions.unfollow(press(fetch, 'other'))).toMatchObject({ status: 401 })
	expect(fetch).not.toHaveBeenCalled()
})

test('a refusal keeps its reason; a core that is down says so', async () => {
	const answer = (r: () => Promise<Response>) => actions.follow(press(vi.fn(r), 'rsc.session_token'))
	expect(await answer(async () => Response.json({ error: 'unknown user' }, { status: 404 }))).toMatchObject({ status: 404, data: { error: 'unknown user' } })
	expect(await answer(async () => Response.json({ error: 'no session' }, { status: 401 }))).toMatchObject({ status: 401, data: { error: 'Log in to follow people.' } })
	expect(await answer(async () => { throw new Error('ECONNREFUSED') })).toMatchObject({ status: 503, data: { error: "Can't do that right now. Try again shortly." } })
})

test('a name somebody gave up leads to the same page under the new one', async () => {
	const following = await import('./following/+page.server.ts')
	const moved = vi.fn(async () => Response.json({ movedTo: 'alicia' }))
	const go = (page: { load: unknown }, path: string) =>
		(page.load as (e: never) => Promise<unknown>)({ fetch: moved, params: { handle: 'alice' }, url: new URL(`http://x${path}`), cookies: { getAll: () => [] }, parent: async () => ({ site: { name: 'RSC' } }) } as never)
	await expect(go({ load }, '/u/alice?before=c')).rejects.toMatchObject({ status: 307, location: '/u/alicia?before=c' })
	await expect(go(following, '/u/alice/following')).rejects.toMatchObject({ status: 307, location: '/u/alicia/following' })
	expect(moved).toHaveBeenCalledTimes(2) // nothing else is asked
})
