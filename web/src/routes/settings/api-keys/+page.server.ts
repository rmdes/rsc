import type { PageServerLoad, Actions } from './$types'
import { redirect } from '@sveltejs/kit'
import { listApiKeys, type ApiKeySummary } from '#lib/api.ts'
import { apiKeyActions } from '#lib/server/api-keys.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import { PERMISSION_OPTIONS } from './permissions.ts'

// Registered-only (spec: self-serve keys are for any REGISTERED user) —
// hasSession alone can't tell: an anonymous guest's session sets the same
// cookie. Mirrors accounts/+page.server.ts's guard() exactly, reusing the
// parent layout's already-fetched /me (isAnonymous) rather than adding new
// session-reading plumbing. Core's own 403 on POST /me/api-keys is the real
// boundary; this is only so a guest never sees the create form.
function guard(me: { isAnonymous?: boolean } | null): asserts me is { isAnonymous?: boolean } {
	if (!me || me.isAnonymous) throw redirect(303, '/')
}

// Explicit OutputData (not the bare `PageServerLoad`), same reasoning as
// accounts/+page.server.ts: the default generic's OutputDataShape wraps the
// return in `T | void`, which the test's direct `out.keys` access can't see
// through.
export const load: PageServerLoad<{ keys: ApiKeySummary[] }> = async ({ fetch, cookies, url, parent }) => {
	if (!hasSession(cookies)) throw redirect(303, '/')
	const { me } = await parent()
	guard(me)
	const f = fetcher({ fetch, url, cookies })
	const keys = await listApiKeys(f)
	return { keys }
}

export const actions = apiKeyActions('user', PERMISSION_OPTIONS, '/settings/api-keys') satisfies Actions
