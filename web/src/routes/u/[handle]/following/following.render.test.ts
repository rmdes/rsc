import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))
const { default: Page } = await import('./+page.svelte')

const page = (isOwner: boolean, isWaiting: boolean) => {
	const data = { handle: 'new', isOwner, me: { user: { id: 'u1', handle: isOwner ? 'new' : 'other' }, isAnonymous: false, isWaiting }, timeline: [], following: [], rows: [], nextCursor: null, isFirstPage: true }
	return render(Page, { props: { data, form: null } } as never).body
}

test('an owner who is waiting gets no links that answer 404', () => {
	const waiting = page(true, true)
	expect(waiting).not.toContain('author lens')
	expect(waiting).not.toContain('export OPML')
	// approved, or a waiting visitor on somebody else's page
	for (const body of [page(true, false), page(false, true)]) {
		expect(body).toContain('href="/u/new"')
		expect(body).toContain('href="/u/new/following.opml"')
	}
})

test('a followed post that answers a web page shows the address, unmarked', () => {
	const post = { id: 'a1', title: null, content: 'hi', contentHtml: '<p>I agree</p>', url: null, publishedAt: '2026-12-29T00:00:00.000Z', source: 'local', author: { id: 'u2', handle: 'mira', displayName: 'Mira', kind: 'local' }, replyAddress: 'https://jane.example/moving' }
	const data = { handle: 'new', isOwner: false, me: null, timeline: [post], following: [], rows: [], nextCursor: null, isFirstPage: true }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('href="https://jane.example/moving"')
	expect(body).not.toContain('u-in-reply-to')
})
