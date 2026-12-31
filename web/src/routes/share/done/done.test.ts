import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => () => {} }))
vi.mock('$app/navigation', () => ({ goto: () => {}, invalidateAll: async () => {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))
const { default: Page } = await import('./+page.svelte')

const ME = { user: { id: 'u1', handle: 'ann' }, isAnonymous: false }
const NOW = Date.parse('2026-12-31T12:00:00.000Z')
vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
const post = (o: object = {}) => ({ id: 'p1', title: null, content: '', url: null, source: 'local', publishedAt: new Date(NOW - 5000).toISOString(), author: { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' }, postKind: 'bookmark', act: { does: 'bookmark', url: 'https://news.example/ice', words: false }, ...o })
const show = (data: object) => render(Page, { props: { data: { me: ME, site: { name: 'RSC' }, post: null, held: false, undone: false, left: [], copies: [], fresh: false, missedCopies: [], ...data }, form: null } } as never).body.replace(/<!--.*?-->/g, '')

test('a fresh bookmark: what was done, the page, Look at it, Undo without a question', () => {
	const html = show({ post: post(), fresh: true, copies: [{ network: 'site', state: 'waiting', why: null, url: null, here: true, edit: 'no' }] })
	expect(html).toMatch(/<h1>Bookmarked<\/h1>/)
	for (const part of ['https://news.example/ice', 'href="/post/p1"', 'Undo', 'On its way to your website']) expect(html).toContain(part)
	expect(show({ post: post({ postKind: 'rsvp', act: { does: 'rsvp', answer: 'yes', url: 'https://e.example/', words: false } }), fresh: true })).toMatch(/<h1>You said: Going<\/h1>/)
	expect(show({ post: post({ postKind: 'note', act: null, content: 'hi' }), fresh: true })).toMatch(/<h1>Posted<\/h1>/)
})

test('an old one has no Undo: core gives back what was there', () => {
	const html = show({ post: post({ publishedAt: '2026-01-01T00:00:00.000Z' }) })
	expect(html).toMatch(/<h1>You had bookmarked this already<\/h1>/)
	expect(html).not.toContain('Undo')
	expect(show({ post: post({ postKind: 'reply', act: null, replyAddress: 'https://news.example/ice', publishedAt: '2026-01-01T00:00:00.000Z' }) })).toMatch(/<h1>Replied<\/h1>/)
})

test('one that waits, and one taken back', () => {
	expect(show({ held: true })).toContain('approve')
	const html = show({ undone: true, left: [{ network: 'mastodon', url: 'https://garden.example/1', state: 'sent' }] })
	expect(html).toMatch(/<h1>Taken back<\/h1>/)
	expect(html).toContain('garden.example/1')
})

test('only for its author; Undo removes it and says so', async () => {
	const entry = post()
	vi.resetModules()
	vi.doMock('#lib/logical-api.ts', () => ({ getLogicalThread: async (_f: unknown, id: string) => (id === 'p1' ? { entries: [entry] } : null) }))
	vi.doMock('#lib/server/networks.ts', async (orig) => ({ ...(await orig<object>()), ownCopies: async () => [], leftOf: async () => [] }))
	const { load, actions } = await import('./+page.server.ts')
	const open = (q: string, me: object | null = ME) => (load as unknown as (e: object) => Promise<any>)({ url: new URL(`http://x/share/done${q}`), parent: async () => ({ me }), fetch: async () => Response.json({}), cookies: { getAll: () => [] } })
	expect(await open('?id=p1')).toMatchObject({ post: { id: 'p1' }, fresh: true })
	expect(await open('?id=p1', { ...ME, isAnonymous: true })).toMatchObject({ post: { id: 'p1' } }) // a guest's note
	for (const [q, me] of [['?id=p1', null], ['?id=p1', { ...ME, user: { id: 'u2' } }], ['?id=p2', ME], ['', ME]] as const) await expect(open(q, me), q).rejects.toMatchObject({ status: 404 })
	expect(await open('?held=1')).toMatchObject({ held: true })
	expect(await open('?undone=p1')).toMatchObject({ undone: true, left: [] })
	const sent: string[] = []
	const undo = (status = 200) => (actions.undo as unknown as (e: object) => Promise<unknown>)({
		url: new URL('http://x/share/done?id=p1'), params: {}, cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] },
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams({ id: 'p1' }) }),
		fetch: async (u: string, i: RequestInit) => { sent.push(`${i.method} ${new URL(u).pathname}`); return Response.json(status === 200 ? { left: [] } : { error: 'no' }, { status }) }
	})
	await expect(undo()).rejects.toMatchObject({ status: 303, location: '/share/done?undone=p1' })
	expect(sent).toEqual(['DELETE /posts/p1'])
	expect(await undo(500)).toMatchObject({ status: 400 })
})
