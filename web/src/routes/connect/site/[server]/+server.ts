import type { RequestHandler } from './$types'
import { comeBack } from '#lib/server/networks.ts'

// As for Mastodon: each login server has a way back of its own. The site also says its name (`iss`), which core compares.
export const GET: RequestHandler = (event) => {
	const { params, url } = event
	const of = (name: string) => url.searchParams.get(name) ?? undefined
	return comeBack(event, 'site', (state) => (state === of('state') ? { server: params.server, state, returned: state, code: of('code'), iss: of('iss') } : null))
}
