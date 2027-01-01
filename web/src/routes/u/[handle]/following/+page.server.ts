import type { PageServerLoad, Actions } from './$types'
import { isHttpError, isRedirect } from '@sveltejs/kit'
import { getChannels, getFollowing, getTags } from '#lib/api.ts'
import { followActions } from '#lib/server/follow-actions.ts'
import { openProfile, ownerRows, publicRows } from '#lib/server/profile.ts'

// The people a member follows. For the member also the tags, which nobody else may know.
export const load: PageServerLoad = async (event) => {
	try {
		const { top, f, authed, mine } = await openProfile(event, 'following')
		if (top.isOwner) {
			const [sorted, tags] = top.isMember ? await Promise.all([getChannels(authed), getTags(authed).catch(() => [])]) : [null, []]
			return { handle: top.handle, top, people: ownerRows(mine!, sorted).people, sorted, tags }
		}
		const people = publicRows((await getFollowing(f, top.handle)).following).people
		// What the visitor follows already: a handle, or the address of a feed and its id.
		return { handle: top.handle, top, people, follows: { handles: mine?.localFollows.map((l) => l.handle) ?? [], feeds: mine?.sourceSubscriptions.map((s) => s.sourceId) ?? [] } }
	} catch (e) {
		if (isRedirect(e) || isHttpError(e)) throw e
		event.locals.down = true
		return { handle: event.params.handle, people: [], coreDown: true }
	}
}

export const actions = followActions satisfies Actions
