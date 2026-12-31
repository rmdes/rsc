import type { Cookies } from '@sveltejs/kit'

// The question of an app (routes/apps/allow) waits while somebody logs in or changes the account. All
// ways to log in end at the front page, which leads back here once.
const AFTER = 'rsc.after'
const PAGE = '/apps/allow?'

// asked: encoded by URLSearchParams, so nothing in it can end the cookie.
export function keepAfter(cookies: Cookies, asked: URLSearchParams): void {
	const value = PAGE + asked
	// A browser drops a cookie of more than 4096 bytes; then one begins again in the app.
	if (encodeURIComponent(value).length < 3800) cookies.set(AFTER, value, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 600 })
}
const kept = (cookies: Cookies): string | null => cookies.getAll().find((c) => c.name === AFTER && c.value.startsWith(PAGE))?.value ?? null
export const isAfter = (cookies: Cookies): boolean => kept(cookies) !== null
export function takeAfter(cookies: Cookies): string | null {
	const value = kept(cookies)
	if (value) cookies.delete(AFTER, { path: '/' })
	return value
}
