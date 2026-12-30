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

const rowsPage = (isOwner: boolean, problem?: object, form: object | null = null) => {
	const rows = [{ kind: 'source', sourceId: 's1', url: 'https://a.test/f', label: 'https://a.test/f', pending: false, commandId: 'c1', ...(problem && { problem }) }]
	const data = { handle: 'new', isOwner, me: { user: { id: 'u1', handle: 'new' }, isAnonymous: false }, timeline: [], following: [], rows, nextCursor: null, isFirstPage: true }
	return render(Page, { props: { data, form } } as never).body
}
const REFUSED = { reason: 'refused', status: 403, lastReadAt: '2026-12-12T08:00:00.000Z' }

test('a feed that brings nothing says why, since when, and what to do', () => {
	const html = rowsPage(true, REFUSED)
	for (const text of ['not working', 'The site refused RSC (error 403). Last read on 12 December 2026.', 'Find the feed again', 'Unsubscribe']) expect(html).toContain(text)
	expect(rowsPage(true, { ...REFUSED, lastReadAt: null })).toContain('Never read.')
	expect(rowsPage(true)).not.toContain('not working')
	expect(rowsPage(false, REFUSED)).not.toContain('not working')
})

test('the answer of "Find the feed again" stands under its feed', () => {
	expect(rowsPage(true, REFUSED, { sourceId: 's1', works: true })).toContain('works again')
	const answer = { reason: 'not_found', status: 404, canForce: false, choices: [], more: false }
	expect(rowsPage(true, REFUSED, { sourceId: 's1', answer })).toContain('There is nothing at this address (error 404).')
	expect(rowsPage(true, REFUSED, { sourceId: 'other', answer })).not.toContain('There is nothing at this address')
})
