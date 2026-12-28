import { authedFetch, cookieHeader } from '#lib/server/session.ts'
import { getAdminOverview } from '#lib/api.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ fetch, url, cookies }) => {
	const f = authedFetch(fetch, url.origin, cookieHeader(cookies))
	return { overview: await getAdminOverview(f) }
}
