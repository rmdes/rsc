import { beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { render } from 'svelte/server'
import type { TimelineEntry } from './types.ts'

const at = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown>, url: new URL('http://x/?tab=local&before=a') } }))
vi.mock('$app/state', () => at)
const { default: ActionBar } = await import('./ActionBar.svelte')

const post = { id: 'p1', title: null, content: 'x', url: null, publishedAt: '2026-12-31T00:00:00.000Z', source: 'local', author: { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' }, numbers: { reposts: 2, likes: 5, mine: { repost: null, like: 'l1', bookmark: null } } } as TimelineEntry
const html = (over: object = {}, props: object = {}) => render(ActionBar as never, { props: { post: { ...post, ...over }, named: 'by-p1', ...props } } as never).body.replace(/<!--.*?-->/gs, '')
const member = { user: { id: 'u1' }, isAnonymous: false }
const names = (h: string) => [...h.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1])
const act = { does: 'like' as const, url: 'https://far.example/1', words: false, gone: false, item: null }

beforeEach(() => { at.page.data = { me: member } })

test('the same five for a member, with the numbers in words, and what is pressed', () => {
	const h = html({}, { replies: { count: 3, expanded: false, busy: false, toggle: () => {} } })
	expect(names(h)).toEqual(['Reply, 3 replies', 'Repost, 2', 'Quote', 'Like, 5', 'Bookmark (public)'])
	expect(h.match(/aria-pressed="true"/g)).toHaveLength(1)
	expect(h.match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(5)
	expect(names(html({ numbers: undefined }))).toEqual(['Reply', 'Repost', 'Quote', 'Like', 'Bookmark (public)']) // the numbers did not come
})

test('a like with words is taken back on its own page, never by one press', () => {
	const h = html({ numbers: { ...post.numbers!, written: ['like'] } })
	expect(h).toMatch(/<a class="act on[^"]*" data-act="like" href="\/post\/l1"/)
	expect(h).not.toContain('value="l1"')
})

test('without JavaScript each button is part of a form that leads back', () => {
	const h = html()
	expect(h).toMatch(/<form method="POST" action="\/act"/)
	expect(h).toContain('name="post" value="p1"')
	expect(h).toContain('name="to" value="/?tab=local&amp;before=a"')
	expect(h).toMatch(/<button [^>]*name="does" value="repost"/)
	expect(h).toMatch(/<button [^>]*name="undo" value="l1"/) // liked already: that takes it back
	expect(h).toContain('href="/quote?post=p1"')
	expect(h).toContain('href="/post/p1#reply"')
})

test('a visitor is led to log in, a guest to register, and who waits is told so', () => {
	at.page.data = { me: null }
	expect(html().match(/href="\/login"/g)).toHaveLength(3)
	expect(html()).not.toMatch(/<button|\/quote/)
	at.page.data = { me: { ...member, isAnonymous: true } }
	expect(html().match(/href="\/register"/g)).toHaveLength(3)
	at.page.data = { me: { ...member, isWaiting: true } }
	expect(html().match(/popovertarget="wait-p1"/g)).toHaveLength(3)
	expect(html()).toMatch(/id="wait-p1" popover[^>]*>This comes with your approval\./)
	expect(html()).not.toMatch(/name="does"|\/quote/)
})

test('a post nothing can be done with has only Reply', () => {
	expect(names(html({ numbers: null }))).toEqual(['Reply'])
})

test('below a like without words one acts on what it is about', () => {
	expect(names(html({ act }))).toEqual(['Repost, 2', 'Like, 5', 'Bookmark (public)']) // a page elsewhere
	const here = html({ act: { ...act, item: { id: 'p9', author: 'Mia', person: true, title: null, text: 'x', picture: null } } })
	expect(here).toContain('href="/post/p9#reply"')
	expect(here).toContain('href="/quote?post=p9"')
	expect(here).toContain('name="post" value="p9"')
	expect(html({ act })).toContain('name="post" value="p1"') // a page elsewhere: core goes on from there
	expect(names(html({ act: { ...act, gone: true, url: null }, numbers: null }))).toEqual([])
	expect(names(html({ act: { ...act, words: true } }))).toContain('Quote')
})

test('in a conversation the replies fold by themselves, beside Reply', () => {
	const h = html({}, { folds: true, replies: { count: 2, expanded: true, busy: false, toggle: () => {} } })
	expect(names(h).slice(0, 2)).toEqual(['Hide 2 replies', 'Reply'])
	expect(h).toContain('aria-expanded="true"')
	expect(h).toContain('href="/post/p1"')
})

test('what opens in place says whether it is open, and while it loads', () => {
	const open = (writing: string | null, busy = false) => html({}, { reply: () => {}, quote: () => {}, writing, replies: { count: 1, expanded: false, busy, toggle: () => {} } })
	expect([...open('quote').matchAll(/aria-expanded="(\w+)"/g)].map((m) => m[1])).toEqual(['false', 'true'])
	expect(open('reply', true)).toContain('aria-busy="true"')
	expect(html()).not.toContain('aria-expanded')
})

test('every button is 44 pixels to hit', () => {
	const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8')
	const rule = css.slice(css.indexOf(':is(.actions, .actions > form) > :is(a, button) {')).split('}')[0]
	expect(rule).toContain('min-width: 44px')
	expect(rule).toContain('min-height: 44px')
})
