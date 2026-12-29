import type { LayoutServerLoad } from './$types'
import { getMe, getInstanceConfig } from '#lib/api.ts'
import { authedFetch, cookieHeader, hasSession } from '#lib/server/session.ts'
import { resolveTab, mergeTabCopy } from '#lib/tabs.ts'
import type { Site } from '#lib/types.ts'
import { DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'

const DEFAULT_SITE_DESCRIPTION = 'A social timeline built on open feeds, where people who post here and people who post from their own site are equal citizens.'

export const load: LayoutServerLoad = async ({ fetch, cookies, url, depends }) => {
	depends('app:me') // the number at "for you" goes as soon as that page is seen
	const cfg = await getInstanceConfig(fetch)
	const { labels: tabLabels, subtitles: tabSubtitles } = mergeTabCopy({ labels: cfg.tabLabels, subtitles: cfg.tabSubtitles })
	const mailEnabled = cfg.mailEnabled
	const tab = (me: Parameters<typeof resolveTab>[1]) => resolveTab(url.searchParams.get('tab'), me)
	const subscribeCommandId = (me: { isAnonymous: boolean } | null) =>
		url.pathname === '/' && me && !me.isAnonymous ? crypto.randomUUID() : undefined
	// Courtesy only — core enforces both switches (admin settings).
	const mustLogInToPost = (me: { isAnonymous: boolean } | null) => !cfg.guestPosting && (!me || me.isAnonymous)
	const site: Site = { name: cfg.site.name ?? DEFAULT_SITE_NAME, description: cfg.site.description ?? DEFAULT_SITE_DESCRIPTION, imageUrl: cfg.site.imageUrl }
	const commonExtras = { mailEnabled, registrationOpen: cfg.registrationOpen, tabLabels, tabSubtitles, site }
	if (!hasSession(cookies)) return { me: null, ...commonExtras, mustLogInToPost: mustLogInToPost(null), tab: tab(null), subscribeCommandId: subscribeCommandId(null) }
	try {
		const me = await getMe(authedFetch(fetch, url.origin, cookieHeader(cookies)))
		return { me, ...commonExtras, mustLogInToPost: mustLogInToPost(me), tab: tab(me), subscribeCommandId: subscribeCommandId(me) }
	} catch {
		return { me: null, ...commonExtras, mustLogInToPost: mustLogInToPost(null), tab: tab(null), subscribeCommandId: subscribeCommandId(null) }
	}
}
