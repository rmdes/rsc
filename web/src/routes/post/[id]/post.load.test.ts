import { test, expect, vi } from 'vitest'
import { load, actions } from './+page.server.ts'
import { load as editLoad } from './edit/+page.server.ts'
import { GET as threadJson } from './thread.json/+server.ts'

const event = (fetch: unknown, query = '', locals: App.Locals = {}) => ({ fetch, locals, cookies: { getAll: () => [] }, params: { id: 'p1' }, url: new URL(`http://x/post/p1${query}`), parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } }) }) as never

test('a missing post is a 404, a backend failure is a 503', async () => {
	await expect(load(event(vi.fn(async () => new Response('{}', { status: 404 }))))).rejects.toMatchObject({ status: 404 })
	await expect(load(event(vi.fn(async () => new Response('{}', { status: 500 }))))).rejects.toMatchObject({ status: 503 })
	await expect(load(event(vi.fn(async () => new Response('{"model":"other"}', { status: 200 }))))).rejects.toMatchObject({ status: 503 })
})

const item = (id: string, content: string, parent: string | null) => ({ kind: 'item', item: {
	kind: 'logical_item', id, origin: 'local', parentResolutionState: parent ? 'resolved' : 'none', parentLogicalItemId: parent, threadRootId: parent,
	selectedAuthor: { kind: 'local', id: 'u1', handle: 'ann', displayName: 'Ann' }, title: null, content, contentMarkdown: null, permalink: `/post/${id}`,
	sourceLink: null, replyContext: null, enclosures: [], publishedAt: '2026-12-29T00:00:00.000Z', updatedAt: null, updatedAtProvenance: null,
	directReplyCount: 0, conversationReplyCount: 0, classification: { personal: false, federated: false } } })
const thread = (nodes: unknown[], over: Record<string, unknown> = {}) => ({ model: 'logical-v2', requestedLogicalItemId: 'p1', rootId: 'root', nodes, truncated: { depth: false, nodes: false, cycle: false }, ...over })
const answers = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }))

test("a reply's page describes the reply, not the post that started the thread", async () => {
	const out = (await load(event(answers(thread([item('root', 'The question', null), item('p1', 'The answer', 'root')]))))) as { meta: { title: string } }
	expect(out.meta.title).toBe('The answer — RSC')
})

type Loaded = Exclude<Awaited<ReturnType<typeof load>>, void>
const jane = { id: 'w1', postId: 'p1', page: 'https://jane.example/1', site: 'jane.example', authorName: 'Jane', authorUrl: null, content: '<p onclick="x()">Hi<script>x()</script></p>', publishedAt: '2026-12-29T00:00:00.000Z', answers: ['a1'] }

test('responses come sanitized, with their answers under them', async () => {
	const body = thread([item('p1', 'Q', null), item('a1', 'To Jane', 'p1'), item('a2', 'To the post', 'p1')], { rootId: 'p1', responses: { replies: [jane], lines: [] }, webmentionEndpoint: 'https://rsc.test/webmention' })
	const out = (await load(event(answers(body)))) as Loaded
	expect(out.responses.replies[0].contentHtml).toBe('<p>Hi</p>')
	expect(JSON.stringify(out)).not.toContain('onclick')
	expect(out.thread.map((e: { id: string; inReplyToPostId: string | null }) => [e.id, e.inReplyToPostId])).toEqual([['p1', null], ['a1', 'w1'], ['a2', 'p1']])
	expect(out).toMatchObject({ webmentionEndpoint: 'https://rsc.test/webmention', answerTo: null })
})

test('?to= names a response to this very post, or nothing', async () => {
	const body = thread([item('p1', 'Q', null), item('b', 'B', 'p1')], { rootId: 'p1', responses: { replies: [jane, { ...jane, id: 'w2', postId: 'b' }], lines: [] } })
	const to = async (query: string) => ((await load(event(answers(body), query))) as Loaded).answerTo
	expect(await to('?to=w1')).toMatchObject({ id: 'w1', authorName: 'Jane' })
	for (const other of ['', '?to=', '?to=w2', '?to=nobody']) expect(await to(other)).toBeNull()
})

const gap = { kind: 'placeholder', logicalItemId: 'p1', parentLogicalItemId: null, timelineSortAt: '2026-12-29T00:00:00.000Z', placeholderKind: 'unavailable' }

test('a deleted post: its conversation marked as gone, or 410 without one', async () => {
	const locals: App.Locals = {}
	const out = (await load(event(answers(thread([gap, item('r', 'R', 'p1')], { rootId: 'p1' }), 410), '', locals))) as Loaded
	expect([locals.gone, out.thread.length]).toEqual([true, 2])
	await expect(load(event(answers(thread([], { rootId: null }), 410)))).rejects.toMatchObject({ status: 410, body: { message: 'This post was deleted.' } })
	const alive: App.Locals = {}
	await load(event(answers(thread([item('p1', 'Q', null)])), '', alive))
	expect(alive.gone).toBeUndefined()
})

test('a deleted post is 410 as thread.json and unknown to the edit page', async () => {
	const held = thread([gap, item('r', 'R', 'p1')], { rootId: 'p1' })
	const res = await threadJson(event(answers(held, 410)))
	expect([res.status, ((await res.json()) as { thread: unknown[] }).thread.length]).toEqual([410, 2])
	expect((await threadJson(event(answers(thread([]), 410)))).status).toBe(410)
	expect((await threadJson(event(answers(held)))).status).toBe(200)
	for (const nodes of [held.nodes, []]) await expect(editLoad(event(answers(thread(nodes), 410)))).rejects.toMatchObject({ status: 404 })
})

test('removing the post you are viewing goes home; removing another one stays', async () => {
	const run = (id: string) => actions.deletePost({
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams({ id }) }),
		fetch: vi.fn(async () => new Response('{}', { status: 200 })), params: { id: 'p1' }, url: new URL('http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
	} as never)
	await expect(run('p1')).rejects.toMatchObject({ status: 303, location: '/' })
	expect(await run('p2')).toEqual({ removed: true, left: [] })
})
