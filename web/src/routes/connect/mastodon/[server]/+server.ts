import type { RequestHandler } from './$types'
import { comeBack } from '#lib/server/networks.ts'

// Each server has a way back of its own: one cannot collect the code of another. A link from
// somebody else has a state that this browser did not begin with.
export const GET: RequestHandler = (event) => {
	const { params, url } = event
	const returned = url.searchParams.get('state')
	return comeBack(event, 'mastodon', (state) => (state === returned ? { server: params.server, state, returned, code: url.searchParams.get('code') ?? undefined } : null))
}
