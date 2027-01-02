import { redirect } from '@sveltejs/kit'
import { getResponseSettings } from '#lib/api.ts'
import { fetcher } from '#lib/server/session.ts'
import { loadResponses, makeResponseActions, placeOf, saveSettings } from '#lib/server/response-actions.ts'
import { hasSession } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

const BASE = '/me/webmentions'

export const load: PageServerLoad = async (event) => {
	if (!hasSession(event.cookies)) throw redirect(303, '/login')
	const { me } = await event.parent()
	if (!me) throw redirect(303, '/login')
	if (me.isAnonymous) return { own: null } // core refuses guests too
	const at = { ...placeOf(event.url), q: undefined } // the search is the admin's
	const [list, settings] = await Promise.all([loadResponses(event, BASE, at), getResponseSettings(fetcher(event))])
	return { own: { at, list, settings } }
}

export const actions = {
	...makeResponseActions(BASE),
	mode: async (event) => saveSettings(event, BASE, { mode: String((await event.request.formData()).get('mode') ?? '') })
} satisfies Actions
