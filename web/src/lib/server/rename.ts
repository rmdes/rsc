import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { updateProfile } from '#lib/api.ts'
import { fetcher } from './session.ts'

// The username form: a guest's on /settings, with the display name; a member's on /settings/account.
export async function rename(event: Pick<RequestEvent, 'fetch' | 'url' | 'cookies' | 'request'>, back: string) {
	const form = await event.request.formData()
	const handle = String(form.get('handle') ?? '').trim()
	const displayName = String(form.get('displayName') ?? '').trim()
	const patch: { handle?: string; displayName?: string } = {}
	if (handle) patch.handle = handle
	if (displayName) patch.displayName = displayName
	try {
		await updateProfile(fetcher(event), patch)
	} catch (err) {
		const message = err instanceof Error ? err.message : 'update failed'
		// 409 is a taken handle; any other refusal (reserved name, hourly limit) is the user's to fix.
		const status = (err as { status?: number }).status ?? 500
		// Guests send both names at once, and core does not say which one it refused.
		const field = displayName && status !== 409 ? undefined : 'handle'
		return fail(status === 409 ? 409 : status < 500 ? 400 : 500, { error: message, field, handle, displayName })
	}
	throw redirect(303, back)
}
