import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { isRedirect } from '@sveltejs/kit'
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => () => {}, applyAction: async () => {} }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))
import { takeAfter } from '#lib/server/after.ts'
import { actions, load } from './+page.server.ts'
const { default: Page } = await import('./+page.svelte')

const ICE = 'https://news.example/ice'
const open = (q: string) => (load as unknown as (e: object) => Promise<any>)({
	url: new URL(`http://x/new?${q}`), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }, isDataRequest: false, request: new Request('http://x/'),
	parent: async () => ({ me: { isAnonymous: false } }), fetch: async () => Response.json({ kind: 'bare', url: ICE, why: 'x' })
})
const show = (over: object) => render(Page, { props: { data: { type: 'bookmark', me: { isAnonymous: false }, site: { name: 'RSC' }, origin: 'http://x', who: 'member', to: ICE, looked: { kind: 'bare', url: ICE, why: 'x' }, shared: true, text: '', cut: false, again: false, ...over }, form: null } } as never).body.replace(/<!--.*?-->/g, '')

test('what was shared stands in the page, and stays on every way without script', async () => {
	expect(await open(`type=like&to=${encodeURIComponent(ICE)}&shared=1`)).toMatchObject({ shared: true, text: '', cut: false })
	expect(await open('type=note&text=One%20two&shared=1&cut=1')).toMatchObject({ shared: true, text: 'One two', cut: true })
	expect(await open('type=note&text=One')).toMatchObject({ shared: false, text: '' }) // only a share brings text
	const html = show({})
	expect(html).toMatch(/<form id="new-form"[^>]*action="\?type=bookmark&amp;to=[^"]*&amp;shared=1&amp;\/publish"/)
	expect(html).toMatch(/href="\/new\?type=like&amp;to=[^"]*&amp;shared=1"/)
	expect(html).toMatch(/href="\/new\?type=bookmark&amp;shared=1"[^>]*>Use another address/)
	expect(show({ looked: null, to: '' })).toContain('<input type="hidden" name="shared" value="1"')
	expect(show({ shared: false })).not.toContain('shared')
	const note = show({ type: 'note', to: '', looked: null, text: 'One two', cut: true })
	expect(note).toContain('One two')
	expect(note).toContain('too long')
	expect(note).toMatch(/href="\/new\?type=article&amp;shared=1&amp;text=One%20two"/)
	expect(html).not.toContain('text=')
	expect(html.match(/Use another address/g)).toHaveLength(1)
})

test('a page that had to be read again keeps the words here, also when RSC has it as a post by now', async () => {
	const post = (q: string) => (load as unknown as (e: object) => Promise<any>)({
		url: new URL(`http://x/new?type=reply&to=${encodeURIComponent(ICE)}${q}`), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }, isDataRequest: false, request: new Request('http://x/'),
		parent: async () => ({ me: { isAnonymous: false } }), fetch: async () => Response.json({ kind: 'post', id: 'p1' })
	}).then((r) => r.again, (e) => (isRedirect(e) ? e.location : Promise.reject(e)))
	expect(await post('&shared=1')).toBe('/post/p1#reply')
	expect(await post('&again=1')).toBe('/post/p1#reply') // only after a share
	expect(await post('&shared=1&again=1')).toBe(true)
	expect(show({ again: true })).toContain('That page had to be read again. You can still publish: the address is shown.')
	expect(show({ type: 'reply', again: true, looked: { kind: 'post', id: 'p1' }, text: 'My words' })).toMatch(/<textarea[^>]*readonly[^>]*>My words</)
	expect(show({})).not.toContain('read again')
})

test('a guest, or somebody whose session has ended, logs in and comes back to what was shared', async () => {
	const at = async (q: string, me: object | null, { dest = 'document', data = false, session = true } = {}) => {
		const all = new Map(session ? [['rsc.session_token', 's']] : [])
		const cookies = { getAll: () => [...all].map(([name, value]) => ({ name, value })), set: (n: string, v: string) => void all.set(n, v), delete: (n: string) => void all.delete(n) }
		const got = await (load as unknown as (e: object) => Promise<any>)({
			url: new URL(`http://x/new?type=like&to=${encodeURIComponent(ICE)}${q}`), cookies, isDataRequest: data, request: new Request('http://x/', { headers: dest ? { 'sec-fetch-dest': dest } : {} }),
			parent: async () => ({ me }), fetch: async () => Response.json({ error: 'x' }, { status: 401 })
		})
		return [got.who, got.back, takeAfter(cookies as never)]
	}
	const guest = { isAnonymous: true }, way = `/share?url=${encodeURIComponent(ICE)}&type=like`
	expect(await at('&shared=1', guest)).toEqual(['guest', true, way])
	expect(await at('&shared=1', null)).toEqual(['out', true, way])
	expect(await at('&shared=1', null, { session: false, dest: '' })).toEqual(['out', true, way])
	for (const not of [await at('', guest), await at('&shared=1', guest, { dest: 'image' }), await at('&shared=1', guest, { dest: '', data: true })]) expect(not).toEqual(['guest', false, null])

	const out = show({ who: 'out', looked: null, back: true })
	expect(out).toContain('then opens again')
	expect(out).toMatch(/<a class="btn[^"]*" href="\/login">Log in<\/a>/)
	const asGuest = show({ who: 'guest', me: guest, looked: null, back: true })
	expect(asGuest).toMatch(/href="\/register">Register<\/a>[\s\S]*href="\/login">Log in<\/a>/)
	expect(show({ who: 'out', looked: null })).toContain('target="_blank"')
	expect(show({ who: 'guest', me: guest, looked: null })).not.toContain('/login')
})

test('words that came with the address are said to be shared: anybody can write such a link', () => {
	const note = { type: 'note', to: '', looked: null }
	expect(show({ ...note, text: 'One two' })).toMatch(/This text was shared to RSC\.[\s\S]*One two<\/textarea>/)
	expect(show(note)).not.toContain('was shared to RSC')
	expect(show({})).not.toContain('was shared to RSC')
})

async function publish(q: string, form: Record<string, string>, answer: object = { id: 'p1', post: { id: 'p1' }, missed: [] }, status = 201) {
	const set: [string, string][] = []
	const event = {
		url: new URL(`http://x/new?${q}`), request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(form) }),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }], get: () => undefined, set: (n: string, v: string) => void set.push([n, v]) },
		fetch: async () => Response.json(answer, { status })
	}
	const at = await (actions.publish as unknown as (e: object) => Promise<unknown>)(event).then((r) => r, (e) => (isRedirect(e) ? e.location : Promise.reject(e)))
	return { at, set: set.filter(([n]) => n === 'rsc.shared') }
}

test('after a share the way leads to the confirmation, and the type is remembered', async () => {
	expect(await publish('type=bookmark&shared=1', { type: 'like', url: ICE })).toEqual({ at: '/share/done?id=p1', set: [['rsc.shared', 'like']] })
	expect((await publish('type=rsvp&shared=1', { type: 'rsvp', url: ICE, answer: 'yes' })).set).toEqual([]) // the next page is hardly an event too
	expect(await publish('type=note&shared=1', { type: 'note', content: 'hi' })).toEqual({ at: '/share/done?id=p1', set: [] }) // a text says nothing of pages
	expect((await publish('type=reply&shared=1', { type: 'reply', url: ICE, content: 'hi' }, { held: true }, 202)).at).toBe('/share/done?held=1')
	expect(await publish('type=bookmark', { type: 'like', url: ICE })).toEqual({ at: '/post/p1?replied=1', set: [] })
})
