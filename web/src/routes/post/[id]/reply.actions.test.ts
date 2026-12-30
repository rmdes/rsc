import { test, expect, vi } from 'vitest'
import { actions } from './+page.server.ts'

function formRequest(fields: Record<string, string>): Request {
	const body = new URLSearchParams(fields)
	return new Request('http://x/?/reply', { method: 'POST', body })
}

// A session cookie already present → no mint path runs; ensureSessionFetch
// checks it with GET /me, then wraps `fetch` with the Cookie/Origin headers.
function sessionedEvent(fields: Record<string, string>, fetch: ReturnType<typeof vi.fn>, id = 'post-1') {
	return {
		request: formRequest(fields),
		fetch,
		params: { id },
		url: new URL('http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
	}
}

test('reply posts content with the viewed post as target and redirects', async () => {
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 201 }))
	await expect(actions.reply(sessionedEvent({ content: 'a reply' }, fetch) as never)).rejects.toMatchObject({ status: 303 })
	const body = JSON.parse(String(fetch.mock.calls[1][1]?.body))
	expect(body.content).toBe('a reply')
	expect(body.inReplyTo).toBe('post-1')
	expect(body).not.toHaveProperty('answers')
})

test('reply mints an anonymous session first when there is none yet', async () => {
	const mintRes = new Response(null, {
		headers: { 'set-cookie': 'rsc.session_token=minted; Path=/; HttpOnly; Max-Age=600' }
	})
	const fetch = vi.fn(async (url: string | URL | Request, ..._rest: unknown[]) =>
		String(url).includes('/sign-in/anonymous') ? mintRes : new Response(null, { status: 201 })
	)
	const event = {
		request: formRequest({ content: 'a reply' }),
		fetch,
		params: { id: 'post-1' },
		url: new URL('http://x/'),
		cookies: { getAll: () => [], set: vi.fn(), delete: vi.fn() },
		getClientAddress: () => '203.0.113.5'
	}
	await expect(actions.reply(event as never)).rejects.toMatchObject({ status: 303 })
	expect(fetch).toHaveBeenCalledTimes(2)
	const postInit = fetch.mock.calls[1][1] as RequestInit
	expect(new Headers(postInit.headers).get('cookie')).toBe('rsc.session_token=minted')
})

test('reply fails without content', async () => {
	const fetch = vi.fn()
	const res = await actions.reply(sessionedEvent({}, fetch) as never)
	expect(res).toMatchObject({ status: 400 })
	expect(fetch).not.toHaveBeenCalled()
})

test('a held reply returns to the conversation with the waiting notice', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ held: true }), { status: 202 }))
	await expect(actions.reply(sessionedEvent({ content: 'a reply' }, fetch) as never)).rejects.toMatchObject({ status: 303, location: '/post/post-1?held=1' })
})

test('an answer to a response names it; a response hidden since is said in plain words, the text kept', async () => {
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 201 }))
	await expect(actions.reply(sessionedEvent({ content: 'a reply', answers: 'w1' }, fetch) as never)).rejects.toMatchObject({ status: 303, location: '/post/post-1' })
	expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ content: 'a reply', inReplyTo: 'post-1', answers: 'w1' })
	const refused = vi.fn(async (url: string) => (String(url).endsWith('/me') ? new Response('{}') : new Response('{"error":"unknown response"}', { status: 404 })))
	expect(await actions.reply(sessionedEvent({ content: 'a reply', answers: 'w1' }, refused) as never)).toMatchObject({
		status: 409, data: { error: 'That interaction is no longer shown. Send again to reply to the post.', content: 'a reply' }
	})
	const busy = vi.fn(async (url: string) => (String(url).endsWith('/me') ? new Response('{}') : new Response('{"error":"slow down"}', { status: 429 })))
	expect(await actions.reply(sessionedEvent({ content: 'a reply', answers: 'w1' }, busy) as never)).toMatchObject({ status: 400, data: { error: 'slow down', content: 'a reply' } })
})
