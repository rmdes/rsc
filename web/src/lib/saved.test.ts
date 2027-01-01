import { afterEach, expect, test, vi } from 'vitest'
import { needsConnection, listSaved, pathOnly, savedAt, shortTitle } from './saved.ts'

afterEach(() => vi.unstubAllGlobals())

test('the time of a kept page, with the day if it was not today', () => {
	const now = new Date(2027, 0, 1, 18, 0)
	expect(savedAt(new Date(2027, 0, 1, 14, 20).toISOString(), now)).toBe('14:20')
	expect(savedAt(new Date(2027, 0, 1, 0, 5).toISOString(), now)).toBe('00:05')
	expect(savedAt(new Date(2026, 11, 31, 14, 20).toISOString(), now)).toBe('31 December, 14:20')
	expect(savedAt(new Date(2026, 0, 1, 14, 20).toISOString(), now)).toBe('1 January, 14:20')
})
test('only a path of this site', () => {
	for (const p of ['/', '/post/1?x=1', '/../post/1']) expect(pathOnly(p)).toBe(p)
	for (const p of ['//evil.example', '/\\evil.example', '/\t/evil.example', '//', 'https://evil.example', 'javascript:alert(1)', 'post/1', '', null]) expect(pathOnly(p), String(p)).toBeNull()
})
test('what is kept: newest first, with its title, or its address without one', async () => {
	const kept = (at: string, title: string) => new Response('<html>', { headers: { 'x-rsc-at': at, 'x-rsc-title': encodeURIComponent(title) } })
	const pages = new Map([['https://rsc.test/post/a?x=1', kept('2027-01-01T10:00:00.000Z', 'Café <b> — RSC')], ['https://rsc.test/u/ann', kept('2027-01-01T12:00:00.000Z', '')]])
	vi.stubGlobal('caches', { open: async (name: string) => name === 'rsc-pages' && { keys: async () => [...pages.keys()].map((u) => new Request(u)), match: async (r: Request) => pages.get(r.url) } })
	expect(await listSaved()).toEqual([
		{ href: '/u/ann', title: '/u/ann', at: '2027-01-01T12:00:00.000Z' },
		{ href: '/post/a?x=1', title: 'Café <b> — RSC', at: '2027-01-01T10:00:00.000Z' }
	])
	vi.stubGlobal('caches', undefined) // a browser may refuse it
	expect(await listSaved()).toEqual([])
})
test('a title in the list goes without the name of the site', () => {
	const short = (href: string, title: string) => shortTitle(href, title, 'River', { local: 'Here' })
	expect([short('/for-you', 'For you — River'), short('/post/1', 'A — River — River'), short('/post/1', 'By the River'), short('/', 'River'), short('/?before=x&tab=local', 'River'), short('/?tab=x', 'River')])
		.toEqual(['For you', 'A — River', 'By the River', 'Timeline', 'Timeline · Here', 'Timeline'])
})

test.each([
	// online, a kept page, method, waits → stopped
	[true, false, 'post', false, false], [false, false, 'post', false, true], [true, true, 'post', false, true], [false, true, 'post', true, false],
	[false, true, 'get', false, false], [true, true, 'get', false, false], [true, false, 'post', true, false]
])('a form while online is %s, kept is %s: %s, waits %s', (online, kept, method, waits, stopped) => {
	expect(needsConnection({ method, dataset: waits ? { waits: '' } : {} } as never, { online, kept })).toBe(stopped)
})
