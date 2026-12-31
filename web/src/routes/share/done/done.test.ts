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
const show = (data: object, form: object | null = null) => render(Page, { props: { data: { me: ME, site: { name: 'RSC' }, post: null, held: false, undone: false, left: [], sent: [], fresh: false, asks: false, missedCopies: [], ...data }, form } } as never).body.replace(/<!--.*?-->/g, '')

test('a fresh bookmark: what was done, the page, Look at it, Undo without a question', () => {
	const html = show({ post: post(), fresh: true, sent: [{ network: 'site', state: 'waiting', why: null, url: null, here: true, edit: 'no' }] })
	expect(html).toMatch(/<h1>Bookmarked<\/h1>/)
	for (const part of ['https://news.example/ice', 'href="/post/p1"', 'Undo', 'On its way to your website']) expect(html).toContain(part)
	expect(show({ post: post({ postKind: 'rsvp', act: { does: 'rsvp', answer: 'yes', url: 'https://e.example/', words: false } }), fresh: true })).toMatch(/<h1>You said: Going<\/h1>/)
	expect(show({ post: post({ postKind: 'note', act: null, content: 'hi' }), fresh: true })).toMatch(/<h1>Posted<\/h1>/)
})

test('an old one has no Undo: core gives back what was there', () => {
	const html = show({ post: post({ publishedAt: '2026-01-01T00:00:00.000Z' }) })
	expect(html).toMatch(/<h1>You had bookmarked this already<\/h1>/)
	expect(html).not.toContain('Undo')
	// These are new each time, so there was none before.
	expect(show({ post: post({ postKind: 'reply', act: null, replyAddress: 'https://news.example/ice' }) })).toMatch(/<h1>Replied<\/h1>/)
	expect(show({ post: post({ postKind: 'quote', act: { does: 'quote', url: 'https://news.example/ice', words: true } }) })).toMatch(/<h1>Quoted<\/h1>/)
})

test('after a refused Undo the page says why', () => {
	expect(show({ post: post(), fresh: true }, { error: 'Too many at once.' })).toMatch(/role="alert">Too many at once\.</)
})

test('one that waits, and one taken back', () => {
	expect(show({ held: true })).toContain('approve')
	const html = show({ undone: true, left: [{ network: 'mastodon', url: 'https://garden.example/1', state: 'sent' }] })
	expect(html).toMatch(/<h1>Taken back<\/h1>/)
	expect(html).toContain('garden.example/1')
})

// What core knows: the thread of a post that is there, of a deleted one, none for an unknown or hidden one, or no answer.
type Found = object | 'deleted' | 'down' | null
async function server(...found: Found[]) {
	const next = () => (found.length > 1 ? found.shift()! : found[0])
	vi.resetModules()
	vi.doMock('#lib/logical-api.ts', () => ({ getLogicalThread: async (_f: unknown, id: string) => {
		const now = next()
		if (now === 'down') throw new Error('thread 502')
		// With an answer below it, a deleted post is still in its thread, as a marker.
		if (now === 'deleted') return { deleted: true, entries: [{ ...post(), id, author: { id: '' }, placeholder: true }] }
		return now && id === 'p1' ? { deleted: false, entries: [now] } : null
	} }))
	vi.doMock('#lib/server/networks.ts', async (orig) => ({ ...(await orig<object>()), ownCopies: async () => [], leftOf: async () => [] }))
	const { load, actions } = await import('./+page.server.ts')
	const asked: string[] = []
	return {
		asked,
		open: (q: string, me: object | null = ME, held: object[] = []) => (load as unknown as (e: object) => Promise<any>)({ url: new URL(`http://x/share/done${q}`), parent: async () => ({ me }), fetch: async () => Response.json({}), cookies: { getAll: () => held } }),
		undo: (status = 200, form: Record<string, string> = {}) => (actions.undo as unknown as (e: object) => Promise<any>)({
			url: new URL('http://x/share/done?id=p1'), params: {}, cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] },
			request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(form) }),
			fetch: async (u: string, i: RequestInit) => { asked.push(`${i.method} ${new URL(u).pathname}`); return Response.json(status === 200 ? { left: [] } : { error: 'no' }, { status }) }
		})
	}
}
const minutesOld = (n: number) => post({ publishedAt: new Date(NOW - n * 60_000).toISOString() })
const DONE = { status: 303, location: '/share/done?undone=p1' }

test('only for its author, and new for ten minutes', async () => {
	const { open } = await server(post())
	expect(await open('?id=p1')).toMatchObject({ post: { id: 'p1' }, fresh: true })
	expect(await open('?id=p1', { ...ME, isAnonymous: true })).toMatchObject({ post: { id: 'p1' } }) // a guest's note
	for (const [q, me] of [['?id=p1', null], ['?id=p1', { ...ME, user: { id: 'u2' } }], ['?id=p2', ME], ['', ME]] as const) await expect(open(q, me), q).rejects.toMatchObject({ status: 404 })
	expect((await (await server(minutesOld(6))).open('?id=p1')).fresh).toBe(true)
	expect((await (await server(minutesOld(11))).open('?id=p1')).fresh).toBe(false)
	await expect((await server('down')).open('?id=p1')).rejects.toMatchObject({ status: 503 })
	// Core did not say who it is: the post may well be there.
	await expect(open('?id=p1', null, [{ name: 'rsc.session_token', value: 's' }])).rejects.toMatchObject({ status: 503 })
})

test('"waits" only for somebody who waits; else the front page shows what became of it', async () => {
	const { open } = await server(null)
	expect(await open('?held=1', { ...ME, isWaiting: true })).toMatchObject({ held: true })
	expect(await open('?held=1', { ...ME, isAnonymous: true, isWaiting: true })).toMatchObject({ held: true })
	await expect(open('?held=1', { ...ME, isWaiting: false })).rejects.toMatchObject({ status: 303, location: '/' })
})

test('"deleted" only of a post that is', async () => {
	expect(await (await server('deleted')).open('?undone=p1')).toMatchObject({ undone: true, left: [] })
	const there = await server(post())
	await expect(there.open('?undone=p1')).rejects.toMatchObject({ status: 303, location: '/share/done?id=p1' })
	await expect(there.open('?undone=p1', { ...ME, user: { id: 'u2' } })).rejects.toMatchObject({ status: 404 })
	await expect((await server(null)).open('?undone=p1')).rejects.toMatchObject({ status: 404 })
	await expect((await server('down')).open('?undone=p1')).rejects.toMatchObject({ status: 503 })
})

test('Undo asks first where something of one\'s own would be lost', async () => {
	const asks = async (o: object) => (await (await server(post(o))).open('?id=p1')).asks
	const note = { postKind: 'note', act: null }, picture = { enclosures: [{ url: '/pictures/a.jpg', mimeType: 'image/jpeg' }] }
	expect(await asks({})).toBe(false)
	expect(await asks({ act: { does: 'bookmark', url: 'https://news.example/ice', words: true } })).toBe(true)
	expect(await asks({ ...note, content: 'hi' })).toBe(true)
	expect(await asks({ ...note, title: 'Ice' })).toBe(true)
	expect(await asks({ ...note, ...picture })).toBe(true)
	expect(await asks(picture)).toBe(true)
})

test('Undo removes it and says so, also when a second tap finds it gone', async () => {
	const once = await server(post())
	await expect(once.undo()).rejects.toMatchObject(DONE)
	expect(once.asked).toEqual(['DELETE /posts/p1'])
	await expect((await server(post(), 'deleted')).undo(404)).rejects.toMatchObject(DONE)
	await expect((await server('deleted')).undo(404)).rejects.toMatchObject(DONE)
	// Still there, not to be seen, or not known: what core said.
	for (const now of [post(), null, 'down'] as const) expect(await (await server(post(), now)).undo(500)).toMatchObject({ status: 400, data: { error: 'no' } })
})

test('Undo deletes the post of the address, as its author, whatever the form says', async () => {
	const one = await server(post())
	await expect(one.undo(200, { id: 'p2', asAdmin: '1', category: 'spam' })).rejects.toMatchObject(DONE)
	expect(one.asked).toEqual(['DELETE /posts/p1'])
	expect(show({ post: post(), fresh: true })).not.toContain('name="id"')
	const unseen = await server(null) // so nobody knows how old it is
	expect(await unseen.undo()).toMatchObject({ status: 404 })
	expect(unseen.asked).toEqual([])
})

test('without script the page itself asks, where one\'s own words would go', () => {
	const gate = /<details class="confirm-gate">\s*<summary[^>]*>Undo<\/summary>[\s\S]*can't be undone[\s\S]*<button[^>]*>Delete my post<\/button>\s*<\/details>/
	expect(show({ post: post(), fresh: true, asks: true })).toMatch(gate)
	expect(show({ post: post(), fresh: true })).not.toContain('<details class="confirm-gate"')
})

test('Undo leaves an old post, and one it could not look at', async () => {
	const old = await server(minutesOld(11))
	expect(await old.undo()).toMatchObject({ status: 409, data: { error: expect.stringContaining('Look at it') } })
	const down = await server('down')
	expect(await down.undo()).toMatchObject({ status: 503 })
	expect([...old.asked, ...down.asked]).toEqual([])
})
