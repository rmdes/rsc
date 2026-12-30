import type { RequestEvent } from '@sveltejs/kit'
import { base, cookieHeader, relaySetCookies } from './session.ts'

// Asks core where to send the person: their own website's login. Their browser goes there, and
// comes back to /api/auth/website/callback, which the auth proxy serves.
export async function startWebsiteLogin(
	{ fetch, cookies, url, getClientAddress }: Pick<RequestEvent, 'fetch' | 'cookies' | 'url' | 'getClientAddress'>,
	website: string,
	add: boolean
): Promise<{ url: string } | { code: string }> {
	const cookie = cookieHeader(cookies)
	const res = await fetch(`${base()}/api/auth/website/start`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: url.origin, 'x-forwarded-for': getClientAddress(), ...(cookie ? { cookie } : {}) },
		body: JSON.stringify({ website, add })
	})
	const body = (await res.json().catch(() => ({}))) as { url?: string; code?: string }
	// better-auth's own limit answers 429 without a code of ours
	if (!res.ok || !body.url) return { code: res.status === 429 ? 'too-many' : (body.code ?? 'failed') }
	relaySetCookies(cookies, res)
	return { url: body.url }
}
