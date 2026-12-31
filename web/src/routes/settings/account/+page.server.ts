import type { PageServerLoad, Actions } from './$types'
import { redirect } from '@sveltejs/kit'
import { rename } from '#lib/server/rename.ts'
import { takeAfter } from '#lib/server/after.ts'
import { fetcher, relaySetCookies, signOutAll } from '#lib/server/session.ts'
import { getAccounts, listDeviceSessions, getActiveAuthUserId, setActiveSession, revokeSession } from '#lib/api.ts'

// Registered-only (M4): a guest has one name form on /settings, and nothing to switch.
function guard(me: { isAnonymous?: boolean } | null): asserts me is { isAnonymous?: boolean } {
	if (!me || me.isAnonymous) throw redirect(303, me ? '/settings' : '/')
}

export const load = (async (event) => {
	guard((await event.parent()).me)
	return { accounts: await getAccounts(fetcher(event)), saved: event.url.searchParams.has('saved') }
}) satisfies PageServerLoad

// Resolve an opaque auth-user id → its session token, server-side (M5: never
// trust a token from the form). Returns null if the id isn't a held registered
// session.
async function tokenForId(f: typeof fetch, id: string): Promise<string | null> {
	const sessions = await listDeviceSessions(f)
	const hit = sessions.find((s) => s.user.id === id && !s.user.isAnonymous)
	return hit?.session.token ?? null
}

// Where the menu was opened: the same page as the other account. Only pages that every account
// may open; from anywhere else to the front page.
function stay(to: string, origin: string): string {
	const at = URL.parse(to, origin)
	const everybodys = /^\/($|post\/[^/]+$|u\/|p\/|about$|for-you$|settings(\/|$))/
	if (at?.origin === origin && at.pathname === '/apps/allow') return at.pathname + at.search
	return at?.origin === origin && everybodys.test(at.pathname) ? at.pathname + (at.pathname === '/' && at.searchParams.has('tab') ? `?tab=${encodeURIComponent(at.searchParams.get('tab')!)}` : '') : '/'
}

export const actions = {
	save: (event) => rename(event, '/settings/account?saved'),
	switch: async ({ request, fetch, cookies, url }) => {
		const form = await request.formData()
		const id = String(form.get('id') ?? '')
		const f = fetcher({ fetch, url, cookies })
		const token = await tokenForId(f, id)
		if (token) relaySetCookies(cookies, await setActiveSession(f, token))
		const after = takeAfter(cookies)
		throw redirect(303, after ?? (form.has('to') ? stay(String(form.get('to')), url.origin) : '/settings/account'))
	},

	// M2: switch to another registered account FIRST, then revoke the old active
	// token — so revoke never hits its arbitrary validSessions[0] auto-promote.
	logoutOne: async ({ fetch, cookies, url }) => {
		const f = fetcher({ fetch, url, cookies })
		const [sessions, activeId] = await Promise.all([listDeviceSessions(f), getActiveAuthUserId(f)])
		const active = sessions.find((s) => s.user.id === activeId)
		if (!active) throw redirect(303, '/settings/account') // no identifiable active session → bail, don't switch-without-revoke (P4)
		const next = sessions.find((s) => s.user.id !== activeId && !s.user.isAnonymous)
		if (next) {
			relaySetCookies(cookies, await setActiveSession(f, next.session.token))
			// re-wrap f with the NEW cookies so revoke runs as `next`, with `active`
			// no longer the active session
			const f2 = fetcher({ fetch, url, cookies })
			relaySetCookies(cookies, await revokeSession(f2, active.session.token))
			throw redirect(303, '/settings/account')
		}
		// No other registered account: signOut (revoke-ALL) — NOT revoke(active),
		// which would auto-promote a lingering guest to active (R1). Clears
		// everything incl. the guest → signed-out.
		await signOutAll({ fetch, cookies, url })
		throw redirect(303, '/')
	},
} satisfies Actions
