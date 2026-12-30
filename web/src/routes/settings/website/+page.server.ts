import type { PageServerLoad, Actions } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { authedFetch, base, cookieHeader, hasSession } from '#lib/server/session.ts'
import { startWebsiteLogin } from '#lib/server/website-login.ts'
import { siteLabel, websiteNote } from '#lib/website-login.ts'

interface Status {
	website: { url: string; addedAt: string; usedAt: string | null } | null
	offer: string | null
}

// Members only; core refuses guests itself (as in settings/api-keys).
export const load: PageServerLoad = async ({ fetch, cookies, url, parent }) => {
	const { me } = await parent()
	if (!hasSession(cookies) || !me || me.isAnonymous) throw redirect(303, '/login')
	const res = await authedFetch(fetch, url.origin, cookieHeader(cookies))(`${base()}/api/auth/website`)
	if (!res.ok) throw redirect(303, '/settings')
	const { website, offer } = (await res.json()) as Status
	const outcome = url.searchParams.get('website')
	return {
		website: website && { ...website, label: siteLabel(website.url) },
		offer: offer && siteLabel(offer),
		added: outcome === 'added' && website !== null,
		note: outcome === 'added' ? null : websiteNote(outcome, url.searchParams.get('site'), true)
	}
}

export const actions = {
	add: async (event) => {
		const website = String((await event.request.formData()).get('website') ?? '').trim()
		const started = await startWebsiteLogin(event, website, true)
		if ('code' in started) {
			if (started.code === 'not-logged-in') throw redirect(303, '/login')
			return fail(started.code === 'too-many' ? 429 : 400, { website, note: websiteNote(started.code, `https://${website.replace(/^https?:\/\//i, '')}`, true) })
		}
		throw redirect(303, started.url, { external: true }) // the member's own site; core allows only https
	},
	remove: async ({ fetch, cookies, url }) => {
		const res = await authedFetch(fetch, url.origin, cookieHeader(cookies))(`${base()}/api/auth/website/remove`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}'
		})
		if (!res.ok) return fail(500, { website: '', note: websiteNote('failed', null, true) })
		throw redirect(303, '/settings/website')
	}
} satisfies Actions
