import type { PageServerLoad, Actions } from './$types'
import { isHttpError, isRedirect } from '@sveltejs/kit'
import { getChannels, getFollowing } from '#lib/api.ts'
import { followActions } from '#lib/server/follow-actions.ts'
import { openProfile, ownerRows, publicRows } from '#lib/server/profile.ts'

// The feeds a member subscribes to. For others sorted by the channels on the profile, for the member by all of them.
export const load: PageServerLoad = async (event) => {
	try {
		const { top, f, authed, mine } = await openProfile(event, 'feeds')
		const q = event.url.searchParams
		if (top.isOwner) {
			const sorted = top.isMember ? await getChannels(authed) : null
			const select = q.get('select')
			return {
				handle: top.handle, top, feeds: ownerRows(mine!, sorted).feeds, sorted, shared: [],
				chosen: sorted?.channels.find((c) => c.id === q.get('channel'))?.id ?? null,
				select: sorted && select ? (select === 'all' ? ('all' as const) : ('some' as const)) : null,
				commandIds: { subscribe: crypto.randomUUID(), import: crypto.randomUUID() }
			}
		}
		const { following, channels } = await getFollowing(f, top.handle)
		return { handle: top.handle, top, feeds: publicRows(following).feeds, shared: channels }
	} catch (e) {
		if (isRedirect(e) || isHttpError(e)) throw e
		event.locals.down = true
		return { handle: event.params.handle, feeds: [], shared: [], coreDown: true }
	}
}

export const actions = followActions satisfies Actions
