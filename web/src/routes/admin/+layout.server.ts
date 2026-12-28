import { error } from '@sveltejs/kit'
import { getReview } from '$lib/api'
import { authedFetch, cookieHeader } from '$lib/server/session'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async ({ parent, fetch, url, cookies }) => {
	const { me } = await parent()
	if (!me?.isAdmin) throw error(404, 'Not found') // admin-only; hide existence
	// Only a number in the menu: without it the admin pages still work.
	const waiting = await getReview(authedFetch(fetch, url.origin, cookieHeader(cookies)), { limit: 1 }).then((r) => r.total).catch(() => 0)
	return { waiting }
}
