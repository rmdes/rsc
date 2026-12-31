import { read } from '$app/server'
import orange from '#lib/assets/app-icon.png'
import { AWAY, versionOf, type SiteConfig } from '#lib/server/app-icon.ts'
import { base } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ fetch, url }) => {
	const config = await fetch(`${base()}/instance/config`).catch(() => null)
	if (!config?.ok) return AWAY()
	const at = ((await config.json()) as SiteConfig).site?.icon ?? null
	const from = at ? await fetch(`${base()}/site-icon`).catch(() => null) : read(orange)
	if (!from?.ok) return AWAY()
	const current = url.searchParams.get('v') === versionOf(at)
	return new Response(from.body, { headers: { 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': current ? 'public, max-age=31536000, immutable' : 'no-cache' } })
}
