import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import type { TimelineEntry } from '#lib/types.ts'

// SvelteKit virtual modules the home page's import graph pulls in ($effect's
// SSE stream never runs during SSR, but the module-level imports still need
// to resolve). Test-only stubs, not deps — same pattern as thread.render.test.ts.
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))

const { default: Page } = await import('./+page.svelte')

const post = (over: Partial<TimelineEntry> & { contentHtml?: string } = {}): TimelineEntry & { contentHtml?: string } => ({
	id: 'p1',
	title: null,
	content: 'hello',
	contentHtml: '<p>hello</p>',
	url: null,
	publishedAt: '2026-07-20T00:00:00.000Z',
	source: 'local',
	author: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' },
	...over
})

const baseData = (over: Record<string, unknown> = {}) => ({
	timeline: [post()],
	nextCursor: null,
	isFirstPage: true,
	site: { name: 'RSC', description: '', imageUrl: null },
	peers: [],
	tab: 'local',
	tabLabels: { local: 'Local' },
	tabSubtitles: { local: 'local posts' },
	coreDown: false,
	...over
})

test('Edit is present for an own post owned by the viewer', () => {
	const ordinary = post()
	const data = baseData({ timeline: [ordinary], me: { user: ordinary.author, isAnonymous: false } })
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('/post/p1/edit')
})

// Coverage gap: nothing asserted the moderation category <select> renders on
// the inline Remove forms — deleting it would leave the suite green while
// every admin removal 400s (core's DELETE /admin/posts/:id requires
// {category, note?}), the same class of bug this branch's Critical fixed.
test('an admin removing someone else\'s post gets a category select', () => {
	const other = post({ author: { id: 'u2', handle: 'bob', displayName: 'Bob', kind: 'local' } })
	const data = baseData({ timeline: [other], me: { user: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' }, isAnonymous: false, isAdmin: true } })
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('name="category"')
	expect(body).toContain('remove-cat-p1')
})

test('the author\'s own plain Remove has no category select', () => {
	const ordinary = post()
	const data = baseData({ timeline: [ordinary], me: { user: ordinary.author, isAnonymous: false } })
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('name="category"')
})

test('waiting posts render with a plain delete form, and the flash says who can see them', () => {
	const held = [{ id: 'h1', content: '<img src=x> [a](https://b.test)', inReplyToId: 'p9', createdAt: '2026-12-28T00:00:00.000Z' }]
	const { body } = render(Page, { props: { data: baseData({ held, heldFlash: true }), form: null } } as never)
	expect(body).toContain('Your post is waiting for review. Only you can see it.')
	expect(body).toContain('action="?tab=local&amp;/deleteHeld"')
	expect(body).toContain('name="id" value="h1"')
	expect(body).toContain('href="/post/p9"')
	expect(body).toContain('&lt;img src=x> [a](https://b.test)</pre>')
	expect(body).not.toContain('<img')
	expect(body).toContain('aria-label="Your waiting post 1"')
	expect(body).toContain('aria-label="Confirm delete your waiting post 1"')
	expect(render(Page, { props: { data: baseData({ held: [], heldFlash: false }), form: null } } as never).body).not.toContain('aiting for review')
})
