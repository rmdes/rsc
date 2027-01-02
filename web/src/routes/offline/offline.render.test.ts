import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

const page = vi.hoisted(() => ({ url: new URL('http://web.test/offline'), data: { site: { name: 'River' }, me: null as unknown, mustLogInToPost: true } }))
vi.mock('$app/state', () => ({ page }))
const nav = vi.hoisted(() => ({ after: (_: { to: { url: URL } }) => {}, goto: vi.fn() }))
vi.mock('$app/navigation', () => ({ afterNavigate: (f: typeof nav.after) => void (nav.after = f), goto: nav.goto }))
const { composer } = await import('#lib/composer.svelte.ts')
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
test('who may not post it gets the words to copy, who may gets New', () => {
	const ICE = 'https://news.example/ice'
	const ask = (q: Record<string, string>, me: unknown = null, mustLogInToPost = true) => {
		Object.assign(page.data, { me, mustLogInToPost })
		page.url = new URL(`http://web.test/offline?${new URLSearchParams(q)}`)
		return render(Offline).body
	}
	const CUT = 'Only the beginning is here.'
	expect(ask({ type: 'note', text: 'Tea', cut: '1' })).toMatch(/Only the beginning is here\.[\s\S]*Tea<\/textarea>/)
	for (const body of [ask({ type: 'note', text: 'Tea' }), ask({ type: 'note', cut: '1' }), ask({ type: 'bookmark', to: ICE, cut: '1' })]) expect(body).not.toContain(CUT)
	const LOG_IN = "Log in when you're connected to post this."
	expect(ask({ type: 'bookmark', to: ICE })).toMatch(new RegExp(`${LOG_IN}[\\s\\S]*<textarea[^>]*readonly[^>]*>${ICE}</textarea>`))
	expect(ask({ type: 'note', text: '<b>Tea' })).toContain('>&lt;b>Tea</textarea>')
	expect(ask({ type: 'note' })).not.toContain('<textarea')
	expect(ask({ type: 'bookmark', to: ICE }, { isAnonymous: true }, false)).toContain(LOG_IN) // a guest may write, and no more
	expect(ask({ type: 'bookmark', to: ICE }, { isAnonymous: false, isWaiting: true }, false)).toMatch(/This comes with your approval\.[\s\S]*ice<\/textarea>/)
	const draft = '0b9d5c1e-7f0a-4c55-9a53-1f6f6f1f2a10', IN_DRAFTS = 'Your pictures are in Drafts when you have logged in.'
	for (const me of [null, { isAnonymous: true }]) expect(ask({ type: 'photo', draft }, me)).toMatch(new RegExp(`${LOG_IN}[\\s\\S]*${IN_DRAFTS}`))
	expect(ask({ type: 'photo', draft })).not.toContain('<textarea')
	for (const body of [ask({ type: 'photo', draft }, { isAnonymous: false, isWaiting: true }), ask({ type: 'photo', draft }, { isAnonymous: false }), ask({ type: 'photo', draft: 'x' }), ask({ type: 'note' })]) expect(body).not.toContain(IN_DRAFTS)
	expect(composer.ask).toBeNull()
	for (const body of [ask({ type: 'note', text: 'Tea' }, null, false), ask({ type: 'bookmark', to: ICE }, { isAnonymous: false }, false), ask({})]) expect(body).not.toMatch(/<textarea|Log in|approval/)
})
test('New opens once, with what fits its type', () => {
	Object.assign(page.data, { me: { isAnonymous: false }, mustLogInToPost: false })
	for (const [q, ask] of [['type=like&to=https://a.example/&text=x', { type: 'like', to: 'https://a.example/' }], ['type=note&to=https://a.example/&text=Tea', { type: 'note', text: 'Tea' }], ['type=__proto__', { type: 'note' }], ['type=note&lost=1&cut=1', { type: 'note', lost: true }], ['type=like&to=https://a.example/&text=x&cut=1', { type: 'like', to: 'https://a.example/' }], ['type=note&text=Tea&lost=1&cut=1', { type: 'note', text: 'Tea', lost: true, cut: true }], ['type=photo&draft=0b9d5c1e-7f0a-4c55-9a53-1f6f6f1f2a10', { draft: '0b9d5c1e-7f0a-4c55-9a53-1f6f6f1f2a10' }], ['type=photo&draft=x', { type: 'photo' }]] as const) {
		page.url = new URL(`http://web.test/offline?${q}`)
		composer.ask = null
		nav.goto.mockClear()
		void render(Offline).body // it is made only when asked for
		nav.after({ to: { url: page.url } })
		expect(composer.ask).toEqual(ask)
		composer.ask = null
		nav.after({ to: { url: new URL(nav.goto.mock.calls[0][0], page.url) } }) // page.url keeps the query, and SvelteKit says it again
		expect([composer.ask, nav.goto.mock.calls.length]).toEqual([null, 1])
	}
})
