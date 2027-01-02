import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { actions, load } from './+page.server.ts'

vi.mock('$app/state', () => ({ page: { data: {} } }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ invalidateAll: async () => {} }))
const { default: Page } = await import('./+page.svelte')

const T = '2026-12-29T00:00:00.000Z'
const item = {
	id: 'w1', postId: 'p1', page: 'https://jane.example/answer', site: 'jane.example', kind: 'like', authorName: 'Jane',
	authorUrl: 'https://jane.example/', content: '', publishedAt: T, changedAt: T, state: 'shown', decidedByAdmin: true, postText: '', ownerHandle: 'ann'
}
const settings = { on: true, defaultMode: 'accept', rules: [], audit: [] as object[], failures: [] as object[] }
const cookies = { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const visit = (query = '', o: { items?: object[]; settings?: object; hidden?: object[] } = {}) => {
	const fetch = vi.fn(async (url: string) => json(url.includes('/conversations/') ? { answers: o.hidden ?? [] } : url.includes('/settings') ? { ...settings, ...o.settings } : { items: o.items ?? [item], nextCursor: 'c2' }))
	return { fetch, data: load({ fetch, url: new URL(`http://x/admin/webmentions${query}`), cookies } as never) as Promise<object> }
}
const show = async (query = '', o: Parameters<typeof visit>[1] = {}, form: unknown = null) => render(Page, { props: { data: await visit(query, o).data, form } } as never).body
const post = (fields: Record<string, string>) => {
	const fetch = vi.fn(async (_url: string, _init: RequestInit) => json({ ok: true }))
	const event = { request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }), fetch, url: new URL('http://x/admin/webmentions'), cookies }
	return { event: event as never, sent: () => fetch.mock.calls.map(([url, init]) => [init.method, new URL(url).pathname, init.body ? JSON.parse(String(init.body)) : undefined]) }
}

test('the search goes to core and stays in every link and form', async () => {
	const v = visit('?state=shown&q=a%26b&cursor=c1')
	await v.data
	expect(v.fetch.mock.calls.map(([u]) => u.slice(u.indexOf('/admin/'))).sort()).toEqual(['/admin/conversations/hidden', '/admin/webmentions/settings', '/admin/webmentions?state=shown&q=a%26b&cursor=c1'])
	const html = await show('?state=shown&q=a%26b&cursor=c1')
	expect(html).toContain('name="q" type="search" maxlength="256" value="a&amp;b"')
	expect(html).toContain('<input type="hidden" name="state" value="shown"')
	expect(html).toContain('action="?/act&amp;state=shown&amp;q=a%26b&amp;cursor=c1#said"')
	expect(html).toContain('href="?state=hidden&amp;q=a%26b"')
	expect(html).toContain('href="?state=shown&amp;q=a%26b&amp;cursor=c2"')
	expect(await show('?q=nobody', { items: [] })).toContain('Nothing matches.')
})

test('the member is named, and an earlier decision of an administrator binds no administrator', async () => {
	const html = await show('?state=shown')
	expect(html).toMatch(/href="\/u\/ann"[^>]*>@ann</)
	expect(html).toContain('aria-label="Hide Jane, jane.example"')
	expect(html).not.toContain('Decided by an administrator')
})

test('actions and rules go to the admin’s routes', async () => {
	const act = post({ response: JSON.stringify({ id: 'w1', changedAt: T, name: 'Jane', site: 'jane.example', named: true, reach: 'members' }), verb: 'block-site' })
	await actions.act(act.event)
	expect(act.sent()).toEqual([['POST', '/admin/webmentions/w1', { action: 'block-site', changedAt: T }]])
	const add = post({ site: 'z.example', verb: 'block' })
	await actions.addRule(add.event)
	expect(add.sent()).toEqual([['POST', '/admin/webmentions/rules', { action: 'block', site: 'z.example' }]])
	const remove = post({ id: '3', what: 'x' })
	await actions.removeRule(remove.event)
	expect(remove.sent()).toEqual([['DELETE', '/admin/webmentions/rules/3', undefined]])
})

test('on or off, and the default: an unticked box means off, but only when the form was whole', async () => {
	const off = post({ defaultMode: 'hold' })
	expect(await actions.settings(off.event)).toEqual({ at: 'mode', done: 'Saved.' })
	expect(off.sent()).toEqual([['PUT', '/admin/webmentions/settings', { on: false, defaultMode: 'hold' }]])
	const on = post({ on: 'on', defaultMode: 'accept' })
	await actions.settings(on.event)
	expect(on.sent()).toEqual([['PUT', '/admin/webmentions/settings', { on: true, defaultMode: 'accept' }]])
	const broken = post({})
	expect(await actions.settings(broken.event)).toMatchObject({ status: 400 })
	expect(broken.sent()).toEqual([])
	const html = await show('', { settings: { on: false, defaultMode: 'off' } })
	expect(html).not.toMatch(/name="on"[^>]*checked/)
	expect(html).toMatch(/<option value="off" selected/)
	expect(await show()).toMatch(/name="on"[^>]*checked/)
})

test('decisions and failures are text; empty ones say so', async () => {
	const html = await show('', { settings: {
		audit: [{ actorHandle: 'boss', action: 'block-person', about: 'Interaction from https://x.example/<img src=x>', createdAt: T }, { actorHandle: null, action: 'other', about: 'y', createdAt: T }],
		failures: [{ postId: 'p9', target: 'https://z.example/<img>', error: 'HTTP 400' }]
	} })
	for (const words of ['@boss', 'Blocked a person', 'deleted account', 'https://z.example/&lt;img>', 'HTTP 400', 'href="/post/p9"']) expect(html).toContain(words)
	expect(html).not.toContain('<img')
	expect(html).not.toContain('href="https://z.example')
	const empty = await show()
	expect(empty).toContain('No decisions yet.')
	expect(empty).toContain('No failures.')
})

test('approving and blocking name the other members', async () => {
	const words = 'Approve shows an interaction, and that sender’s interactions to every member who accepts them.'
	const html = await show('?state=waiting', { items: [{ ...item, state: 'waiting' }] })
	expect(html).toContain(words)
	expect(html).toContain('&quot;reach&quot;:&quot;members&quot;')
	expect(html.split('for all members')).toHaveLength(3)
	const off = await show('?state=waiting', { settings: { on: false } })
	expect(off).not.toContain(words)
	expect(off).toContain('While interactions are off for the site, Approve shows only that interaction. The sender is remembered as allowed.')
	expect(html).toContain('what it sends later, for members who accept them.')
	const act = post({ response: JSON.stringify({ id: 'w1', changedAt: T, name: 'Jane', site: 'jane.example', named: true, reach: 'members' }), verb: 'approve' })
	expect(await actions.act(act.event)).toMatchObject({ done: 'Shown. Other interactions from Jane on jane.example appear directly for members who accept them.' })
})

test('what an admin hid of the answers that connected sites tell stands at the end, as text, and can be shown again', async () => {
	expect(await show()).not.toContain('Hidden in conversations')
	const html = await show('', { hidden: [{ name: '<b>Paul</b>', address: 'https://x.example/1', text: '<i>hi</i>', post: 'p9' }] })
	for (const part of ['Hidden in conversations', '&lt;b>Paul', '&lt;i>hi', 'href="/post/p9"', 'action="?/far"', 'value="show"']) expect(html).toContain(part)
	const p = post({ address: 'https://x.example/1', do: 'show' })
	expect(await actions.far(p.event)).toBeUndefined()
	expect(p.sent()).toEqual([['POST', '/admin/conversations/hidden', { address: 'https://x.example/1', hidden: false }]])
	expect(await actions.far(post({ address: 'x' }).event)).toMatchObject({ status: 400 })
})
