import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import type { TimelineEntry } from '#lib/types.ts'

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
	handle: 'alice',
	timeline: [post()],
	nextCursor: null,
	isFirstPage: true,
	site: { name: 'RSC', description: '', imageUrl: null },
	...over
})

test('Edit is present for an ordinary (not removed) post owned by the viewer, on the profile page', () => {
	const ordinary = post()
	const data = baseData({ timeline: [ordinary], me: { user: ordinary.author, isAnonymous: false } })
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('/post/p1/edit')
})
