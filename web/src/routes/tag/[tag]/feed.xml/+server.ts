import { base } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

// The feed of a tag, also of only one member's or feed's posts with it.
export const GET: RequestHandler = async ({ fetch, params, url }) => {
	const upstream = await fetch(`${base()}/tag/${encodeURIComponent(params.tag)}/feed.xml${url.search}`)
	return new Response(upstream.body, { status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/rss+xml; charset=utf-8' } })
}
