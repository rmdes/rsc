import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { actions as home, load as homeLoad } from './+page.server.ts'
import { actions as post, load as postLoad } from './post/[id]/+page.server.ts'
import { actions as edit, load as editLoad } from './post/[id]/edit/+page.server.ts'
import { actions as reply } from './new/+page.server.ts'

vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: { copies: { form: 'f', member: 'u1', networks: [{ network: 'bluesky', ticked: false }] } }, url: new URL('http://x/') } }))
const { default: Home } = await import('./+page.svelte')
const { default: Post } = await import('./post/[id]/+page.svelte')
const { default: Edit } = await import('./post/[id]/edit/+page.svelte')
const { default: Reply } = await import('./new/+page.svelte')

const KEY = 'k'.repeat(43)
const me = { user: { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' }, isAnonymous: false }
function event(fields: [string, string][], core: (path: string, init?: RequestInit) => Response | void = () => {}, o: { url?: string; me?: object | null } = {}) {
	const fetch = vi.fn(async (u: unknown, init?: RequestInit) => core(new URL(String(u)).pathname, init) ?? Response.json({ post: { id: 'new' } }, { status: 201 }))
	return {
		fetch, params: { id: 'p1' }, locals: {}, depends: () => {}, isDataRequest: false,
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }), url: new URL(o.url ?? 'http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }, { name: 'rsc.unlock', value: KEY }], set: vi.fn(), delete: vi.fn() },
		parent: async () => ({ me: o.me === undefined ? me : o.me, tab: 'local', site: { name: 'RSC', description: '', imageUrl: null } })
	}
}
type E = ReturnType<typeof event>
const call = (e: E, method: string, path: RegExp) => {
	const [, init] = e.fetch.mock.calls.find(([u, i]) => (i?.method ?? 'GET') === method && path.test(new URL(String(u)).pathname))!
	return { unlock: new Headers(init?.headers).get('x-rsc-unlock'), body: init?.body ? JSON.parse(String(init.body)) : undefined }
}
const goes = (p: unknown) => Promise.resolve(p).then((r) => r, (e) => e.location ?? Promise.reject(e))
const TICKED: [string, string][] = [['content', 'hi'], ['copies', 'form-1'], ['copiesFor', 'u1'], ['copy', 'mastodon'], ['copy', 'bluesky']]
const copies = { to: ['mastodon', 'bluesky'], form: 'form-1', member: 'u1' }

test('a new post, a reply and a reply to a page carry the ticks and the key', async () => {
	for (const act of [home.compose, post.reply, (e: never) => reply.publish({ ...(e as object), url: new URL('http://x/new') } as never)]) {
		const e = event(TICKED)
		await goes(act(e as never))
		expect(call(e, 'POST', /^\/posts$/)).toMatchObject({ unlock: KEY, body: { copies } })
		// Only the post itself needs the key.
		for (const [u, i] of e.fetch.mock.calls) if (!String(u).endsWith('/posts')) expect(new Headers(i?.headers).has('x-rsc-unlock')).toBe(false)
	}
})

test('ticks that were shown and left empty are sent, so that the choice is remembered; a form without them sends none', async () => {
	const none = event(TICKED.slice(0, 3))
	await goes(home.compose(none as never))
	expect(call(none, 'POST', /^\/posts$/).body.copies).toEqual({ ...copies, to: [] })
	const guest = event([['content', 'hi']])
	await goes(home.compose(guest as never))
	expect(call(guest, 'POST', /^\/posts$/).body).toEqual({ content: 'hi' })
})

test('editing sends the key', async () => {
	const e = event([['content', 'hi']])
	expect(await goes(edit.edit(e as never))).toBe('/post/p1')
	expect(call(e, 'PATCH', /^\/posts\/p1$/).unlock).toBe(KEY)
})

const LEFT = [{ network: 'mastodon', url: 'https://garden.example/@ann/1', state: 'sent' }]
test('deleting sends the key, and says what is left there on the page it lands on', async () => {
	const answer = (left: unknown[]) => () => Response.json({ ok: true, left })
	const e = event([['id', 'other']], answer(LEFT))
	expect(await home.deletePost(e as never)).toEqual({ removed: true, left: LEFT })
	expect(call(e, 'DELETE', /^\/posts\/other$/).unlock).toBe(KEY)
	expect(await goes(post.deletePost(event([['id', 'p1']], answer(LEFT)) as never))).toBe('/?left=p1')
	expect(await goes(post.deletePost(event([['id', 'p1']], answer([])) as never))).toBe('/')
	const admin = event([['id', 'other'], ['asAdmin', '1'], ['category', 'spam']], () => Response.json({ ok: true }))
	expect(await home.deletePost(admin as never)).toEqual({ removed: true, left: [] })
	expect(call(admin, 'DELETE', /^\/admin\/posts\/other$/).unlock).toBeNull()
})

test('?left= shows only what core says is left of the own post, and costs nothing without it', async () => {
	const core = (path: string) => {
		if (path === '/timeline') return Response.json({ model: 'logical-v2', timeline: [], nextCursor: null, journalCursor: 'c', lens: {} })
		if (path === '/me/networks') return Response.json({ available: true, networks: [], open: [{ postId: 'p1', postGone: true, ...LEFT[0] }, { postId: 'p2', postGone: true, ...LEFT[0], url: 'https://garden.example/2' }] })
		return Response.json({ posts: [], peers: [] })
	}
	const at = async (url: string, who?: null) => {
		const e = event([], core, { url, me: who })
		return { left: ((await homeLoad(e as never)) as { left?: unknown }).left, asked: e.fetch.mock.calls.some(([u]) => String(u).endsWith('/me/networks')) }
	}
	expect(await at('http://x/?left=p1')).toEqual({ left: [expect.objectContaining(LEFT[0])], asked: true })
	expect(await at('http://x/')).toEqual({ left: undefined, asked: false })
	expect(await at('http://x/?left=p1', null)).toEqual({ left: undefined, asked: false })
})

const dto = (id: string, over = {}) => ({
	kind: 'logical_item', id, origin: 'local', parentResolutionState: 'none', parentLogicalItemId: null, threadRootId: null,
	selectedAuthor: { kind: 'local', id: 'u1', handle: 'ann', displayName: 'Ann' }, title: null, content: 'hi', contentMarkdown: null, permalink: `/post/${id}`,
	sourceLink: null, replyContext: null, enclosures: [], publishedAt: '2026-12-29T00:00:00.000Z', updatedAt: null, updatedAtProvenance: null,
	directReplyCount: 0, conversationReplyCount: 0, classification: { personal: false, federated: false }, ...over
})
const SENT = [{ network: 'mastodon', url: 'https://garden.example/@ann/1' }]
const bad = { network: 'bluesky', state: 'refused', why: 'Bluesky could not be reached.', url: null, here: true, edit: 'no', until: null }
const thread = (own: () => Response, root = dto('p1', { copies: SENT })) => (path: string) =>
	path === '/post/p1/thread' ? Response.json({ model: 'logical-v2', requestedLogicalItemId: 'p1', rootId: root.id, nodes: [{ kind: 'item', item: root }, ...(root.id === 'p1' ? [] : [{ kind: 'item', item: dto('p1', { parentResolutionState: 'resolved', parentLogicalItemId: root.id }) }])], truncated: {} })
	: path === '/me/posts/p1/copies' ? own() : Response.json({ content: 'hi' })

test('the author sees below the own post what failed; nobody else is asked for', async () => {
	const own = () => Response.json({ copies: [{ ...bad, network: 'mastodon', state: 'sent', why: null, url: SENT[0].url }, bad] })
	const shown = async (who: object | null, core = thread(own)) => {
		const e = event([], core, { me: who })
		const data = (await postLoad(e as never)) as Record<string, any>
		return { data, e, html: render(Post, { props: { data: { ...data, me: who }, form: null } } as never).body }
	}
	const { data, e, html } = await shown(me)
	expect(data.troubles).toEqual([expect.objectContaining({ network: 'bluesky', postId: 'p1', postGone: false })])
	expect(call(e, 'GET', /copies$/).unlock).toBe(KEY)
	expect(html).toMatch(/Not posted to Bluesky[\s\S]*action="\?\/copy"[\s\S]*value="again"/)
	expect(html).toMatch(/Also on [\s\S]*class="u-syndication[ "]/)
	for (const who of [null, { ...me, user: { ...me.user, id: 'u2' } }, { ...me, isAnonymous: true }]) {
		const other = await shown(who)
		expect(other.data.troubles).toEqual([])
		expect(other.e.fetch.mock.calls.some(([u]) => String(u).includes('/me/'))).toBe(false)
	}
	// Also below a reply in the middle of its thread, and never a reason not to show the page.
	expect((await shown(me, thread(own, dto('root')))).html.match(/Not posted to Bluesky/g)).toHaveLength(1)
	expect((await shown(me, thread(() => new Response('', { status: 500 })))).data.troubles).toEqual([])
})

test('the edit page says for each copy what the change will do', async () => {
	const said = async (...list: object[]) => {
		const e = event([], thread(() => Response.json({ copies: list.map((c) => ({ ...bad, state: 'sent', why: null, ...c })) })))
		const data = (await editLoad(e as never)) as object
		expect(data).not.toHaveProperty('copies') // that is the layout's, for the New window on every page
		expect(call(e, 'GET', /copies$/).unlock).toBe(KEY)
		return render(Edit, { props: { data: { ...data, me }, form: null } } as never).body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
	}
	const out = await said({ network: 'mastodon', edit: 'follows' }, { edit: 'no' })
	expect(out).toContain('The copy on Mastodon changes too.')
	expect(out).toContain('The copy on Bluesky can no longer be changed. It links to this post, where your new text will be.')
	expect(await said({ edit: 'follows', until: '2026-12-30T00:05:00.000Z' })).toMatch(/five minutes/)
	expect(await said({ network: 'mastodon', edit: 'not-connected' })).toMatch(/not connected/)
	expect(await said({ network: 'mastodon', state: 'sending', edit: 'follows' })).toMatch(/on its way/)
	expect(await said({ state: 'refused' })).toMatch(/no copy on Bluesky/)
	expect(await said()).not.toMatch(/Mastodon|Bluesky/)
})

test('the ticks stand in the reply form and at /new', () => {
	const site = { name: 'RSC' }
	const e = { id: 'p1', title: null, content: 'x', url: null, publishedAt: '2026-12-29T00:00:00.000Z', source: 'local', author: me.user }
	expect(render(Post, { props: { data: { postId: 'p1', rootId: 'p1', responses: { replies: [] }, rows: [], thread: [e], me, site }, form: null } } as never).body).toMatch(/name="copy" value="bluesky"/)
	const looked = { kind: 'bare', url: 'https://jane.example/', why: 'x' }
	expect(render(Reply, { props: { data: { type: 'reply', site, origin: 'http://x', who: 'member', to: '', looked, me }, form: null } } as never).body).toMatch(/name="copy" value="bluesky"/)
})

test('the home page shows copies, marked up, and the flash about what is left', () => {
	const p = { id: 'p1', title: null, content: 'x', contentHtml: '<p>x</p>', url: null, publishedAt: '2026-12-29T00:00:00.000Z', source: 'local', author: me.user, copies: SENT }
	const data = { timeline: [p], isFirstPage: true, tab: 'local', tabLabels: { local: 'l' }, tabSubtitles: { local: 's' }, site: { name: 'RSC' }, peers: [], me }
	const html = (over: object, form: object | null = null) => render(Home, { props: { data: { ...data, ...over }, form } } as never).body
	expect(html({})).toMatch(/<a class="u-syndication[^"]*" href="https:\/\/garden\.example\/@ann\/1"/)
	expect(html({})).not.toContain('Other networks')
	for (const out of [html({ left: LEFT }), html({}, { removed: true, left: LEFT })]) expect(out).toContain('garden.example/@ann/1</a>')
})
