import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import type { TimelineEntry } from './types.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: {} } }))
const { default: Post } = await import('./Post.svelte')

const ann = { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' as const }
const far = { id: 'f', handle: '', displayName: 'Far', kind: 'remote' as const, feedUrl: 'https://far.example/feed' }
const local = { id: 'p1', title: 'Monday', content: 'x', contentHtml: '<p>words</p>', url: null, publishedAt: '2026-07-20T00:00:00.000Z', source: 'local', author: ann } as TimelineEntry
const remote = { ...local, source: 'remote', author: far, publisherId: 'pub', url: 'https://far.example/1' } as TimelineEntry
const html = (props: object) => render(Post as never, { props } as never).body.replace(/<!--.*?-->/g, '')
const PLACES = ['river', 'page', 'reply', 'own'] as const

test('only what is asked for carries microformats', () => {
	for (const at of PLACES) {
		expect(html({ post: remote, at })).not.toMatch(/\b(h-|p-|u-|e-|dt-)[a-z]/)
		expect(html({ post: local, at, mf: 'entry' })).toMatch(/<li class="post h-entry/)
		expect(html({ post: local, at, mf: 'cite' })).toMatch(/<li class="post u-comment h-cite/)
	}
})

test('no address but one of the web becomes a link, wherever the post stands', () => {
	for (const at of PLACES) for (const mf of ['entry', null]) expect(html({ post: { ...remote, url: 'javascript:alert(1)' }, at, mf })).not.toContain('javascript:')
})

test('the page of a member or feed names them, so its posts do not', () => {
	expect(html({ post: remote, at: 'own' })).not.toContain('>Far<')
	expect(html({ post: local, at: 'own', mf: 'entry' })).toMatch(/<a class="p-author h-card" href="\/u\/ann" hidden(="")?>Ann<\/a>/)
	expect(html({ post: remote })).toContain('<strong>Far</strong>')
})

test('Edit is for the author, Remove only where the page can do it, Reply where nobody has joined', () => {
	const me = { user: { id: 'u1' } }
	expect(html({ post: local, me })).toContain('/post/p1/edit')
	expect(html({ post: local, me })).not.toContain('>Remove<')
	expect(html({ post: local, me, remove: '?/x' })).toContain('>Remove<')
	for (const other of [{ user: { id: 'u2' } }, null]) expect(html({ post: local, me: other, remove: '?/x' })).not.toMatch(/\/edit|>Remove</)
	expect(html({ post: local })).toContain('>Reply<')
	expect(html({ post: { ...local, replyCount: 2 } })).not.toContain('>Reply<')
	expect(html({ post: { ...local, replyCount: 2 }, reply: true })).toContain('>Reply<')
})
