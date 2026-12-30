import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { base } from '#lib/server/session.ts'

// Who RSC is, for Bluesky: this address is its client id. Core has the key it proves it with.
export const GET: RequestHandler = async ({ fetch }) => {
	const res = await fetch(`${base()}/bluesky-client.json`).catch(() => null)
	if (!res?.ok) return new Response(null, { status: res?.status === 404 ? 404 : 503 })
	return json(await res.json(), { headers: { 'cache-control': 'public, max-age=3600' } })
}
