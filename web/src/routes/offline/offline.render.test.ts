import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

const page = vi.hoisted(() => ({ url: new URL('http://web.test/offline'), data: { site: { name: 'River' } } }))
vi.mock('$app/state', () => ({ page }))
const { default: Offline } = await import('./+page.svelte')
const at = (from?: string) => {
	page.url = new URL(`http://web.test/offline${from === undefined ? '' : `?from=${encodeURIComponent(from)}`}`)
	return render(Offline)
}

test('it says so, and leads to the start', () => {
	const { head, body } = at()
	expect(head).toMatch(/<title>You're offline — River<\/title>/)
	expect(head).toContain('<meta name="robots" content="noindex"')
	expect(body).toMatch(/<h1>You're offline<\/h1>/)
	expect(body).toContain('href="/"')
	expect(body).not.toContain('Try again')
})
test('"Try again" leads to the page that was wanted, and only to one of this site', () => {
	expect(at('/post/1?x=1').body).toMatch(/<a[^>]*href="\/post\/1\?x=1"[^>]*>Try again<\/a>/)
	for (const from of ['//evil.example', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)']) expect(at(from).body, from).not.toMatch(/Try again|evil|javascript:/)
})
