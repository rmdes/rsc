import type { RequestHandler } from './$types'
import { base } from '#lib/server/session.ts'

// Generic catch-all for the phase 2-4 JSON REST routes (spec: "Namespace",
// rev 2 — one forwarder for all of them, since none needs frame
// transformation; the firehose is the one exception and keeps its own
// bespoke proxy at web/src/routes/api/v1/firehose/stream/+server.ts).
// Forwards x-api-key, not cookies — this app's api-key-authed routes never
// accept a session, so there is nothing else to relay.
const proxy: RequestHandler = async ({ request, params, url }) => {
	// Final review Finding 2: no phase 2/3/4 route this proxy is meant to
	// serve lives under an `api/` prefix — but core mounts better-auth at
	// /api/auth/*, so without this guard a request to
	// /api/v1/api/auth/reference reaches core's dev-only openAPI reference
	// one path segment away from the auth proxy's own hard-404 guard
	// (web/src/routes/api/auth/[...path]/+server.ts), which CLAUDE.md calls
	// load-bearing. 404 (not 403), matching that guard's own reasoning.
	// Matched on the RESOLVED path: `..%2fapi%2fauth%2freference` sails past a
	// raw startsWith('api/') and fetch normalizes the `../` away afterwards,
	// landing on the route this guard exists to block. Same shape as the auth
	// proxy's guard — see the note there.
	const target = new URL(`${base()}/${params.path}${url.search}`)
	// M1 (security audit): repeated slashes (e.g. a leading slash in
	// params.path) survive into target.pathname untouched, so the guard
	// below normalizes its own view of the path before matching. What's
	// actually fetched (target.href) is untouched.
	// Decoded as core's router decodes it.
	let normalizedPath = target.pathname.replace(/\/{2,}/g, '/')
	try {
		normalizedPath = decodeURIComponent(normalizedPath)
	} catch {
		return new Response(null, { status: 404 })
	}
	if (normalizedPath.startsWith('/api/')) return new Response(null, { status: 404 })
	// For web's own pages only. Counting costs time, and here anybody could ask, all day long.
	if (/^\/(?:numbers|acts)\/?$/.test(normalizedPath)) return new Response(null, { status: 404 })
	const headers: Record<string, string> = {}
	const apiKey = request.headers.get('x-api-key')
	if (apiKey) headers['x-api-key'] = apiKey
	const ct = request.headers.get('content-type')
	if (ct) headers['content-type'] = ct

	const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
	let upstream: Response
	try {
		upstream = await fetch(target.href, {
			method: request.method,
			headers,
			body: hasBody ? await request.text() : undefined
		})
	} catch {
		return new Response('core unavailable', { status: 503 })
	}
	const out = new Headers()
	for (const name of ['content-type', 'cache-control', 'x-content-type-options']) {
		const value = upstream.headers.get(name)
		if (value) out.set(name, value)
	}
	return new Response(upstream.body, { status: upstream.status, headers: out })
}

export const GET = proxy
export const POST = proxy
export const PATCH = proxy
export const DELETE = proxy
