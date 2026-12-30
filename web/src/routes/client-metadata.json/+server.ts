import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getInstanceConfig } from '#lib/api.ts'
import { DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'

// Who RSC is, for the login server of a member's website: its client_id is this address
// (https://indieauth.spec.indieweb.org/#client-metadata). No redirect_uris: there is one for each
// login server, and those on the same host need no list.
export const GET: RequestHandler = async ({ fetch, url }) => {
	const { site } = await getInstanceConfig(fetch)
	return json(
		{
			client_id: `${url.origin}/client-metadata.json`,
			client_name: site.name ?? DEFAULT_SITE_NAME,
			client_uri: `${url.origin}/`,
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code'],
			response_types: ['code']
		},
		{ headers: { 'cache-control': 'public, max-age=3600' } }
	)
}
