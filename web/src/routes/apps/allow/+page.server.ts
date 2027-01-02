import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from './$types'
import { allowApp, askForApp, getMe } from '#lib/api.ts'
import { whyNot } from '#lib/apps.ts'
import { keepAfter } from '#lib/server/after.ts'
import { fetcher } from '#lib/server/session.ts'
import { withUnlock } from '#lib/server/unlock.ts'

// Where an app sends its user to be allowed (https://indieauth.spec.indieweb.org/#authorization-request).
const ASKED = ['response_type', 'client_id', 'redirect_uri', 'state', 'scope', 'code_challenge', 'code_challenge_method', 'me']
const askedOf = (url: URL): URLSearchParams => new URLSearchParams(ASKED.flatMap((k) => (url.searchParams.has(k) ? [[k, url.searchParams.get(k)!]] : [])))
const TICKS = { read: ['read'], following: ['follow', 'channels'], post: ['create'], change: ['update', 'delete'], pictures: ['media'] }

export const load: PageServerLoad = async (event) => {
	const { me } = await event.parent()
	const asked = askedOf(event.url)
	if (!me || me.isAnonymous) {
		keepAfter(event.cookies, '/apps/allow?', asked)
		redirect(303, '/login')
	}
	if (event.url.searchParams.has('other')) {
		keepAfter(event.cookies, '/apps/allow?', asked)
		redirect(303, '/settings/account')
	}
	// In a frame of another site, somebody could be led to press Allow without knowing.
	event.setHeaders({ 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'", 'cache-control': 'no-store' })
	const query = String(asked)
	if (me.isWaiting) return { query, asks: null, why: 'You can allow apps as soon as an admin has approved your account.', back: null }
	const asks = await askForApp(fetcher(event), Object.fromEntries(asked)).catch(() => ({ error: 'failed' }))
	return 'error' in asks ? { query, asks: null, why: whyNot(asks.error), back: ('back' in asks && asks.back) || null } : { query, asks, why: null, back: null }
}

export const actions = {
	default: async (event: RequestEvent) => {
		const form = await event.request.formData()
		// The account can have been changed in another tab since this page was opened.
		const me = await getMe(fetcher(event)).catch(() => null)
		if (!me || form.get('member') !== me.user.id) return fail(409, { error: 'You are now logged in with another account. Look above whether it is the right one.' })
		const rights = Object.entries(TICKS).flatMap(([name, r]) => (form.has(name) ? r : []))
		const login = form.has('login') // the site only asks who somebody is
		if (!rights.length && !login) return fail(400, { error: 'Tick what the app may do, or press Cancel.' })
		const done = await allowApp(withUnlock(event, fetcher(event)), { asked: Object.fromEntries(askedOf(event.url)), rights, networks: form.has('networks'), ...(login && { login }) }).catch(() => ({ error: 'failed' }))
		if ('error' in done) return fail(400, { error: whyNot(done.error) })
		redirect(303, done.url, { external: true }) // core has checked that the app's own page names it
	}
} satisfies Actions
