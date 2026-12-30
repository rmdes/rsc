import { error } from '@sveltejs/kit'
import { getReview } from '#lib/api.ts'
import { authedFetch, cookieHeader } from '#lib/server/session.ts'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async ({ parent, fetch, url, cookies, setHeaders }) => {
	const { me } = await parent()
	if (!me?.isAdmin) throw error(404, 'Not found') // admin-only; hide existence
	// Back must not bring up an old form: core would replay its command and say "Done".
	setHeaders({ 'cache-control': 'no-store' })
	// Only a number in the menu: without it the admin pages still work.
	const waiting = await getReview(authedFetch(fetch, url.origin, cookieHeader(cookies)), { count: true }).then((r) => r.total).catch(() => 0)
	return { waiting }
}
