import type { PageServerLoad } from './$types'
import { error } from '@sveltejs/kit'
import { cut } from '@rsc/render/src/card-text.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { defaultAbout } from '#lib/about.ts'
import { getAbout } from '#lib/api.ts'
import { renderPostHtml } from '#lib/server/render.ts'

export const load: PageServerLoad = async ({ fetch, parent }) => {
	const { site } = await parent()
	const text = (await getAbout(fetch).catch(() => error(503, "Can't load this page right now — try again shortly."))) ?? defaultAbout(site)
	const contentHtml = renderPostHtml({ content: text, source: 'local' })
	return { contentHtml, meta: { title: `About ${site.name}`, description: cut(plaintext(contentHtml), 200) } }
}
