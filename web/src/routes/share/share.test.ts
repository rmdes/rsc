import { expect, test } from 'vitest'
import { isRedirect } from '@sveltejs/kit'
import { render } from 'svelte/server'
import { addressIn } from '#lib/address.ts'
import { takeAfter, waitsFor } from '#lib/server/after.ts'
import { load } from '../login/+page.server.ts'
import { GET } from './+server.ts'
const { default: Login } = await import('../login/+page.svelte')

function jar(first: Record<string, string>) {
	const all = new Map(Object.entries(first))
	return { all, get: (n: string) => all.get(n), getAll: () => [...all].map(([name, value]) => ({ name, value })), set: (n: string, v: string) => void all.set(n, v), delete: (n: string) => void all.delete(n) }
}
const IN = { 'rsc.session_token': 's' }
async function share(q: Record<string, string>, { cookies = jar(IN), dest = 'document' as string | null } = {}) {
	const url = new URL(`https://rsc.test/share?${new URLSearchParams(q)}`)
	const at = await Promise.resolve().then(() => GET({ url, cookies, request: new Request(url, { headers: dest ? { 'sec-fetch-dest': dest } : {} }) } as never)).then(() => null, (e) => (isRedirect(e) ? e.location : Promise.reject(e)))
	return { at, to: new URL(at!, url).searchParams, cookies }
}
const ICE = 'https://news.example/ice?a=1&b=2'

test('the address, wherever an app puts it; other words are dropped', async () => {
	for (const q of [{ url: ICE }, { text: ICE }, { text: `Look at this! ${ICE}`, title: 'Ice' }, { title: `Ice ${ICE}` }, { url: '', text: `(${ICE}).` }] as Record<string, string>[]) {
		const { at, to } = await share(q)
		expect(at, JSON.stringify(q)).toMatch(/^\/new\?/)
		expect(Object.fromEntries(to)).toEqual({ type: 'bookmark', to: ICE, shared: '1' })
	}
})

test('what is no web address is never one', () => {
	for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', 'ftp://a.example', 'https://', 'news.example/ice', '', null, undefined]) expect(addressIn(bad), String(bad)).toBeNull()
	expect(addressIn('see https://en.wikipedia.org/wiki/Ice_(film), please')).toBe('https://en.wikipedia.org/wiki/Ice_(film)')
	expect(addressIn('x', null, `"${ICE}"`)).toBe(ICE)
	expect(addressIn(' https://en.wikipedia.org/wiki/Washington,_D.C. ')).toBe('https://en.wikipedia.org/wiki/Washington,_D.C.') // alone, its last letter is its own
})

test('what stands around an address in a text is not part of it', () => {
	const FILM = 'https://e.example/Ice_(film)'
	for (const text of [`(see ${FILM})`, `see ${FILM}`, FILM, `((${FILM})).`]) expect(addressIn(text), text).toBe(FILM)
	for (const end of [']', '}', '*', '**', '»', '›', '…', '。', '、', '、見て', '，見て', '」と', '「']) expect(addressIn(`see https://a.example/${end}`), end).toBe('https://a.example/')
})

test('only the beginning of a long text is read, and an address is never cut in two', () => {
	expect(addressIn(`${'word '.repeat(900)}${ICE} ${'word '.repeat(900)}`)).toBe(ICE)
	expect(addressIn(`${'word '.repeat(1001)}${ICE}`)).toBeNull()
	expect(addressIn(`${'word '.repeat(998)}${ICE}`)).toBeNull()
	const long = `https://a.example/${'x'.repeat(6000)}`
	expect(addressIn(long)).toBe(long)
})

test('an address that servers would refuse is no page', async () => {
	const long = `https://a.example/${'x'.repeat(3000)}`
	expect((await share({ url: long })).at).toBe('/new')
	const { at, to } = await share({ text: long })
	expect(at!.length).toBeLessThan(3200)
	expect([to.get('type'), to.get('cut'), to.has('to')]).toEqual(['note', '1', false])
})

test('a page too long to wait takes the older one away', async () => {
	const { at, cookies } = await share({ url: `https://a.example/?${'a=1&'.repeat(350)}` }, { cookies: jar({ 'rsc.after': '/apps/allow?state=x' }) })
	expect(at).toBe('/login')
	expect(waitsFor(cookies as never)).toBeNull()
})

test('the type: as asked, else the last one, else bookmark; for a page only what is about a page', async () => {
	const type = async (q: Record<string, string>, last?: string) => (await share(q, { cookies: jar(last ? { ...IN, 'rsc.shared': last } : IN) })).to.get('type')
	expect(await type({ url: ICE, type: 'like' }, 'quote')).toBe('like')
	expect(await type({ url: ICE }, 'quote')).toBe('quote')
	expect(await type({ url: ICE, type: 'rsvp' })).toBe('rsvp')
	for (const bad of ['note', 'article', 'x', '__proto__']) expect(await type({ url: ICE, type: bad }, bad)).toBe('bookmark')
})

test('text without an address is a note, cut where servers would refuse it', async () => {
	expect(Object.fromEntries((await share({ text: ' One two ' }, { cookies: jar({ ...IN, 'rsc.shared': 'like' }) })).to)).toEqual({ type: 'note', text: 'One two', shared: '1' })
	expect((await share({ title: 'Only a title' })).to.get('text')).toBe('Only a title')
	for (const long of ['word '.repeat(3000), '冰'.repeat(5000), '👩‍🌾'.repeat(2000)]) {
		const { at, to } = await share({ text: long })
		expect(at!.length).toBeLessThan(3200)
		expect(to.get('cut')).toBe('1')
		expect(to.get('text')).not.toContain('\ufffd')
		expect(long.startsWith(to.get('text')!)).toBe(true)
	}
	expect((await share({})).at).toBe('/new')
})

test('logged out: the page waits while one logs in, and only for a real page load', async () => {
	const { at, cookies } = await share({ text: ICE, type: 'like', title: 'x' }, { cookies: jar({}) })
	expect(at).toBe('/login')
	expect(waitsFor(cookies as never)).toBe('share')
	const back = new URL(takeAfter(cookies as never)!, 'https://rsc.test')
	expect([back.pathname, Object.fromEntries(back.searchParams)]).toEqual(['/share', { url: ICE, type: 'like' }])
	expect(takeAfter(cookies as never)).toBeNull()
	expect((await share({ url: ICE }, { cookies: jar({}), dest: null })).cookies.all.size).toBe(1) // old browsers
	for (const dest of ['image', 'empty', 'iframe']) {
		const got = await share({ url: ICE }, { cookies: jar({}), dest })
		expect(got.cookies.all.size, dest).toBe(0)
	}
	// Text needs no account where guests may write: New says who may.
	expect((await share({ text: 'hi' }, { cookies: jar({}) })).at).toMatch(/^\/new\?type=note/)
})

test('the login page says what waits, for an app and for a page', async () => {
	for (const [after, says, not] of [['/share?url=x', 'What you shared', 'An app wants'], ['/apps/allow?state=x', 'An app wants', 'What you shared']]) {
		const data = await load({ url: new URL('https://rsc.test/login'), cookies: jar({ 'rsc.after': after }) } as never)
		const html = render(Login, { props: { data, form: null } } as never).body
		expect(html).toContain(says)
		expect(html).not.toContain(not)
	}
})

test('a draft of photos: New opens it, after logging in if need be', async () => {
	const id = crypto.randomUUID()
	expect((await share({ draft: id, text: ICE })).at).toBe(`/new?type=photo&shared=1&draft=${id}`)
	expect((await share({ draft: 'x/../login' })).at).toBe('/new')
	const { at, cookies } = await share({ draft: id }, { cookies: jar({}) })
	expect([at, takeAfter(cookies as never)]).toEqual(['/login', `/share?draft=${id}`])
	expect((await share({ draft: id }, { cookies: jar({}), dest: 'image' })).cookies.all.size).toBe(0)
})
