import { DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'
import { GROUNDS, readLook } from '#lib/look.ts'
import { AWAY, iconPath, type SiteConfig } from '#lib/server/app-icon.ts'
import { base } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

// What a phone needs to install RSC. Asked of core directly: getInstanceConfig gives defaults while core is down, and an
// installed app would take those for the site's new name and icon.
export const GET: RequestHandler = async ({ fetch }) => {
	const res = await fetch(`${base()}/instance/config`).catch(() => null)
	if (!res?.ok) return AWAY()
	const { site, palette } = (await res.json()) as SiteConfig
	const name = site?.name || DEFAULT_SITE_NAME
	const ground = GROUNDS[readLook(undefined, palette).palette][0]
	const src = iconPath(site?.icon ?? null)
	return new Response(JSON.stringify({
		id: '/', start_url: '/', scope: '/', // never change: phones know the app by them
		name, short_name: name, ...(site?.description && { description: site.description }),
		display: 'standalone', background_color: ground, theme_color: ground,
		icons: ['192x192', '512x512'].flatMap((sizes) => ['any', 'maskable'].map((purpose) => ({ src, sizes, type: 'image/png', purpose }))),
		shortcuts: [{ name: 'New note', url: '/new?type=note' }, { name: 'Bookmark', url: '/new?type=bookmark' }, { name: 'For you', url: '/for-you' }],
		// The service worker takes this POST (service-worker/take.ts). GET /share stays for apps that were installed before.
		share_target: { action: '/share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'pictures', accept: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] }] } }
	}), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' } })
}
