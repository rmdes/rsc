import type { Cookies } from '@sveltejs/kit'

// What waits while somebody logs in or changes the account: the question of an app (routes/apps/allow) or a page that was
// shared (routes/share). All ways to log in end at the front page, which leads back there once.
const AFTER = 'rsc.after'
const PAGES = { '/apps/allow?': 'app', '/share?': 'share' } as const
type Page = keyof typeof PAGES

// asked: encoded by URLSearchParams, so nothing in it can end the cookie.
export function keepAfter(cookies: Cookies, page: Page, asked: URLSearchParams): void {
	const value = page + asked
	// A browser drops a cookie of more than 4096 bytes; then one begins again, and
	// what waited before must not come instead.
	if (encodeURIComponent(value).length < 3800) cookies.set(AFTER, value, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 600 })
	else cookies.delete(AFTER, { path: '/' })
}
const pageOf = (value: string): Page | undefined => (Object.keys(PAGES) as Page[]).find((p) => value.startsWith(p))
const kept = (cookies: Cookies): string | null => cookies.getAll().find((c) => c.name === AFTER && pageOf(c.value))?.value ?? null
export function waitsFor(cookies: Cookies): 'app' | 'share' | null {
	const value = kept(cookies)
	return value ? PAGES[pageOf(value)!] : null
}
export function takeAfter(cookies: Cookies): string | null {
	const value = kept(cookies)
	if (value) cookies.delete(AFTER, { path: '/' })
	return value
}
