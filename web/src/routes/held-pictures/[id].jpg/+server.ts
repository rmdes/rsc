import type { RequestHandler } from './$types'
import { authedFetch, base, cookieHeader } from '#lib/server/session.ts'

// A picture of a post that waits for approval: core shows it to its author and the admins only.
export const GET: RequestHandler = async ({ params, fetch, url, cookies }) => {
	const res = await authedFetch(fetch, url.origin, cookieHeader(cookies))(`${base()}/me/held-pictures/${encodeURIComponent(params.id)}`)
	return new Response(res.body, {
		status: res.status,
		headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }
	})
}
