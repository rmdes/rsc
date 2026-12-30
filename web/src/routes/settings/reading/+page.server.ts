import { fail, redirect } from '@sveltejs/kit'
import { setLinkCardsShown } from '#lib/api.ts'
import { fetcher } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ parent, url }) => {
	const { me } = await parent()
	if (!me || me.isAnonymous) throw redirect(303, me ? '/settings' : '/login')
	return { linkCards: me.linkCards !== false, saved: url.searchParams.has('saved') }
}

export const actions = {
	default: async (event) => {
		const form = await event.request.formData()
		// An unchecked box submits nothing: the mark tells it from a form without the box.
		if (!form.has('switches')) return fail(400, { error: 'Nothing was changed.' })
		try {
			await setLinkCardsShown(fetcher(event), form.has('linkCards'))
		} catch (err) {
			const { status, message } = err as Error & { status?: number }
			return fail(status ?? 500, { error: status ? message : 'The server could not be reached. Try again in a moment.' })
		}
		throw redirect(303, '/settings/reading?saved')
	}
} satisfies Actions
