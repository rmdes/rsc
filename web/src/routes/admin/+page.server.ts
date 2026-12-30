import { fetcher } from '#lib/server/session.ts'
import { getAdminOverview } from '#lib/api.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ fetch, url, cookies }) => {
	const f = fetcher({ fetch, url, cookies })
	return { overview: await getAdminOverview(f) }
}
