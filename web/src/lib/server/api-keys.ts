import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { createApiKey, revokeApiKey } from '#lib/api.ts'
import { fetcher } from './session.ts'

// A clean core rejection in `passthrough` keeps its own status; a 401 means the session
// expired between page load and submit (redirect: there is no form to re-render); anything
// else is a genuine server error. lib/api.ts attaches the status to the thrown error.
function toActionFail(err: unknown, passthrough: number[], fallback: string) {
	const status = err instanceof Error ? (err as { status?: unknown }).status : undefined
	if (status === 401) throw redirect(303, '/')
	const code = typeof status === 'number' && passthrough.includes(status) ? status : 500
	return fail(code, { error: err instanceof Error ? err.message : fallback })
}

// The same actions for a member's own keys and for admin-tier ones: `configId` decides which
// kind is made, and must match the key's own to revoke it (else a 404).
export function apiKeyActions(configId: 'user' | 'admin', options: readonly { formKey: string; resource: string; action: string }[], page: string) {
	return {
		create: async (event: RequestEvent) => {
			const form = await event.request.formData()
			const name = String(form.get('name') ?? '').trim()
			if (!name) return fail(400, { error: 'name is required' })
			const permissions: Record<string, string[]> = {}
			for (const opt of options) {
				if (form.get(opt.formKey)) {
					permissions[opt.resource] = [...(permissions[opt.resource] ?? []), opt.action]
				}
			}
			if (Object.keys(permissions).length === 0) return fail(400, { error: 'select at least one permission' })
			try {
				const created = await createApiKey(fetcher(event), { name, permissions }, configId)
				// The plaintext key lives only in this action's returned `form`, never in
				// `data`, so a page refresh can't show it again.
				return { createdKey: created.key, createdName: created.name }
			} catch (err) {
				return toActionFail(err, [400, 403, 429], 'could not create key')
			}
		},

		revoke: async (event: RequestEvent) => {
			const form = await event.request.formData()
			const id = String(form.get('id') ?? '')
			if (!id) return fail(400, { error: 'missing key id' })
			try {
				await revokeApiKey(fetcher(event), id, configId)
			} catch (err) {
				// 404 (already-revoked/nonexistent key id) is a benign no-op from the
				// user's perspective, not a server error — same split as `create`.
				return toActionFail(err, [404], 'could not revoke key')
			}
			throw redirect(303, page)
		}
	}
}
