import { test, expect, vi } from 'vitest'
import { load, actions } from './+page.server.ts'

const event = (fetch: unknown) => ({ fetch, params: { id: 'p1' }, url: new URL('http://x/post/p1'), parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } }) }) as never

test('a missing post is a 404, a backend failure is a 503', async () => {
	await expect(load(event(vi.fn(async () => new Response('{}', { status: 404 }))))).rejects.toMatchObject({ status: 404 })
	await expect(load(event(vi.fn(async () => new Response('{}', { status: 500 }))))).rejects.toMatchObject({ status: 503 })
	await expect(load(event(vi.fn(async () => new Response('{"model":"other"}', { status: 200 }))))).rejects.toMatchObject({ status: 503 })
})

test("a reply's page describes the reply, not the post that started the thread", async () => {
	const item = (id: string, content: string, parent: string | null) => ({ kind: 'item', item: {
		kind: 'logical_item', id, origin: 'local', parentResolutionState: parent ? 'resolved' : 'none', parentLogicalItemId: parent, threadRootId: parent,
		selectedAuthor: { kind: 'local', id: 'u1', handle: 'ann', displayName: 'Ann' }, title: null, content, contentMarkdown: null, permalink: `/post/${id}`,
		sourceLink: null, replyContext: null, enclosures: [], publishedAt: '2026-12-29T00:00:00.000Z', updatedAt: null, updatedAtProvenance: null,
		directReplyCount: 0, conversationReplyCount: 0, classification: { personal: false, federated: false } } })
	const body = { model: 'logical-v2', requestedLogicalItemId: 'p1', rootId: 'root', nodes: [item('root', 'The question', null), item('p1', 'The answer', 'root')], truncated: { depth: false, nodes: false, cycle: false } }
	const out = (await load(event(vi.fn(async () => new Response(JSON.stringify(body)))))) as { meta: { title: string } }
	expect(out.meta.title).toBe('The answer — RSC')
})

test('removing the post you are viewing goes home; removing another one stays', async () => {
	const run = (id: string) => actions.deletePost({
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams({ id }) }),
		fetch: vi.fn(async () => new Response('{}', { status: 200 })), params: { id: 'p1' }, url: new URL('http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
	} as never)
	await expect(run('p1')).rejects.toMatchObject({ status: 303, location: '/' })
	expect(await run('p2')).toEqual({ removed: true })
})
