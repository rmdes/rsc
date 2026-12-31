import type { RequestHandler } from './$types'
import { redirect } from '@sveltejs/kit'
import { isMode, isPalette, LOOK_COOKIE, readLook } from '#lib/look.ts'
import { isPlace, isView, readViews, VIEWS_COOKIE, writeViews } from '#lib/views.ts'
import { COOKIE_AGE } from '#lib/remember.ts'

// How somebody without JavaScript chooses views and colours; with it the page writes the same
// cookies itself (lib/remember.ts). The answer is the page they were on.
export const POST: RequestHandler = async ({ request, cookies, url }) => {
	const form = await request.formData()
	const options = { path: '/', maxAge: COOKIE_AGE, httpOnly: false, sameSite: 'lax', secure: url.protocol === 'https:' } as const
	const [place, view, mode, palette] = ['place', 'view', 'mode', 'palette'].map((k) => form.get(k))
	if (isPlace(place) && isView(view)) cookies.set(VIEWS_COOKIE, writeViews({ ...readViews(cookies.get(VIEWS_COOKIE)), [place]: view }), options)
	if (isMode(mode) || isPalette(palette)) {
		const [oldMode, oldPalette] = (cookies.get(LOOK_COOKIE) ?? '').split('.')
		// Without a palette of one's own, the site's stays.
		cookies.set(LOOK_COOKIE, `${isMode(mode) ? mode : readLook(oldMode).mode}.${isPalette(palette) ? palette : isPalette(oldPalette) ? oldPalette : ''}`, options)
	}
	const to = URL.parse(String(form.get('to') ?? ''), url)
	// One slash: "//evil.example" is another site.
	redirect(303, to?.origin === url.origin && /^\/(?!\/)/.test(to.pathname) ? to.pathname + to.search : '/')
}
