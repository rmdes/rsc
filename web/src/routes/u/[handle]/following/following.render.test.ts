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
