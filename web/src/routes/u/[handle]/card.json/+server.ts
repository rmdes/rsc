import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { cut } from '@rsc/render/src/card-text.ts'
import { getMe, getOwnerFollowing } from '#lib/api.ts'
import { isWeb } from '#lib/link.ts'
import type { PersonCard } from '#lib/person-card.ts'
import { authedFetch, base, cookieHeader, hasSession } from '#lib/server/session.ts'
import type { OwnProfile } from '#lib/types.ts'

const headers = { 'cache-control': 'private, no-store' }

// What the card on a member's name shows. The profile is asked for without cookies: core
// answers 404 for someone who is not public, themselves included.
export const GET: RequestHandler = async ({ params, fetch, cookies, url }) => {
	const asked = params.handle.toLowerCase() // as core stores handles

	// null: no button, for yourself, guests, visitors, and when core cannot say.
	async function following(): Promise<boolean | null> {
		if (!hasSession(cookies)) return null
		const authed = authedFetch(fetch, url.origin, cookieHeader(cookies))
		const me = await getMe(authed)
		if (!me || me.isAnonymous || me.user.handle === asked) return null
		return (await getOwnerFollowing(authed)).localFollows.some((l) => l.handle === asked)
	}

	try {
		const [res, follows] = await Promise.all([
			fetch(`${base()}/users/${encodeURIComponent(asked)}/profile`, { credentials: 'omit' }),
			following().catch(() => null)
		])
		if (res.status === 404) return json({ error: 'No such user' }, { status: 404, headers })
		if (!res.ok) throw new Error(`profile ${res.status}`)
		const { handle, displayName, profile } = (await res.json()) as { handle: string; displayName: string; profile: OwnProfile }
		const links = profile.links.filter((l) => isWeb(l.url))
		const link = links.find((l) => l.verified) ?? links[0]
		const card: PersonCard = {
			handle,
			displayName,
			avatar: profile.avatar,
			bio: cut(profile.bio.replace(/\s+/g, ' ').trim(), 150),
			link: link?.url ?? null,
			verified: link?.verified ?? false,
			place: profile.place,
			following: follows
		}
		return json(card, { headers })
	} catch {
		return json({ error: "Can't load this right now." }, { status: 503, headers })
	}
}
