import type { LayoutServerLoad } from './$types'
import type { Cookies } from '@sveltejs/kit'
import { getAccounts, getMe, getInstanceConfig } from '#lib/api.ts'
import { iconPath } from '#lib/server/app-icon.ts'
import { copyChoice } from '#lib/server/networks.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import { LOOK_COOKIE, readLook } from '#lib/look.ts'
import { readViews, VIEWS_COOKIE } from '#lib/views.ts'
import { resolveTab, mergeTabCopy } from '#lib/tabs.ts'
import type { Site } from '#lib/types.ts'
import { DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'

const DEFAULT_SITE_DESCRIPTION = 'A social timeline built on open feeds, where people who post here and people who post from their own site are equal citizens.'

// The accounts one click away in the menu. Asked for only when this browser holds more than one.
async function otherAccounts(f: typeof fetch, cookies: Cookies) {
	if (cookies.getAll().filter((c) => c.name.includes('_multi-')).length < 2) return undefined
	const all = await getAccounts(f).catch(() => [])
	return all.filter((a) => !a.active).map(({ id, handle, displayName, avatar }) => ({ id, handle, displayName, avatar }))
}

export const load: LayoutServerLoad = async ({ fetch, cookies, url, depends, locals, request }) => {
	depends('app:me') // the number at "for you" goes as soon as that page is seen
	const cfg = await getInstanceConfig(fetch)
	if (cfg.down) locals.down = true
	locals.viewer = '-'
	const { labels: tabLabels, subtitles: tabSubtitles } = mergeTabCopy({ labels: cfg.tabLabels, subtitles: cfg.tabSubtitles })
	const mailEnabled = cfg.mailEnabled
	const tab = (me: Parameters<typeof resolveTab>[1]) => resolveTab(url.searchParams.get('tab'), me)
	const subscribeCommandId = (me: { isAnonymous: boolean } | null) =>
		url.pathname === '/' && me && !me.isAnonymous ? crypto.randomUUID() : undefined
	// Courtesy only — core enforces both switches (admin settings).
	const mustLogInToPost = (me: { isAnonymous: boolean } | null) => !cfg.guestPosting && (!me || me.isAnonymous)
	const site: Site = { name: cfg.site.name ?? DEFAULT_SITE_NAME, description: cfg.site.description ?? DEFAULT_SITE_DESCRIPTION, imageUrl: cfg.site.imageUrl }
	const look = (locals.look = readLook(cookies.get(LOOK_COOKIE), cfg.palette))
	const commonExtras = { look, views: readViews(cookies.get(VIEWS_COOKIE)), mailEnabled, registrationOpen: cfg.registrationOpen, tabLabels, tabSubtitles, site, appIcon: iconPath(cfg.site.icon) }
	if (!hasSession(cookies)) return { me: null, ...commonExtras, mustLogInToPost: mustLogInToPost(null), tab: tab(null), subscribeCommandId: subscribeCommandId(null) }
	try {
		const f = fetcher({ fetch, url, cookies })
		const [me, accounts, choice] = await Promise.all([getMe(f), otherAccounts(f, cookies), copyChoice({ fetch, url, cookies, request })])
		if (me && !me.isAnonymous) locals.viewer = me.user.id
		const copies = choice && me && !me.isAnonymous && !me.isWaiting ? { ...choice, member: me.user.id } : undefined
		return { me, accounts, copies, ...commonExtras, mustLogInToPost: mustLogInToPost(me), tab: tab(me), subscribeCommandId: subscribeCommandId(me) }
	} catch {
		locals.down = true
		return { me: null, meUnknown: true, ...commonExtras, mustLogInToPost: mustLogInToPost(null), tab: tab(null), subscribeCommandId: subscribeCommandId(null) }
	}
}
