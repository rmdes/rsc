import { base } from './session.ts'

// Core is not reachable by browsers or preview bots, so web hands its cards on. No
// cookies: a card shows what an anonymous visitor may see.
export async function passCard(f: typeof fetch, path: string): Promise<Response> {
	const upstream = await f(`${base()}${path}`, { credentials: 'omit' }).catch(() => new Response(null, { status: 503, headers: { 'retry-after': '30' } }))
	const headers = new Headers({ 'x-content-type-options': 'nosniff' })
	for (const h of ['content-type', 'cache-control', 'retry-after']) {
		const v = upstream.headers.get(h)
		if (v) headers.set(h, v)
	}
	return new Response(upstream.body, { status: upstream.status, headers })
}
