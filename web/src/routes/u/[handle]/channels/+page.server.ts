import type { PageServerLoad, Actions } from './$types'
import { isHttpError, isRedirect } from '@sveltejs/kit'
import { getChannels } from '#lib/api.ts'
import { followActions } from '#lib/server/follow-actions.ts'
import { openProfile } from '#lib/server/profile.ts'

// A member's channels, for nobody else.
export const load: PageServerLoad = async (event) => {
	try {
		const { top, authed } = await openProfile(event, 'channels', true)
		return { handle: top.handle, top, sorted: await getChannels(authed), origin: event.url.origin }
	} catch (e) {
		if (isRedirect(e) || isHttpError(e)) throw e
		event.locals.down = true
		return { handle: event.params.handle, coreDown: true }
	}
}

export const actions = followActions satisfies Actions
