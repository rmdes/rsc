import { redirect } from '@sveltejs/kit'
import { getMyAnswers, getResponseSettings } from '#lib/api.ts'
import { liftBlock, onAnswer, saveMode } from '#lib/server/networks.ts'
import { loadResponses, makeResponseActions, placeOf, saveSettings } from '#lib/server/response-actions.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

const BASE = '/me/webmentions'

export const load: PageServerLoad = async (event) => {
	if (!hasSession(event.cookies)) throw redirect(303, '/login')
	const { me } = await event.parent()
	if (!me) throw redirect(303, '/login')
	if (me.isAnonymous) return { own: null } // core refuses guests too
	const at = { ...placeOf(event.url), q: undefined } // the search is the admin's
	const f = fetcher(event)
	// Core says nothing of the networks to somebody who waits for approval.
	const [list, settings, there] = await Promise.all([loadResponses(event, BASE, at), getResponseSettings(f), me.isWaiting ? null : getMyAnswers(f).catch(() => 'failed' as const)])
	const failed = there === 'failed'
	// From `me`, not from connections(): that sends the key which opens the member's accounts.
	const has = there && !failed && (me.networks?.length || there.mode !== 'show' || there.waiting.length || there.shown.length || there.removed.length || there.blocked.length)
	return { own: { at, list, settings, there: has ? there : null, thereFailed: failed } } // null: the member has nothing to do with them
}

export const actions = {
	...makeResponseActions(BASE),
	mode: async (event) => saveSettings(event, BASE, { mode: String((await event.request.formData()).get('mode') ?? '') }),
	modeThere: saveMode,
	answer: onAnswer,
	lift: liftBlock(false)
} satisfies Actions
