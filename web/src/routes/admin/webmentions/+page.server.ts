import { fail } from '@sveltejs/kit'
import { getAdminResponseSettings, listHiddenFar } from '#lib/api.ts'
import { onFar } from '#lib/server/far.ts'
import { fetcher } from '#lib/server/session.ts'
import { loadResponses, makeResponseActions, placeOf, saveSettings } from '#lib/server/response-actions.ts'
import type { ResponsesAnswer } from '#lib/responses.ts'
import type { Actions, PageServerLoad } from './$types'

const BASE = '/admin/webmentions'

export const load: PageServerLoad = async (event) => {
	const at = placeOf(event.url)
	const [list, settings, far] = await Promise.all([loadResponses(event, BASE, at), getAdminResponseSettings(fetcher(event)), listHiddenFar(fetcher(event)).catch(() => [])])
	return { at, list, settings, far }
}

export const actions = {
	...makeResponseActions(BASE),
	far: onFar,
	settings: async (event) => {
		const form = await event.request.formData()
		const defaultMode = form.get('defaultMode')
		// An unticked box sends nothing, so the other field tells that the form was whole.
		if (typeof defaultMode !== 'string') return fail<ResponsesAnswer>(400, { at: 'mode', error: 'Nothing was saved. Load the page again.' })
		return saveSettings(event, BASE, { on: form.has('on'), defaultMode })
	}
} satisfies Actions
