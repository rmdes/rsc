import { test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { actions } from './+page.server.ts'

function formRequest(action: string, fields: Record<string, string>): Request {
	const body = new URLSearchParams(fields)
	return new Request(`http://x/?/${action}`, { method: 'POST', body })
}

// A session cookie already present → no mint path runs; ensureSessionFetch
// checks it with GET /me, then wraps `fetch` with the Cookie/Origin headers.
function sessionedEvent(request: Request, fetch: ReturnType<typeof vi.fn>) {
	return {
		params: {},
		request,
		fetch,
		url: new URL('http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
	}
}

test('compose posts content and redirects (session already present, no mint)', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 201 }))
	await expect(actions.compose(sessionedEvent(formRequest('compose', { content: 'hi' }), fetch) as never)).rejects.toMatchObject({
		status: 303
	}) // redirect throws
	expect(fetch).toHaveBeenCalledTimes(2) // the /me check, then the post; no mint call
	expect(String(fetch.mock.calls[0][0])).toMatch(/\/me$/)
	const init = fetch.mock.calls[1][1] as RequestInit
	expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s1')
	expect(JSON.parse(String(init.body))).toEqual({ content: 'hi' })
})

test('compose mints an anonymous session first when there is none yet', async () => {
	const mintRes = new Response(null, {
		headers: { 'set-cookie': 'rsc.session_token=minted; Path=/; HttpOnly; Max-Age=600' }
	})
	const fetch = vi.fn(async (url: string | URL | Request, ..._rest: unknown[]) =>
		String(url).includes('/sign-in/anonymous') ? mintRes : new Response(null, { status: 201 })
	)
	const event = {
		request: formRequest('compose', { content: 'hi' }),
		fetch,
		url: new URL('http://x/'),
		cookies: { getAll: () => [], set: vi.fn(), delete: vi.fn() },
		getClientAddress: () => '203.0.113.5'
	}
	await expect(actions.compose(event as never)).rejects.toMatchObject({ status: 303 })
	expect(fetch).toHaveBeenCalledTimes(2) // mint, then the sessioned createPost call
	const postInit = fetch.mock.calls[1][1] as RequestInit
	expect(new Headers(postInit.headers).get('cookie')).toBe('rsc.session_token=minted')
})

test('compose fails without content', async () => {
	const fetch = vi.fn()
	const res = await actions.compose(sessionedEvent(formRequest('compose', {}), fetch) as never)
	expect(res).toMatchObject({ status: 400 })
	expect(fetch).not.toHaveBeenCalled()
})

test('compose returns fail(400) when the core rejects the request', async () => {
	const fetch = vi.fn(async () => new Response(null, { status: 400 }))
	const res = await actions.compose(sessionedEvent(formRequest('compose', { content: 'hi' }), fetch) as never)
	expect(res).toMatchObject({ status: 400 })
	expect((res as { data: { error: string } }).data.error).toMatch(/createPost/)
})


test('subscribe surfaces the cap error from the source endpoint', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'subscription limit reached' }), { status: 429 }))
	const capped = await actions.subscribe(sessionedEvent(formRequest('subscribe', { url: 'https://ex.com/f.xml', commandId: 'cmd-1' }), fetch) as never)
	expect(capped).toMatchObject({ status: 400 })
	expect((capped as { data: { error: string } }).data.error).toMatch(/subscription limit reached/)
})

test('SvelteKit CSRF origin check stays on (SEC-2: it is the real browser-boundary defense)', () => {
	// No svelte.config.js exists in this repo — the sveltekit() vite plugin
	// (web/vite.config.ts) is the only place kit config could disable it.
	const cfg = readFileSync(new URL('../../vite.config.ts', import.meta.url), 'utf8')
	expect(cfg).not.toMatch(/checkOrigin\s*:\s*false/)
	expect(cfg).not.toMatch(/csrf\s*:\s*false/)
})

test('compose redirects back to the active tab; invalid tab params are dropped', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 201 }))
	const good = sessionedEvent(formRequest('compose', { content: 'hi' }), fetch)
	good.url = new URL('http://x/?tab=local&/compose')
	await expect(actions.compose(good as never)).rejects.toMatchObject({ status: 303, location: '/?tab=local' })
	const bad = sessionedEvent(formRequest('compose', { content: 'hi' }), fetch)
	bad.url = new URL('http://x/?tab=evil&/compose')
	await expect(actions.compose(bad as never)).rejects.toMatchObject({ status: 303, location: '/' })
})


// --- v2 source registry -------------------------------------------------------

test('subscribe posts url+commandId to the v2 source endpoint', async () => {
	const fetch = vi.fn(
		async (..._a: unknown[]) =>
			new Response(
				JSON.stringify({ subscription: { sourceId: 's1', url: 'https://ex.com/f.xml', attributionMode: 'single_publisher', subscriptionState: 'active', availability: 'available' } }),
				{ status: 201 }
			)
	)
	const event = sessionedEvent(formRequest('subscribe', { url: 'https://ex.com/f.xml', commandId: 'cmd-1' }), fetch)
	await expect(actions.subscribe(event as never)).rejects.toMatchObject({ status: 303, location: '/?tab=personal&sub=added' })
	const post = fetch.mock.calls.find((c) => String(c[0]).includes('/me/subscriptions')) as unknown as [string, RequestInit]
	expect(JSON.parse(String(post[1].body))).toEqual({ url: 'https://ex.com/f.xml', commandId: 'cmd-1' }) // no `type` under v2
})

test('a pending v2 subscription lands on the neutral awaiting-review flash', async () => {
	const fetch = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ subscription: 'pending', message: 'This source is awaiting review.' }), { status: 202 }))
	const event = sessionedEvent(formRequest('subscribe', { url: 'https://ex.com/f.xml', commandId: 'cmd-2' }), fetch)
	await expect(actions.subscribe(event as never)).rejects.toMatchObject({ status: 303, location: '/?tab=personal&sub=pending' })
})

test('a v2 subscribe that resolves to a local account still lands on the personal river flash', async () => {
	const fetch = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ follow: { kind: 'local', id: 'u1', handle: 'bob', displayName: 'Bob' } }), { status: 201 }))
	const event = sessionedEvent(formRequest('subscribe', { url: 'https://x/users/bob/feed.xml', commandId: 'cmd-3' }), fetch)
	await expect(actions.subscribe(event as never)).rejects.toMatchObject({ status: 303, location: '/?tab=personal&feed=bob' })
})

// --- deletePost routing (Task 5) ----------------------------------------------
// Drives the real actions.deletePost, not #lib/api's deletePost directly, so a
// field-name typo in the action's `form.get('asAdmin')` parse (e.g. 'isAdmin',
// 'asadmin') would fail these — unlike a test that calls deletePost() itself.

// The Critical this pins: core's DELETE /admin/posts/:id REQUIRES a JSON body
// ({category, note?}) — sending none 400s "category invalid" and every admin
// removal silently no-ops. The category comes from the rendered <select>
// (web/src/routes/+page.svelte), read here the same way moderate() reads it
// on admin/items/[id]/+page.server.ts.
test('actions.deletePost: asAdmin=1 hits the admin route WITH the chosen category', async () => {
	const fetch = vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }))
	const event = sessionedEvent(formRequest('deletePost', { id: 'p1', asAdmin: '1', category: 'spam', note: 'off-topic' }), fetch)
	await actions.deletePost(event as never)
	const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
	expect(url).toContain('/admin/posts/p1')
	expect(JSON.parse(String(init.body))).toEqual({ category: 'spam', note: 'off-topic' })
})

test('actions.deletePost: an admin removal with no category is refused before calling core', async () => {
	const fetch = vi.fn()
	const event = sessionedEvent(formRequest('deletePost', { id: 'p1', asAdmin: '1' }), fetch)
	const res = await actions.deletePost(event as never)
	expect(res).toMatchObject({ status: 400 })
	expect(fetch).not.toHaveBeenCalled()
})

test('actions.deletePost: asAdmin="" hits the self-serve route with NO body', async () => {
	const fetch = vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }))
	const event = sessionedEvent(formRequest('deletePost', { id: 'p1', asAdmin: '' }), fetch)
	await actions.deletePost(event as never)
	const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
	expect(url).toContain('/posts/p1')
	expect(url).not.toContain('/admin/')
	expect(init.body).toBeUndefined()
})

test('actions.deletePost: asAdmin field absent falls back to the self-serve route', async () => {
	const fetch = vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }))
	const event = sessionedEvent(formRequest('deletePost', { id: 'p1' }), fetch)
	await actions.deletePost(event as never)
	expect(fetch.mock.calls[0][0]).not.toContain('/admin/')
})

test('compose from a tab lands back on it with the waiting notice when the post is held', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ held: true }), { status: 202 }))
	const event = { ...sessionedEvent(formRequest('compose', { content: 'hi' }), fetch), url: new URL('http://x/?tab=local&/compose') }
	await expect(actions.compose(event as never)).rejects.toMatchObject({ status: 303, location: '/?tab=local&held=1' })
})

test('deleteHeld deletes the own waiting post and returns to the tab', async () => {
	const fetch = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ ok: true })))
	const event = { ...sessionedEvent(formRequest('deleteHeld', { id: 'h1' }), fetch), url: new URL('http://x/?tab=local&/deleteHeld') }
	await expect(actions.deleteHeld(event as never)).rejects.toMatchObject({ status: 303, location: '/?tab=local' })
	const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
	expect(url).toContain('/me/held-posts/h1')
	expect(init.method).toBe('DELETE')
	expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s1')
})

const ANSWER = { reason: null, status: null, canForce: false, more: false, choices: [{ url: 'https://a.test/f', picked: true }] }
const picked = (fields: [string, string][]) => new Request('http://x/?/subscribePicked', { method: 'POST', body: new URLSearchParams(fields) })
const sentTo = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)) as { url: string; commandId: string; check?: boolean })

test('subscribe shows what core found at an address that is no feed', async () => {
	const fetch = vi.fn(async () => Response.json({ error: 'choose a feed', ...ANSWER }, { status: 422 }))
	const res = await actions.subscribe(sessionedEvent(formRequest('subscribe', { url: 'a.test', commandId: 'c' }), fetch) as never)
	expect(res).toMatchObject({ status: 422, data: { url: 'a.test', answer: ANSWER } })
})

test('subscribePicked saves each ticked address unread, under its own command', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => Response.json({ subscription: {} }, { status: 201 }))
	const both: [string, string][] = [['commandId', 'c'], ['url', 'https://a.test/1'], ['url', 'https://a.test/2']]
	await expect(actions.subscribePicked(sessionedEvent(picked(both), fetch) as never)).rejects.toMatchObject({ status: 303, location: '/?tab=personal&sub=added' })
	const [one, two] = sentTo(fetch)
	expect([one.url, two.url, one.check, two.check]).toEqual(['https://a.test/1', 'https://a.test/2', false, false])
	expect(one.commandId).not.toBe(two.commandId)
	await expect(actions.subscribePicked(sessionedEvent(picked([both[0], both[2]]), fetch) as never)).rejects.toMatchObject({ status: 303 })
	expect(sentTo(fetch)[2]).toEqual(two)
})

test('subscribePicked names the outcome of each address when one failed', async () => {
	const fetch = vi.fn(async (_u: unknown, init: RequestInit) => {
		const { url } = JSON.parse(String(init.body))
		if (url === 'https://a.test/2') return Response.json({ reason: 'unavailable', status: null, canForce: false, choices: [], more: false }, { status: 422 })
		if (url === 'https://a.test/3') return Response.json({ error: 'subscription limit reached' }, { status: 429 })
		return Response.json({ subscription: 'pending' }, { status: 202 })
	})
	const res = await actions.subscribePicked(sessionedEvent(picked([['url', 'https://a.test/1'], ['url', 'https://a.test/2'], ['url', 'https://a.test/3']]), fetch) as never)
	expect(res).toMatchObject({ status: 400, data: { outcomes: [
		{ url: 'https://a.test/1', error: null, pending: true },
		{ url: 'https://a.test/2', error: expect.stringContaining("RSC can't subscribe to this address") },
		{ url: 'https://a.test/3', error: 'subscription limit reached' }
	] } })
})

test('subscribePicked with nothing ticked asks for one and keeps the address', async () => {
	const fetch = vi.fn()
	const res = await actions.subscribePicked(sessionedEvent(picked([['typed', 'a.test']]), fetch) as never)
	expect(res).toMatchObject({ status: 400, data: { error: 'Tick at least one feed.', url: 'a.test' } })
	expect(fetch).not.toHaveBeenCalled()
})
