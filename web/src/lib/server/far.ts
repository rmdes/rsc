import { fail, type RequestEvent } from '@sveltejs/kit'
import { hideFarAnswer } from '#lib/api.ts'
import { fetcher } from './session.ts'

// Hides or shows an answer from a connected site (FarActions.svelte); core asks for an admin.
export async function onFar(event: RequestEvent) {
	const form = await event.request.formData(), address = String(form.get('address') ?? ''), what = form.get('do')
	if (!address || (what !== 'hide' && what !== 'show')) return fail(400, { error: 'Nothing was done. Press the button again.' })
	try {
		await hideFarAnswer(fetcher(event), address, what === 'hide')
	} catch (err) {
		const { status } = err as { status?: number }
		return fail(status ?? 502, { error: status === 404 ? 'That answer is gone.' : "Can't do that right now. Try again shortly." })
	}
}
