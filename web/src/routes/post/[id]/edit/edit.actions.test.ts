import { test, expect, vi } from 'vitest'
import { actions } from './+page.server.ts'

function formRequest(fields: Record<string, string>): Request {
	return new Request('http://x/?/edit', { method: 'POST', body: new URLSearchParams(fields) })
}
function sessionedEvent(fields: Record<string, string>, fetch: ReturnType<typeof vi.fn>, id = 'p1') {
	return {
		request: formRequest(fields),
		fetch,
		params: { id },
		url: new URL('http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
	}
}

test('edit PATCHes /posts/:id with the content then redirects', async () => {
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 200 }))
	await expect(actions.edit(sessionedEvent({ content: 'updated' }, fetch) as never)).rejects.toMatchObject({ status: 303 })
	const [url, init] = fetch.mock.calls[1] as [string, RequestInit]
	expect(String(url)).toContain('/posts/p1')
	expect(init.method).toBe('PATCH')
	expect(JSON.parse(String(init.body)).content).toBe('updated')
})

test('without words core decides: a photo needs none', async () => {
	const fetch = vi.fn(async (u: unknown) => (String(u).endsWith('/me') ? Response.json({}) : Response.json({ error: 'words are needed' }, { status: 400 })))
	expect(await actions.edit(sessionedEvent({}, fetch) as never)).toMatchObject({ status: 400, data: { error: 'Write something first.' } })
})

// --- the edit load reads the logical thread envelope ------------------------

import { load } from './+page.server.ts'

const localDto = (id: string) => ({
	kind: 'logical_item',
	id,
	origin: 'local',
	parentResolutionState: 'none',
	parentLogicalItemId: null,
	threadRootId: null,
	selectedAuthor: { kind: 'local', id: 'u1', handle: 'rick', displayName: 'Rick' },
	title: null,
	content: '<p>hi</p>',
	contentMarkdown: 'hi',
	permalink: 'http://x/post/' + id,
	sourceLink: null,
	replyContext: null,
	enclosures: [],
	publishedAt: '2026-07-20T00:00:00.000Z',
	updatedAt: null,
	updatedAtProvenance: null,
	directReplyCount: 0,
	conversationReplyCount: 0,
	classification: { personal: true, federated: false }
})

const thread = () =>
	Response.json({
		model: 'logical-v2',
		requestedLogicalItemId: 'p1',
		rootId: 'p1',
		nodes: [{ kind: 'item', item: localDto('p1') }],
		truncated: { depth: false, nodes: false, cycle: false },
		journalCursor: 'x'
	})

async function loaded(text: () => Response) {
	const fetch = vi.fn(async (url: string, _init?: RequestInit) => (String(url).includes('/me/posts/') ? text() : thread()))
	const result = await load({
		fetch,
		params: { id: 'p1' },
		url: new URL('http://x/post/p1/edit'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] },
		parent: async () => ({ me: { user: { id: 'u1', handle: 'rick' } } })
	} as never)
	return { fetch, result: result as { post: { id: string; source: string }; text: string } }
}

test('the edit load finds the OWN local post through the logical thread envelope (500 regression)', async () => {
	const { result } = await loaded(() => Response.json({ content: 'hi' }))
	expect(result.post.id).toBe('p1')
	expect(result.post.source).toBe('local')
})

test('the form shows the text as core shortens it, asked as the author', async () => {
	const { result, fetch } = await loaded(() => Response.json({ content: 'hi @paul' }))
	expect(result.text).toBe('hi @paul')
	const [url, init] = fetch.mock.calls.find(([u]) => String(u).includes('/me/posts/'))!
	expect(String(url)).toMatch(/\/me\/posts\/p1\/text$/)
	expect(new Headers(init!.headers).get('cookie')).toBe('rsc.session_token=s1')
})

test('and the stored text when core cannot', async () => {
	expect((await loaded(() => new Response('oops', { status: 500 }))).result.text).toBe('<p>hi</p>')
	expect((await loaded(() => { throw new Error('down') })).result.text).toBe('<p>hi</p>')
})
