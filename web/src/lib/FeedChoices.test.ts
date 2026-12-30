import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import FeedChoices from './FeedChoices.svelte'
import type { FeedAnswer, FeedChoice } from './types.ts'

const choice = (over: Partial<FeedChoice> = {}): FeedChoice =>
	({ url: 'https://a.test/f', format: 'rss', title: 'Ann', posts: 25, newestAt: '2026-12-01T00:00:00.000Z', comments: false, samePosts: false, picked: false, reason: null, status: null, ...over })
const found = (choices: FeedChoice[], over: Partial<FeedAnswer> = {}): FeedAnswer => ({ reason: null, status: null, canForce: false, choices, more: false, ...over })
const show = (answer: FeedAnswer, over = {}) =>
	render(FeedChoices, { props: { answer, url: 'a.test', commandId: 'c1', action: '?/subscribePicked', ...over } }).body.replace(/<!--.*?-->/gs, '')
const box = (html: string, url: string) => html.match(new RegExp(`<input type="checkbox"[^>]*value="${url}"[^>]*>`))![0]

test('the list: what each feed is, and only the picked one ticked', () => {
	const html = show(found([
		choice({ picked: true }),
		choice({ url: 'https://a.test/atom', format: 'atom', posts: 1, samePosts: true }),
		choice({ url: 'https://a.test/c', title: null, comments: true, newestAt: null }),
		choice({ url: 'https://a.test/', format: 'hfeed', title: null }),
		choice({ url: 'https://a.test/x', format: null, title: 'X', posts: 0, newestAt: null, reason: 'refused', status: 403 })
	]))
	expect(html).toContain('a.test has 5 feeds')
	expect(box(html, 'https://a.test/f')).toContain('checked')
	expect(box(html, 'https://a.test/atom')).not.toContain('checked')
	expect(box(html, 'https://a.test/x')).toContain('disabled')
	for (const text of ['RSS · 25 posts, newest', 'Atom · 1 post,', 'Same posts as a feed above. Ticking both shows each post twice.', 'Comments, not posts.', 'Posts on the page', 'The site refused RSC (error 403).']) expect(html).toContain(text)
	expect(html).toContain('name="commandId" value="c1"')
	expect(html).toContain('>Subscribe</button>')
})

test('one feed, more than were read, none that can be read', () => {
	expect(show(found([choice()]))).toContain('a.test has a feed')
	expect(show(found([choice()], { more: true }))).toContain('RSC read the first 1.')
	expect(show(found([choice({ reason: 'timeout' })]))).not.toContain('<button')
})

test('a title from a stranger is text', () => {
	expect(show(found([choice({ title: '<img src=x onerror=alert(1)>' })]))).not.toContain('<img')
})

test('without feeds: the reason, and "Subscribe anyway" only where it may help', () => {
	const refused = show(found([], { reason: 'not_found', status: 404 }))
	expect(refused).toContain('There is nothing at this address (error 404).')
	expect(refused).not.toContain('<button')
	const later = show(found([], { reason: 'timeout', canForce: true }))
	expect(later).toContain('Subscribe anyway')
	expect(later).toContain('name="url" value="a.test"')
	expect(show(found([], { reason: 'timeout', canForce: true }), { sourceId: 's1' })).not.toContain('Subscribe anyway')
})

test('in place of a followed feed it says what happens to the old posts', () => {
	const html = show(found([choice()]), { sourceId: 's1' })
	expect(html).toContain('Old posts may go. The new feed brings those it still has.')
	expect(html).toContain('name="sourceId" value="s1"')
})
