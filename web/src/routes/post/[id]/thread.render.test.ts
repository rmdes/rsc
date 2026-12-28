import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import type { TimelineEntry } from '$lib/types'

// SvelteKit virtual modules the page's import graph pulls in (ThemeToggle →
// $app/environment, the reply form → $app/forms). Test-only stubs, not deps.
vi.mock('$app/environment', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))

const { default: Page } = await import('./+page.svelte')

// D11: a thread whose ROOT is an unavailable ancestor (a placeholder) must
// still render its live replies under a neutral marker — NOT fall through to
// "No such conversation." over a conversation that plainly has replies.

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

test('a placeholder ROOT renders the marker + live replies, not "No such conversation."', () => {
	const data = { postId: 'gap', thread: [placeholder(), card()], rootId: 'gap', coreDown: false }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('No such conversation.')
	expect(body).toContain('Post unavailable') // the root marker
	expect(body).toContain('reply text') // the live reply under it
})

test('a genuinely empty thread (no nodes) still shows "No such conversation."', () => {
	const data = { postId: 'x', thread: [] as TimelineEntry[], rootId: 'x', coreDown: false }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('No such conversation.')
	expect(body).not.toContain('write a reply')
})

// The server refuses a reply to a deleted post, which shows as a placeholder
// while replies hang below it, so the composer must not be offered.
test('the reply composer is absent when the viewed post is a placeholder', () => {
	const data = { postId: 'gap', thread: [placeholder(), card()], rootId: 'gap', coreDown: false }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('write a reply')
})

test('the reply composer is present for an ordinary (not removed) post', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { postId: 'p1', thread: [root], rootId: 'p1', coreDown: false }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('write a reply')
})

test('Edit is present for an ordinary (not removed) post owned by the viewer', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { postId: 'p1', thread: [root], rootId: 'p1', coreDown: false, me: { user: root.author, isAnonymous: false } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('/post/p1/edit')
})

// Coverage gap: nothing asserted the moderation category <select> renders on
// this page's Remove form either — deleting it would leave the suite green
// while every admin removal 400s (core's DELETE /admin/posts/:id requires
// {category, note?}), the same class of bug this branch's Critical fixed.
test('an admin removing someone else\'s post gets a category select', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined, author: { id: 'u2', handle: 'bob', displayName: 'Bob', kind: 'local' } })
	const data = { postId: 'p1', thread: [root], rootId: 'p1', coreDown: false, me: { user: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' }, isAnonymous: false, isAdmin: true } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('name="category"')
	expect(body).toContain('remove-cat-p1')
})

test('the author\'s own plain Remove has no category select', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { postId: 'p1', thread: [root], rootId: 'p1', coreDown: false, me: { user: root.author, isAnonymous: false } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('name="category"')
})

test('guest posting off: the composer gives way to a login link', () => {
	const data = { postId: 'p1', thread: [card({ id: 'p1', inReplyToPostId: undefined })], rootId: 'p1', coreDown: false, mustLogInToPost: true }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('write a reply')
	expect(body).toContain('to reply.')
})
