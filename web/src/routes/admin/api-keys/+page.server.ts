import type { PageServerLoad, Actions } from './$types'
import { listApiKeys, type ApiKeySummary } from '#lib/api.ts'
import { apiKeyActions } from '#lib/server/api-keys.ts'
import { fetcher } from '#lib/server/session.ts'
import { PERMISSION_OPTIONS } from './permissions.ts'

// SvelteKit runs form actions BEFORE any layout load() (including this
// route's own admin/+layout.server.ts isAdmin check) — so, contrary to an
// earlier version of this comment, the layout gate alone does NOT protect
// these actions.
//
// web/src/hooks.server.ts's `handle` gates by WEB URL PATH, not by which
// core route the action later calls — both `create` and `revoke` submit to
// THIS page (`/admin/api-keys?/create` and `/admin/api-keys?/revoke`, same
// pathname, action selected by query string), so the hook covers both
// equally at the web layer. The two DO differ, but only downstream, at
// core:
// - create POSTs on to core's /admin/api-keys, behind
//   `app.use('/admin/*', authed, requireAdmin())` (core/src/api/app.ts).
// - revoke POSTs on to /api/auth/api-key/delete — a different Hono mount
//   the /admin/* wildcard never touches. Its real protection is
//   better-auth's own per-key ownership check (@better-auth/api-key:
//   apiKey.referenceId !== session.user.id → 404) — admin status is
//   irrelevant there; any registered user can only ever revoke their own
//   keys.
// Matches the same honest split settings/api-keys/+page.server.ts documents
// for its own guard() (SvelteKit-layer = UX/defense-in-depth, core = the
// real security boundary).

// Explicit OutputData, same reasoning as settings/api-keys/+page.server.ts:
// the default generic's OutputDataShape wraps the return in `T | void`,
// which a test's direct `out.keys` access can't see through.
export const load: PageServerLoad<{ keys: ApiKeySummary[] }> = async ({ fetch, cookies, url }) => {
	const f = fetcher({ fetch, url, cookies })
	const keys = await listApiKeys(f, 'admin')
	return { keys }
}

export const actions = apiKeyActions('admin', PERMISSION_OPTIONS, '/admin/api-keys') satisfies Actions
