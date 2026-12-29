import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import type { TimelineEntry } from '#lib/types.ts'
import { mf2 } from 'microformats-parser'

// SvelteKit virtual modules the page's import graph pulls in (ThemeToggle →
// $app/env, the reply form → $app/forms). Test-only stubs, not deps.
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))

const { default: Page } = await import('./+page.svelte')

// D11: a thread whose ROOT is an unavailable ancestor (a placeholder) must
// still render its live replies under a neutral marker.

const card = (over: Partial<TimelineEntry> & { contentHtml?: string } = {}): TimelineEntry & { contentHtml?: string } => ({
	id: 'r1',
	title: null,
	content: 'reply text',
	contentHtml: '<p>reply text</p>',
	url: null,
	publishedAt: '2026-07-20T00:00:00.000Z',
	source: 'local',
	author: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' },
	inReplyToPostId: 'gap',
	...over
})

const placeholder = (over: Partial<TimelineEntry> = {}): TimelineEntry => ({
	id: 'gap',
	title: null,
	content: '',
	url: null,
	publishedAt: '2026-07-19T00:00:00.000Z',
	source: 'remote',
	author: { id: '', handle: '', displayName: '', kind: 'remote' },
	inReplyToPostId: null,
	placeholder: true,
	...over
})

test('a placeholder ROOT renders the marker + live replies', () => {
	const data = { postId: 'gap', thread: [placeholder(), card()], rootId: 'gap' }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('Post unavailable') // the root marker
	expect(body).toContain('reply text') // the live reply under it
})

// The server refuses a reply to a deleted post, which shows as a placeholder
// while replies hang below it, so the composer must not be offered.
test('the reply composer is absent when the viewed post is a placeholder', () => {
	const data = { postId: 'gap', thread: [placeholder(), card()], rootId: 'gap' }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('write a reply')
})

test('the reply composer is present for an ordinary (not removed) post', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { postId: 'p1', thread: [root], rootId: 'p1' }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('write a reply')
})

test('Edit is present for an ordinary (not removed) post owned by the viewer', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { postId: 'p1', thread: [root], rootId: 'p1', me: { user: root.author, isAnonymous: false } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('/post/p1/edit')
})

// Coverage gap: nothing asserted the moderation category <select> renders on
// this page's Remove form either — deleting it would leave the suite green
// while every admin removal 400s (core's DELETE /admin/posts/:id requires
// {category, note?}), the same class of bug this branch's Critical fixed.
test('an admin removing someone else\'s post gets a category select', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined, author: { id: 'u2', handle: 'bob', displayName: 'Bob', kind: 'local' } })
	const data = { postId: 'p1', thread: [root], rootId: 'p1', me: { user: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' }, isAnonymous: false, isAdmin: true } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('name="category"')
	expect(body).toContain('remove-cat-p1')
})

test('the author\'s own plain Remove has no category select', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { postId: 'p1', thread: [root], rootId: 'p1', me: { user: root.author, isAnonymous: false } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('name="category"')
})

test('guest posting off: the composer gives way to a login link', () => {
	const data = { postId: 'p1', thread: [card({ id: 'p1', inReplyToPostId: undefined })], rootId: 'p1', mustLogInToPost: true }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('write a reply')
	expect(body).toContain('to reply.')
})

// What another site reads here: the asked-for post, never the conversation around it.
const thread = [
	card({ id: 'root', inReplyToPostId: null, contentHtml: '<p>root text</p>', author: { id: 'u9', handle: 'rootie', displayName: 'Rootie', kind: 'local' } }),
	card({ id: 'far', inReplyToPostId: 'root', source: 'remote', url: 'https://far.example/1', contentHtml: '<p>far text</p>', author: { id: 'f', handle: '', displayName: 'Far', kind: 'remote' }, publisherId: 'pub' }),
	card({ id: 'side', inReplyToPostId: 'root', contentHtml: '<p>side text</p>' }),
	card({ id: 'mine', inReplyToPostId: 'far', title: 'My title', contentHtml: '<p>my text</p>', editedAt: '2026-07-21T00:00:00.000Z' }),
	card({ id: 'below', inReplyToPostId: 'mine', contentHtml: '<p>below text</p>', author: { id: 'b', handle: '', displayName: 'Bo', kind: 'remote' }, source: 'remote' }),
	placeholder({ id: 'gone', inReplyToPostId: 'mine' }),
	card({ id: 'under', inReplyToPostId: 'gone', contentHtml: '<p>under text</p>' })
]
type Item = { type: string[]; properties: Record<string, unknown[]>; children?: unknown[] }
const read = (postId: string): Item[] => {
	const { body } = render(Page, { props: { data: { postId, thread, rootId: 'root' }, form: null } } as never)
	return mf2(`<html><body>${body}</body></html>`, { baseUrl: `https://rsc.test/post/${postId}` }).items as Item[]
}
const at = (path: string) => `https://rsc.test${path}`

test('microformats: a reply is the only top-level entry, with its own author, text and target', () => {
	const items = read('mine')
	expect(items).toHaveLength(1)
	const [{ type, properties, children }] = items
	expect(type).toEqual(['h-entry'])
	expect(children).toBeUndefined()
	expect(properties).toMatchObject({
		name: ['My title'], url: [at('/post/mine')], published: ['2026-07-20T00:00:00.000Z'], updated: ['2026-07-21T00:00:00.000Z'],
		content: [{ value: 'my text' }], 'in-reply-to': ['https://far.example/1'],
		author: [{ type: ['h-card'], properties: { name: ['Alice'], url: [at('/u/alice')] } }]
	})
	expect(properties.comment).toMatchObject([
		{ type: ['h-cite'], properties: { url: [at('/post/below')], published: ['2026-07-20T00:00:00.000Z'], content: [{ value: 'below text' }], author: [{ properties: { name: ['Bo'] } }] } },
		{ type: ['h-cite'], properties: { url: [at('/post/under')], content: [{ value: 'under text' }] } }
	])
	for (const above of ['root text', 'far text', 'side text', 'Rootie']) expect(JSON.stringify(items)).not.toContain(above)
})

test('microformats: a root holds its whole conversation; a comment without comments holds none', () => {
	const [root, ...more] = read('root')
	expect(more).toEqual([])
	expect(root.properties).toMatchObject({ content: [{ value: 'root text' }], author: [{ properties: { name: ['Rootie'] } }] })
	expect(root.properties['in-reply-to']).toBeUndefined()
	expect(root.properties.comment).toHaveLength(2)
	expect(root.properties.comment[0]).toMatchObject({ properties: { url: [at('/post/far')], author: [{ properties: { name: ['Far'], url: [at('/p/pub')] } }], comment: [{ properties: { url: [at('/post/mine')] } }] } })
	const [side] = read('side')
	expect(side.properties['in-reply-to']).toEqual([at('/post/root')])
	expect(side.properties.comment).toBeUndefined()
	expect(read('gone')).toEqual([])
})
