import { redirect } from '@sveltejs/kit'
import type { RequestHandler } from './$types'

// Where the bookmark in people's browsers leads (lib/link.ts, before 2027).
export const GET: RequestHandler = ({ url }) => {
	const to = url.searchParams.get('to')
	redirect(303, `/new?type=reply${to ? `&to=${encodeURIComponent(to)}` : ''}`)
}
