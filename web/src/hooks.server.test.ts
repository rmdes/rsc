import { describe, test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { handle, handleFetch } from './hooks.server.ts'

// Matches the raw-fetch-mock convention this codebase's *.server.test.ts
// files already use for #lib/api calls (e.g. admin/api-keys/api-keys.server.test.ts,
// routes/layout.load.test.ts) — no vi.mock('#lib/api.ts'), just a fetch stub
// returning a real Response for getMe to parse.
function makeEvent(overrides: { pathname: string; method?: string; adminResponse?: { isAdmin?: boolean } | undefined }) {
	const fetchMock = vi.fn(async () =>
		overrides.adminResponse === undefined
			? new Response(null, { status: 401 })
			: new Response(JSON.stringify(overrides.adminResponse), { status: 200 })
	)
	const event = {
		url: new URL(`http://localhost${overrides.pathname}`),
		request: new Request(`http://localhost${overrides.pathname}`, { method: overrides.method ?? 'POST' }),
		fetch: fetchMock,
		cookies: { getAll: () => [] },
		locals: {} as App.Locals,
		isDataRequest: false
	}
	return { event, fetchMock }
}

describe('hooks.server handle — admin gate', () => {
	test('a non-GET request under /admin/ with no session is rejected before resolve runs', async () => {
		const { event } = makeEvent({ pathname: '/admin/api-keys', adminResponse: undefined })
		const resolve = vi.fn()
		await expect(handle({ event, resolve } as never)).rejects.toMatchObject({ status: 404 })
		expect(resolve).not.toHaveBeenCalled()
	})

	test('a non-GET request under /admin/ from a non-admin session is rejected', async () => {
		const { event } = makeEvent({ pathname: '/admin/sources/xyz', adminResponse: { isAdmin: false } })
		const resolve = vi.fn()
		await expect(handle({ event, resolve } as never)).rejects.toMatchObject({ status: 404 })
	})

	test('a non-GET request under /admin/ from an admin session resolves normally', async () => {
		const { event } = makeEvent({ pathname: '/admin/api-keys', adminResponse: { isAdmin: true } })
		const resolve = vi.fn(async () => new Response('ok'))
		const res = await handle({ event, resolve } as never)
		expect(resolve).toHaveBeenCalledOnce()
		expect(res.status).toBe(200)
	})

	test('a GET request under /admin/ is NOT intercepted by this hook (the existing layout gate already covers navigation; this hook only closes the action gap)', async () => {
		const { event, fetchMock } = makeEvent({ pathname: '/admin/api-keys', method: 'GET', adminResponse: undefined })
		const resolve = vi.fn(async () => new Response('ok'))
		await handle({ event, resolve } as never)
		expect(resolve).toHaveBeenCalledOnce()
		expect(fetchMock).not.toHaveBeenCalled() // no redundant getMe round-trip for GETs
	})

	test('a HEAD request under /admin/ is NOT intercepted either', async () => {
		const { event, fetchMock } = makeEvent({ pathname: '/admin/api-keys', method: 'HEAD', adminResponse: undefined })
		const resolve = vi.fn(async () => new Response('ok'))
		await handle({ event, resolve } as never)
		expect(resolve).toHaveBeenCalledOnce()
		expect(fetchMock).not.toHaveBeenCalled()
	})

	test('a request outside /admin/ is never checked', async () => {
		const { event, fetchMock } = makeEvent({ pathname: '/settings/api-keys', adminResponse: undefined })
		const resolve = vi.fn(async () => new Response('ok'))
		await handle({ event, resolve } as never)
		expect(resolve).toHaveBeenCalledOnce()
		expect(fetchMock).not.toHaveBeenCalled()
	})

	test('exactly /admin (no trailing segment) is still gated for non-GET', async () => {
		const { event } = makeEvent({ pathname: '/admin', adminResponse: undefined })
		const resolve = vi.fn()
		await expect(handle({ event, resolve } as never)).rejects.toMatchObject({ status: 404 })
	})
})

describe('hooks.server handle — deleted posts', () => {
	const run = async (over: { gone?: true; isDataRequest?: boolean }, page = new Response('the page', { headers: [['x-a', '1'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']] })) => {
		const { event } = makeEvent({ pathname: '/post/p1', method: 'GET' })
		event.isDataRequest = over.isDataRequest ?? false
		// load runs inside resolve
		return handle({ event, resolve: async () => { event.locals.gone = over.gone; return page } } as never)
	}
	test('a page that says it is gone answers 410 with the same body and headers', async () => {
		const res = await run({ gone: true })
		expect([res.status, await res.text(), res.headers.get('x-a'), res.headers.getSetCookie()]).toEqual([410, 'the page', '1', ['a=1', 'b=2']])
	})
	test('in-app navigation, other pages and errors keep their status', async () => {
		expect((await run({ gone: true, isDataRequest: true })).status).toBe(200)
		expect((await run({})).status).toBe(200)
		expect((await run({ gone: true }, new Response('broken', { status: 500 }))).status).toBe(500)
	})
})

describe('hooks.server handle — whose page it is', () => {
	const sent = async (locals: Partial<App.Locals>, type = 'text/html') => {
		const { event } = makeEvent({ pathname: '/', method: 'GET' })
		const resolve = async () => { Object.assign(event.locals, locals); return new Response('x', { headers: { 'content-type': type } }) }
		return (await handle({ event, resolve } as never)).headers.get('x-rsc-page')
	}
	test('a member, a visitor, and a page that core did not answer', async () => {
		expect(await sent({ viewer: 'u1' })).toBe('u1')
		expect(await sent({ viewer: '-' })).toBe('-')
		expect(await sent({ viewer: '-', down: true })).toBe('down')
	})
	test('also on a page that answers 410', async () => {
		expect(await sent({ viewer: 'u1', gone: true })).toBe('u1')
	})
	test.each([['u1', 'private, no-store'], ['-', null]])('the browser itself keeps no page of a member (%s), or Back after logging out would bring it back', async (viewer, cache) => {
		const { event } = makeEvent({ pathname: '/', method: 'GET' })
		const resolve = async () => { event.locals.viewer = viewer; return new Response('x', { headers: { 'content-type': 'text/html', etag: '"a"' } }) }
		expect((await handle({ event, resolve } as never)).headers.get('cache-control')).toBe(cache)
	})
	test('nothing where the layout did not run, and not on data', async () => {
		expect(await sent({})).toBeNull()
		expect(await sent({ viewer: 'u1' }, 'application/json')).toBeNull()
	})
})

describe('hooks.server handle — large requests', () => {
	const send = async (type: string, session: boolean, length = 5_000_000) => {
		const resolve = vi.fn(async () => new Response('ok'))
		const request = new Request('http://x/?/compose', { method: 'POST', headers: { 'content-type': type } })
		Object.defineProperty(request, 'headers', { value: new Headers({ 'content-type': type, 'content-length': String(length) }) })
		const cookies = { getAll: () => (session ? [{ name: 'rsc.session_token', value: 's' }] : []) }
		return (await handle({ event: { url: new URL(request.url), request, cookies, locals: {}, fetch: vi.fn() }, resolve } as never)).status
	}
	test('only a form of somebody with a session may be large', async () => {
		expect(await send('multipart/form-data; boundary=x', true)).toBe(200)
		expect(await send('multipart/form-data; boundary=x', false)).toBe(413)
		expect(await send('application/json', true)).toBe(413)
		expect(await send('application/json', false, 900_000)).toBe(200)
	})
})

describe('hooks.server handle — colours', () => {
	const template = readFileSync(new URL('./app.html', import.meta.url), 'utf8')
	// The <html> tag of a page. `look`: what the layout's load found; an error page may come without it.
	const tag = async (cookie?: string, look?: App.Locals['look']) => {
		const { event } = makeEvent({ pathname: '/', method: 'GET' })
		const cookies = { getAll: () => [], get: (name: string) => (name === 'rsc.look' ? cookie : undefined) }
		const resolve = async (_: unknown, o: { transformPageChunk: (chunk: { html: string; done: boolean }) => string }) => {
			event.locals.look = look
			return new Response(o.transformPageChunk({ html: template, done: true }))
		}
		const html = await (await handle({ event: { ...event, cookies }, resolve } as never)).text()
		expect(html).not.toContain('%rsc.look%')
		return /<html[^>]*>/.exec(html)![0]
	}
	test('palette and mode come from the cookie, light or dark only where chosen', async () => {
		expect(await tag('dark.nord')).toBe('<html lang="en" data-palette="nord" data-theme="dark">')
		expect(await tag('auto.gruvbox')).toBe('<html lang="en" data-palette="gruvbox">')
		expect(await tag('light.')).toBe('<html lang="en" data-palette="rsc" data-theme="light">')
	})
	test('only known values reach the attribute', async () => {
		for (const cookie of [undefined, '', 'evil.evil', '"><script>alert(1)</script>."><script>', '__proto__.constructor', 'toString.valueOf', '$&.$&']) expect(await tag(cookie), cookie).toBe('<html lang="en" data-palette="rsc">')
	})
	test('what the layout found counts: without a cookie the colours of the site', async () => {
		expect(await tag(undefined, { mode: 'auto', palette: 'solarized' })).toBe('<html lang="en" data-palette="solarized">')
		expect(await tag('dark.', { mode: 'dark', palette: 'solarized' })).toBe('<html lang="en" data-palette="solarized" data-theme="dark">')
	})
})

test('SvelteKit adds no cookies of its own to what web asks core', async () => {
	const fetch = vi.fn(async (_: Request) => new Response('ok'))
	await handleFetch({ request: new Request('http://localhost:8787/posts', { method: 'POST', body: 'x', headers: { cookie: 'a=1' } }), fetch } as never)
	const got = fetch.mock.calls[0][0]
	expect([got.credentials, got.headers.get('cookie'), got.method, await got.text()]).toEqual(['omit', 'a=1', 'POST', 'x'])
})

test('a form of very many fields is refused before it is read; a long text is not', async () => {
	const send = async (body: string, size: string | null) => {
		const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', ...(size && { 'content-length': size }) }
		const event = { url: new URL('http://x/login'), request: new Request('http://x/login', { method: 'POST', headers, body }), cookies: { get: () => undefined, getAll: () => [] }, locals: {}, isDataRequest: false }
		const res = await handle({ event, resolve: async () => new Response(await event.request.text()) } as never)
		return { status: res.status, body: await res.text() }
	}
	const many = 'a&'.repeat(400_000), long = `content=${'x'.repeat(200_000)}&b=1`
	expect((await send(many, String(many.length))).status).toBe(413)
	expect((await send(many, null)).status).toBe(413)
	expect(await send(long, String(long.length))).toEqual({ status: 200, body: long })
})
