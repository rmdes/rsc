import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))
const { default: Page } = await import('../feeds/+page.svelte')

const top = (isOwner: boolean) => ({ handle: 'new', displayName: 'New', isOwner, isMember: true, picture: null, following: null, stats: { posts: 0, following: 0, feeds: 1, followers: 0, kind: 'local' } })
const sorted = { channels: [{ id: 'feeds', name: 'Feeds', kind: 'feeds', unread: 0 }], all: 0, follows: [{ kind: 'feed', ref: 's1', since: '', isPerson: false, waiting: false, channels: ['feeds'] }] }

test('an owner who is waiting gets no links that answer 404', () => {
	const page = (isOwner: boolean, isWaiting: boolean) => render(Page, { props: { data: { handle: 'new', top: top(isOwner), me: { user: { handle: isOwner ? 'new' : 'other' }, isAnonymous: false, isWaiting }, feeds: [], shared: [], ...(isOwner && { sorted }) }, form: null } } as never).body
	expect(page(true, true)).not.toMatch(/feed\.xml|following\.opml/)
	// approved, or a waiting visitor on somebody else's page
	for (const body of [page(true, false), page(false, true)]) for (const link of ['/u/new/feed.xml', '/u/new/following.opml']) expect(body).toContain(`href="${link}"`)
})

const rowsPage = (isOwner: boolean, problem?: object, form: object | null = null) => {
	const feeds = [{ kind: 'source', sourceId: 's1', url: 'https://a.test/f', label: 'https://a.test/f', pending: false, commandId: 'c1', ...(problem && { problem }) }]
	return render(Page, { props: { data: { handle: 'new', top: top(isOwner), me: { user: { id: 'u1', handle: 'new' }, isAnonymous: false }, feeds, shared: [], chosen: null, select: null, ...(isOwner && { sorted }) }, form } } as never).body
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
