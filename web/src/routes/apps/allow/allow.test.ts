import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { load, actions } from './+page.server.ts'
import { mayDo } from '#lib/apps.ts'
import { keepAfter, takeAfter } from '#lib/server/after.ts'
const { default: Page } = await import('./+page.svelte')

const ME = { user: { id: 'u1', handle: 'ann', displayName: 'Ann Lind' }, isAnonymous: false }
const Q = '?response_type=code&client_id=https%3A%2F%2Fplume.example%2F&redirect_uri=https%3A%2F%2Fback.example%2F&state=a%3Bb&scope=create+update+delete+media&code_challenge=c&code_challenge_method=S256&junk=1'
const ASKS = { name: 'Plume <b>', place: 'plume.example', rights: ['create', 'update', 'delete', 'media'], other: [], no: 'https://back.example/?error=access_denied' }
function jar(first: Record<string, string> = {}) {
	const all = new Map(Object.entries(first))
	return { all, get: (n: string) => all.get(n), getAll: () => [...all].map(([name, value]) => ({ name, value })), set: (n: string, v: string) => void all.set(n, v), delete: (n: string) => void all.delete(n) }
}
function event(o: { me?: object | null; q?: string; answer?: object; form?: Record<string, string>; now?: object } = {}) {
	const cookies = jar({ 'rsc.session_token': 's', 'rsc.unlock': 'k'.repeat(43) }), headers: Record<string, string> = {}
	const sent: { url: string; body: any; headers: Headers }[] = []
	const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
		if (url.endsWith('/me')) return Response.json(o.now ?? ME)
		sent.push({ url, body: JSON.parse(String(init.body)), headers: new Headers(init.headers) })
		return Response.json(o.answer ?? ASKS)
	})
	return {
		sent, headers, cookies, fetch, url: new URL(`http://x/apps/allow${o.q ?? Q}`), parent: async () => ({ me: o.me === undefined ? ME : o.me }), setHeaders: (h: object) => void Object.assign(headers, h),
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(o.form ?? {}) })
	}
}
const go = (e: ReturnType<typeof event>) => load(e as never) as Promise<any>
const allow = (form: Record<string, string>, o: object = {}) => { const e = event({ form, ...o }); return { e, done: actions.default(e as never) as Promise<any> } }

test('the page says who asks, for which account, and what for; another site cannot frame it', async () => {
	const e = event(), data = await go(e)
	expect(e.sent[0]).toMatchObject({ url: expect.stringContaining('/me/apps/ask'), body: { client_id: 'https://plume.example/', state: 'a;b' } })
	expect(e.sent[0].body).not.toHaveProperty('junk')
	expect(e.headers).toMatchObject({ 'x-frame-options': 'DENY', 'cache-control': 'no-store' })
	const show = (over: object = {}) => render(Page, { props: { data: { ...data, me: ME, ...over }, form: null } } as never).body
	const html = show({ copies: { networks: [{ network: 'site', address: 'ann.example', ticked: false }, { network: 'mastodon', address: 'ann@m', ticked: true }] } })
	expect(html).toContain('Allow Plume &lt;b> to post as @ann?')
	expect(html).toContain('plume.example')
	expect([...html.matchAll(/type="checkbox" name="(\w+)" checked/g)].map((m) => m[1])).toEqual(['post', 'change', 'pictures', 'networks'])
	expect(html).toContain('ann.example and Mastodon, where you tick')
	expect(show()).not.toContain('name="networks"')
	expect(show({ asks: { ...ASKS, rights: ['create'] } })).not.toContain('name="change"')
	expect(html).not.toContain('also asked')
	expect(show({ asks: { ...ASKS, other: ['draft', '<b>'] } })).toContain('It also asked for: draft, &lt;b>. RSC does not give that.')
})

test('logging in or changing the account comes back here, once', async () => {
	for (const [o, to] of [[{ me: null }, '/login'], [{ me: { ...ME, isAnonymous: true } }, '/login'], [{ q: `${Q}&other` }, '/settings/account']] as const) {
		const e = event(o)
		await expect(go(e)).rejects.toMatchObject({ location: to })
		const back = takeAfter(e.cookies as never)
		expect(new URL(back!, 'http://x').searchParams.get('state')).toBe('a;b')
		expect(back).not.toContain(';') // it goes to core inside the cookie header
		expect(takeAfter(e.cookies as never)).toBeNull()
	}
	expect(takeAfter(jar({ 'rsc.after': 'https://evil.example/' }) as never)).toBeNull()
	const long = jar()
	keepAfter(long as never, '/apps/allow?', new URLSearchParams({ state: 'x'.repeat(4000) }))
	expect(long.all.size).toBe(0)
})

test('Allow sends what is ticked, then leads to the app', async () => {
	const { e, done } = allow({ member: 'u1', post: 'on', change: 'on', networks: 'on' }, { answer: { url: 'https://back.example/?code=1' } })
	await expect(done).rejects.toMatchObject({ status: 303, location: 'https://back.example/?code=1' })
	expect(e.sent[0].body).toMatchObject({ rights: ['create', 'update', 'delete'], networks: true, asked: { client_id: 'https://plume.example/' } })
	expect(e.sent[0].headers.get('x-rsc-unlock')).toBe('k'.repeat(43))
})

test('nothing is allowed for another account than the one shown, or without a tick', async () => {
	const other = allow({ member: 'u1', post: 'on' }, { now: { ...ME, user: { ...ME.user, id: 'u2' } } })
	expect(await other.done).toMatchObject({ status: 409 })
	const none = allow({ member: 'u1' })
	expect(await none.done).toMatchObject({ status: 400 })
	expect([...other.e.sent, ...none.e.sent]).toEqual([])
})

test('a wrong question leads nowhere by itself; people who wait are told so', async () => {
	const data = await go(event({ answer: { error: 'request', back: 'https://back.example/?error=invalid_scope' } }))
	const html = render(Page, { props: { data: { ...data, me: ME }, form: null } } as never).body
	expect(html).toContain('That did not work')
	expect(html).toContain('href="https://back.example/?error=invalid_scope"')
	expect(html).not.toContain('<form')
	expect(await go(event({ answer: { error: 'back' } }))).toMatchObject({ asks: null, back: null, why: expect.stringContaining('does not name') })
	const waiting = event({ me: { ...ME, isWaiting: true } })
	expect((await go(waiting)).why).toContain('approved')
	expect(waiting.sent).toEqual([])
})

test('a site that only asks who I am: no ticks, and Log in says yes to that', async () => {
	const e = event({ answer: { ...ASKS, name: 'sso.example', rights: [] } }), data = await go(e)
	const html = render(Page, { props: { data: { ...data, me: ME }, form: null } } as never).body
	expect(html).toContain('Log in to sso.example as @ann?')
	expect(html).not.toContain('type="checkbox"')
	expect(html).toMatch(/<button[^>]*>Log in<\/button>/)
	const { e: sent, done } = allow({ member: 'u1', login: '1' }, { answer: { url: 'https://sso.example/?code=1' } })
	await expect(done).rejects.toMatchObject({ location: 'https://sso.example/?code=1' })
	expect(sent.sent[0].body).toMatchObject({ rights: [], login: true })
})

test('an app that reads: two ticks of their own, and only what is ticked', async () => {
	const data = await go(event({ answer: { ...ASKS, rights: ['create', 'read', 'follow', 'channels'] } }))
	const html = render(Page, { props: { data: { ...data, me: ME }, form: null } } as never).body
	expect(html).toContain('to use RSC as @ann?')
	expect([...html.matchAll(/type="checkbox" name="(\w+)" checked/g)].map((m) => m[1])).toEqual(['read', 'following', 'post'])
	const { e, done } = allow({ member: 'u1', read: 'on' }, { answer: { url: 'https://back.example/?code=1' } })
	await expect(done).rejects.toMatchObject({ status: 303 })
	expect(e.sent[0].body.rights).toEqual(['read'])
	expect(mayDo({ rights: ['create', 'read', 'follow', 'channels'], networks: false })).toBe('Posts, reads your channels, changes what you follow')
})
