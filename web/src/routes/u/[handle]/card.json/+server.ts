import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { cut } from '@rsc/render/src/card-text.ts'
import { getMe, getOwnerFollowing, getPersonThere } from '#lib/api.ts'
import { isWeb } from '#lib/link.ts'
import type { PersonCard } from '#lib/person-card.ts'
import { authedFetch, base, cookieHeader, hasSession } from '#lib/server/session.ts'
import type { OwnerFollowingView, OwnProfile } from '#lib/types.ts'

const headers = { 'cache-control': 'private, no-store' }

// A host, perhaps with a port. It becomes a part of the address asked of core: no `..`.
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}(:\d{1,5})?$/
const HANDLE = /^[a-z0-9-]{1,64}$/

type Person = Omit<PersonCard, 'source' | 'following'>

// What the card on a name shows: of a member here, or with ?site=<host> of someone on a
// connected site. The person is asked for without cookies: core answers 404 for someone who
// is not public, themselves included.
export const GET: RequestHandler = async ({ params, fetch, cookies, url }) => {
	const asked = params.handle.toLowerCase() // as core stores handles
	const site = url.searchParams.get('site')?.toLowerCase() ?? null
	const nobody = () => json({ error: 'No such user' }, { status: 404, headers })
	if (site !== null && !(HOST.test(site) && HANDLE.test(asked))) return nobody()

	// null: no button, for yourself, guests, visitors, and when core cannot say.
	async function followed(): Promise<(OwnerFollowingView & { me: string }) | null> {
		if (!hasSession(cookies)) return null
		const authed = authedFetch(fetch, url.origin, cookieHeader(cookies))
		const me = await getMe(authed)
		if (!me || me.isAnonymous || (site === null && me.user.handle === asked)) return null
		return { ...(await getOwnerFollowing(authed)), me: me.user.handle }
	}

	async function here(): Promise<Person | null> {
		const res = await fetch(`${base()}/users/${encodeURIComponent(asked)}/profile`, { credentials: 'omit' })
		if (res.status === 404) return null
		if (!res.ok) throw new Error(`profile ${res.status}`)
		const { handle, displayName, profile } = (await res.json()) as { handle: string; displayName: string; profile: OwnProfile }
		const links = profile.links.filter((l) => isWeb(l.url))
		const link = links.find((l) => l.verified) ?? links[0]
		return {
			handle,
			displayName,
			avatar: profile.avatar,
			bio: cut(profile.bio.replace(/\s+/g, ' ').trim(), 150),
			link: link?.url ?? null,
			verified: link?.verified ?? false,
			place: profile.place,
			site: null,
			profile: `${url.origin}/u/${encodeURIComponent(handle)}`
		}
	}

	try {
		const [found, follows] = await Promise.all([site === null ? here() : getPersonThere(fetch, site, asked), followed().catch(() => null)])
		if (!found) return nobody()
		let source: PersonCard['source'] = null
		// By the person's own handle: `asked` may be one they gave up, or a former one of mine.
		let following = follows && (follows.me === found.handle ? null : follows.localFollows.some((l) => l.handle === found.handle))
		if (found.site !== null) {
			// As core stores the address of a subscription.
			const feedUrl = `${new URL(found.profile).origin}/users/${found.handle}/feed.xml`
			const mine = follows?.sourceSubscriptions.find((s) => s.url === feedUrl)
			source = { feedUrl, sourceId: mine?.sourceId ?? null, pending: !!mine && mine.subscriptionState !== 'active' }
			following = follows && !!mine
		}
		const card: PersonCard = { ...found, source, following }
		return json(card, { headers })
	} catch {
		return json({ error: "Can't load this right now." }, { status: 503, headers })
	}
}
