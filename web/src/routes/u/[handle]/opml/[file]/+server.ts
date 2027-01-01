import type { RequestHandler } from './$types'
import { base } from '#lib/server/session.ts'

// The OPML feed of a channel. Whoever has the address may read it, so no cookie goes along.
export const GET: RequestHandler = async ({ params, fetch }) => {
	const upstream = await fetch(`${base()}/users/${encodeURIComponent(params.handle)}/opml/${encodeURIComponent(params.file)}`)
	return new Response(upstream.body, { status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') ?? 'text/xml; charset=utf-8', 'x-robots-tag': 'noindex' } })
}
