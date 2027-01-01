import { error, redirect, type RequestEvent } from '@sveltejs/kit'
import { getHandleStats, getOwnProfile, getOwnerFollowing } from '#lib/api.ts'
import type { Channels } from '#lib/channels.ts'
import type { FollowRow, OwnerFollowingView, PublicFollowingEntry } from '#lib/types.ts'
import { leaveOldName } from './moved.ts'
import { fetcher } from './session.ts'

type Event = Pick<RequestEvent, 'fetch' | 'params' | 'url' | 'cookies'> & { parent: () => Promise<{ me?: { user: { handle: string }; isAnonymous: boolean } | null }> }

// The top of a member's pages under their name: Following, Feeds and Channels. ownerOnly: nobody else has that page.
export async function openProfile({ fetch, params, url, cookies, parent }: Event, rest: string, ownerOnly = false) {
	const handle = (params.handle ?? '').toLowerCase() // as core stores handles
	const { me } = await parent(), isOwner = me?.user.handle === handle, isMember = !!me && !me.isAnonymous
	await leaveOldName(fetch, handle, `/${rest}${url.search}`)
	if (ownerOnly && !(isOwner && isMember)) redirect(303, `/u/${encodeURIComponent(handle)}`)
	const authed = me ? fetcher({ fetch, url, cookies }) : fetch
	const f = isOwner ? authed : fetch // core hides someone waiting for approval from everybody but themselves
	const [stats, mine, picture] = await Promise.all([getHandleStats(f, handle), me ? getOwnerFollowing(authed) : null, isOwner && isMember ? getOwnProfile(authed).then((p) => p.picture, () => null) : null])
	if (stats === null || stats.kind !== 'local') error(404, 'No such user')
	const top = { handle, displayName: stats.displayName ?? null, isOwner, isMember, picture, stats, following: isMember && !isOwner && mine ? mine.localFollows.some((l) => l.handle === handle) : null }
	return { top, f, authed, mine }
}
export type ProfileTop = Awaited<ReturnType<typeof openProfile>>['top']

// The owner's own list: the only one that can carry a feed that waits for review.
// One command id for each form, so a retry without JavaScript replays it.
const sourceRow = (s: OwnerFollowingView['sourceSubscriptions'][number]): FollowRow & { kind: 'source' } => ({
	kind: 'source', sourceId: s.sourceId, url: s.url, label: s.name ?? s.url, logo: s.logo, pending: s.subscriptionState !== 'active', commandId: crypto.randomUUID(), ...(s.problem && { problem: s.problem })
})
// People and feeds apart. Without channels (a guest has none) every feed is a feed.
export function ownerRows(v: OwnerFollowingView, sorted: Channels | null): { people: FollowRow[]; feeds: (FollowRow & { kind: 'source' })[] } {
	const persons = new Set(sorted?.follows.filter((f) => f.kind === 'feed' && f.isPerson).map((f) => f.ref)), rows = v.sourceSubscriptions.map(sourceRow)
	return { people: [...v.localFollows, ...rows.filter((r) => persons.has(r.sourceId))], feeds: rows.filter((r) => !persons.has(r.sourceId)) }
}
// What others see: core leaves out what waits or is blocked.
export function publicRows(entries: PublicFollowingEntry[]): { people: FollowRow[]; feeds: (FollowRow & { kind: 'source' })[] } {
	const rows = entries.map((e): FollowRow => (e.kind === 'local' ? e : { kind: 'source', sourceId: e.sourceId, url: e.url, label: e.displayName, logo: e.logo, pending: false, commandId: '' }))
	const isPerson = (i: number) => { const e = entries[i]; return e.kind === 'local' || !!e.isPerson }
	return { people: rows.filter((_, i) => isPerson(i)), feeds: rows.filter((r, i): r is FollowRow & { kind: 'source' } => !isPerson(i) && r.kind === 'source') }
}
