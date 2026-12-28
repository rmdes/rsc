import { error, redirect } from '@sveltejs/kit'
import { authedFetch, base, cookieHeader } from '#lib/server/session.ts'
import type { PageServerLoad } from './$types'

// The old source page: its links live on in bookmarks and the run history.
export const load: PageServerLoad = async ({ fetch, params, url, cookies }) => {
	const id = encodeURIComponent(params.sourceId)
	const res = await authedFetch(fetch, url.origin, cookieHeader(cookies))(`${base()}/admin/sources/${id}`)
	if (!res.ok) throw error(404, 'Not found')
	const { group } = (await res.json()) as { group: string }
	throw redirect(307, `/admin/${group === 'feed' ? 'feeds' : 'instances'}?open=${id}`)
}
