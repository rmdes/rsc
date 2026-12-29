import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { findPeople } from '#lib/api.ts'
import { authedFetch, cookieHeader, hasSession } from '#lib/server/session.ts'

const headers = { 'cache-control': 'private, no-store' }

// The list behind `@` in the composer.
export const GET: RequestHandler = async ({ fetch, cookies, url }) => {
	if (!hasSession(cookies)) return json([], { headers })
	try {
		const people = await findPeople(authedFetch(fetch, url.origin, cookieHeader(cookies)), url.searchParams.get('q') ?? '', url.searchParams.get('post'))
		return json(people, { headers })
	} catch {
		return json({ error: "Can't load this right now." }, { status: 503, headers })
	}
}
