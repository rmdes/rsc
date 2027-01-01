import { test, expect, vi } from 'vitest'
import { load } from './+layout.server.ts'

const depends = vi.fn()

function configResponse(mailEnabled: boolean) {
	return new Response(JSON.stringify({ ok: true, mailEnabled, tabs: { labels: {}, subtitles: {} } }), { status: 200 })
}

const DEFAULT_LOOK = { look: { mode: 'auto', palette: 'rsc' }, views: { local: 'full', federated: 'cards', personal: 'short', public: 'list', 'for-you': 'short', pages: 'short' }, appIcon: '/app-icon.png?v=1' }
const DEFAULT_LABELS = { local: 'Local', federated: 'Federated', personal: 'Following', public: 'Explore' }
const DEFAULT_SITE = {
	name: 'RSC',
	description: 'A social timeline built on open feeds, where people who post here and people who post from their own site are equal citizens.',
	imageUrl: null
}
const DEFAULT_SUBTITLES = {
	local: 'Posts written here, on this instance',
	federated: 'Posts from the instances this one federates with',
	personal: 'Everything from you and the people you follow',
	public: 'Every post and feed across this instance'
}

test('load returns me: null and the mail flag, without calling /me, when there is no session cookie', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => configResponse(true))
	const result = await load({ depends, locals: {}, fetch, cookies: { get: () => undefined, getAll: () => [] }, url: new URL('http://x/') } as never)
	expect(result).toEqual({ me: null, mailEnabled: true, registrationOpen: true, mustLogInToPost: false, tab: 'public', tabLabels: DEFAULT_LABELS, tabSubtitles: DEFAULT_SUBTITLES, site: DEFAULT_SITE, ...DEFAULT_LOOK })
	expect(fetch).toHaveBeenCalledTimes(1)
	expect(String(fetch.mock.calls[0][0])).toContain('/instance/config')
})

test('load forwards the session cookie and returns getMe() alongside the mail flag', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => {
		const input = _args[0]
		if (String(input).includes('/instance/config')) return configResponse(false)
		return new Response(JSON.stringify({ user: { id: 'u1', handle: 'a' }, isAnonymous: true }), { status: 200 })
	})
	const cookies = { get: () => undefined, getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
	const result = await load({ depends, locals: {}, fetch, cookies, url: new URL('http://x/') } as never)
	expect(result).toEqual({
		me: { user: { id: 'u1', handle: 'a' }, isAnonymous: true },
		mailEnabled: false,
		registrationOpen: true,
		mustLogInToPost: false,
		tab: 'public',
		tabLabels: DEFAULT_LABELS,
		tabSubtitles: DEFAULT_SUBTITLES,
		site: DEFAULT_SITE,
		...DEFAULT_LOOK
	})
	const [, init] = fetch.mock.calls.find((c) => !String(c[0]).includes('/instance/config')) as [string, RequestInit]
	expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s1')
})

test('load degrades to me: null, mailEnabled: false when the core is unreachable', async () => {
	const fetch = vi.fn(async () => {
		throw new Error('fetch failed')
	})
	const cookies = { get: () => undefined, getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
	const result = await load({ depends, locals: {}, fetch, cookies, url: new URL('http://x/') } as never)
	expect(result).toEqual({ me: null, meUnknown: true, mailEnabled: false, registrationOpen: true, mustLogInToPost: false, tab: 'public', tabLabels: DEFAULT_LABELS, tabSubtitles: DEFAULT_SUBTITLES, site: DEFAULT_SITE, ...DEFAULT_LOOK })
})

test('subscribeCommandId mints a UUID only on / for a non-anonymous session, and is absent everywhere else', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => configResponse(true))
	const cookies = { get: () => undefined, getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
	// registered session, home page: minted
	const registeredFetch = vi.fn(async (..._args: unknown[]) => {
		const input = _args[0]
		if (String(input).includes('/instance/config')) return configResponse(true)
		return new Response(JSON.stringify({ user: { id: 'u1', handle: 'a' }, isAnonymous: false }), { status: 200 })
	})
	const onHome = await load({ depends, locals: {}, fetch: registeredFetch, cookies, url: new URL('http://x/') } as never)
	expect((onHome as { subscribeCommandId?: string }).subscribeCommandId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
	// same session, a different route: not minted
	const elsewhere = await load({ depends, locals: {}, fetch: registeredFetch, cookies, url: new URL('http://x/admin') } as never)
	expect((elsewhere as { subscribeCommandId?: string }).subscribeCommandId).toBeUndefined()
	// no session at all, home page: not minted
	const guest = await load({ depends, locals: {}, fetch, cookies: { get: () => undefined, getAll: () => [] }, url: new URL('http://x/') } as never)
	expect((guest as { subscribeCommandId?: string }).subscribeCommandId).toBeUndefined()
})

test('healthz is a trivial liveness answer that never touches core', async () => {
	const { GET } = await import('./healthz/+server.ts')
	const res = GET({} as never) as Response
	expect(res.status).toBe(200)
	expect(await res.text()).toBe('ok')
})

test('guest posting off: visitors and guests must log in to post, registered accounts need not', async () => {
	const run = (me: { isAnonymous: boolean } | null) =>
		load({
			depends,
			locals: {},
			fetch: async (input: unknown) =>
				new Response(JSON.stringify(String(input).includes('/instance/config') ? { mailEnabled: true, guestPosting: false, registrationOpen: false } : { user: { id: 'u1', handle: 'a' }, ...me })),
			cookies: { get: () => undefined, getAll: () => (me ? [{ name: 'rsc.session_token', value: 's1' }] : []) },
			url: new URL('http://x/')
		} as never)
	expect(await run(null)).toMatchObject({ mustLogInToPost: true, registrationOpen: false })
	expect(await run({ isAnonymous: true })).toMatchObject({ mustLogInToPost: true })
	expect(await run({ isAnonymous: false })).toMatchObject({ mustLogInToPost: false })
})

test("the site's own name, description and image are passed on", async () => {
	const site = { name: 'River', description: 'Feeds, slowly.', imageUrl: 'https://img.test/a.png' }
	const fetch = async () => new Response(JSON.stringify({ mailEnabled: true, site }))
	expect(await load({ depends, locals: {}, fetch, cookies: { get: () => undefined, getAll: () => [] }, url: new URL('http://x/') } as never)).toMatchObject({ site })
})

test('the menu can be asked for again on its own', async () => {
	await load({ depends, locals: {}, fetch: vi.fn(async () => configResponse(true)), cookies: { get: () => undefined, getAll: () => [] }, url: new URL('http://x/') } as never)
	expect(depends).toHaveBeenCalledWith('app:me')
})

test('the other accounts are asked for only when the browser holds more than one, without their addresses', async () => {
	const accounts = [{ id: 'u1', email: 'a@x', handle: 'a', displayName: 'A', avatar: null, active: true }, { id: 'u2', email: 'b@x', handle: 'b', displayName: 'B', avatar: null, active: false }]
	const fetch = vi.fn(async (u: unknown) => (String(u).includes('/instance/config') ? configResponse(true) : String(u).endsWith('/me/accounts') ? Response.json({ accounts }) : Response.json({ user: { id: 'u1', handle: 'a' }, isAnonymous: false })))
	const at = async (names: string[]) => (await load({ depends, locals: {}, fetch, cookies: { get: () => undefined, getAll: () => names.map((name) => ({ name, value: 's' })) }, url: new URL('http://x/') } as never)) as { accounts?: unknown[] }
	expect((await at(['rsc.session_token', 'rsc.session_token_multi-1'])).accounts).toBeUndefined()
	expect((await at(['rsc.session_token', 'rsc.session_token_multi-1', 'rsc.session_token_multi-2'])).accounts).toEqual([{ id: 'u2', handle: 'b', displayName: 'B', avatar: null }])
})

test('the connections of this browser: asked for only with the unlock cookie, and a session, on every page', async () => {
	const here = (mastodon: object | null, bluesky: object | null) => ({ available: true, open: [], networks: [{ network: 'mastodon', here: mastodon, elsewhere: null }, { network: 'bluesky', here: bluesky, elsewhere: null }] })
	const at = async (path: string, o: { names?: string[]; me?: object; networks?: () => Response } = {}) => {
		const fetch = vi.fn(async (u: unknown, _init?: RequestInit) => {
			if (String(u).includes('/instance/config')) return configResponse(true)
			if (String(u).endsWith('/me/networks')) return o.networks?.() ?? Response.json(here({ address: 'ann@garden.example', ticked: true }, { address: 'ann.example', ticked: false }))
			return Response.json({ user: { id: 'u1', handle: 'a' }, isAnonymous: false, ...o.me })
		})
		const names = o.names ?? ['rsc.session_token', 'rsc.unlock']
		const cookies = { get: () => undefined, getAll: () => names.map((name) => ({ name, value: 'k'.repeat(43) })), set: vi.fn() }
		const out = (await load({ depends, locals: {}, fetch, cookies, url: new URL(`http://x${path}`) } as never)) as { copies?: { form: string; member: string; networks: unknown[] } }
		return { copies: out.copies, asked: fetch.mock.calls.find(([u]) => String(u).endsWith('/me/networks')), me: (out as { me?: unknown }).me }
	}
	for (const path of ['/', '/?tab=local', '/reply?to=x', '/post/p1', '/settings', '/u/ann']) {
		const { copies, asked } = await at(path)
		expect(copies, path).toEqual({ form: expect.stringMatching(/^[0-9a-f-]{36}$/), member: 'u1', acts: null, networks: [{ network: 'mastodon', ticked: true, address: 'ann@garden.example' }, { network: 'bluesky', ticked: false, address: 'ann.example' }] })
		expect(new Headers(asked![1]!.headers).get('x-rsc-unlock')).toBe('k'.repeat(43))
	}
	// a new id each time: the page asks again after a form went out
	expect((await at('/')).copies!.form).not.toBe((await at('/')).copies!.form)
	expect((await at('/', { names: ['rsc.session_token'] })).asked).toBeUndefined()
	expect((await at('/', { names: ['rsc.unlock'] })).asked).toBeUndefined()
	expect((await at('/', { networks: () => Response.json(here(null, null)) })).copies).toBeUndefined()
	expect((await at('/', { me: { isWaiting: true } })).copies).toBeUndefined()
	const down = await at('/', { networks: () => new Response('no', { status: 500 }) })
	expect([down.copies, down.me]).toEqual([undefined, expect.objectContaining({ isAnonymous: false })])
})

test('whose page it is: a member by id, everybody else "-", and down where core did not answer', async () => {
	const at = async (o: { session?: boolean; me?: () => Response; config?: () => Response } = {}) => {
		const locals: App.Locals = {}
		const fetch = async (u: unknown) => (String(u).includes('/instance/config') ? (o.config?.() ?? configResponse(true)) : (o.me?.() ?? Response.json({ user: { id: 'u1', handle: 'a' }, isAnonymous: false })))
		const cookies = { get: () => undefined, getAll: () => (o.session === false ? [] : [{ name: 'rsc.session_token', value: 's1' }]) }
		const data = await load({ depends, locals, fetch, cookies, url: new URL('http://x/') } as never)
		expect((data as { meUnknown?: true }).meUnknown).toBe(o.me?.().status === 500 || undefined) // not for a visitor, nor after 401
		return [locals.viewer, locals.down]
	}
	expect(await at()).toEqual(['u1', undefined])
	expect(await at({ session: false })).toEqual(['-', undefined])
	expect(await at({ me: () => Response.json({ user: { id: 'g1', handle: 'g' }, isAnonymous: true }) })).toEqual(['-', undefined])
	expect(await at({ me: () => new Response('no', { status: 401 }) })).toEqual(['-', undefined])
	expect(await at({ me: () => new Response('no', { status: 500 }) })).toEqual(['-', true])
	expect(await at({ config: () => new Response('no', { status: 500 }) })).toEqual(['u1', true])
	expect(await at({ session: false, config: () => new Response('no', { status: 500 }) })).toEqual(['-', true])
})
