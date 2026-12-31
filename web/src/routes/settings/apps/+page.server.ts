import type { PageServerLoad, Actions } from './$types'
import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { getApps, listApiKeys, removeApp, type ApiKeySummary } from '#lib/api.ts'
import type { AllowedApp } from '#lib/apps.ts'
import { apiKeyActions } from '#lib/server/api-keys.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import { PERMISSION_OPTIONS } from './permissions.ts'

// Registered-only (spec: self-serve keys are for any REGISTERED user) —
// hasSession alone can't tell: an anonymous guest's session sets the same
// cookie. Mirrors accounts/+page.server.ts's guard() exactly, reusing the
// parent layout's already-fetched /me (isAnonymous) rather than adding new
// session-reading plumbing. Core's own 403 on POST /me/api-keys is the real
// boundary; this is only so a guest never sees the create form.
type Me = { isAnonymous?: boolean; isWaiting?: boolean; user: { handle: string } }
function guard(me: Me | null): asserts me is Me {
	if (!me || me.isAnonymous) throw redirect(303, '/')
}

// Explicit OutputData (not the bare `PageServerLoad`), same reasoning as
// accounts/+page.server.ts: the default generic's OutputDataShape wraps the
// return in `T | void`, which the test's direct `out.keys` access can't see
// through.
export const load: PageServerLoad<{ keys: ApiKeySummary[]; apps: AllowedApp[]; address: string }> = async ({ fetch, cookies, url, parent }) => {
	if (!hasSession(cookies)) throw redirect(303, '/')
	const { me } = await parent()
	guard(me)
	const f = fetcher({ fetch, url, cookies })
	// Core has none for somebody who waits.
	const [keys, apps] = await Promise.all([listApiKeys(f), me.isWaiting ? [] : getApps(f)])
	return { keys, apps, address: `${url.host}/u/${me.user.handle}` }
}

export const actions = {
	...apiKeyActions('user', PERMISSION_OPTIONS, '/settings/apps'),
	remove: async (event: RequestEvent) => {
		try {
			await removeApp(fetcher(event), String((await event.request.formData()).get('id') ?? ''))
		} catch (err) {
			const { status = 503 } = err as { status?: number }
			if (status === 401) redirect(303, '/login')
			// Gone already: that is what was wanted.
			if (status !== 404) return fail(status, { appError: 'That did not work. Try again later.' })
		}
		redirect(303, '/settings/apps')
	}
} satisfies Actions
