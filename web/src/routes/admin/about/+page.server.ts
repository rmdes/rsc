import { fail } from '@sveltejs/kit'
import { defaultAbout } from '#lib/about.ts'
import { getAbout, saveAbout } from '#lib/api.ts'
import { fetcher } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = async (event) => {
	const { site } = await event.parent()
	const text = await getAbout(fetcher(event))
	return { text: text ?? defaultAbout(site), own: text !== null }
}

export const actions = {
	default: async (event) => {
		const form = await event.request.formData()
		const text = String(form.get('content') ?? '')
		// RSC's text, sent back as it was, is not stored: it goes on following the site's description.
		const unchanged = form.get('verb') === 'reset' || text === form.get('start')
		try {
			await saveAbout(fetcher(event), unchanged ? '' : text)
			return { saved: true }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'could not save', text })
		}
	}
} satisfies Actions
