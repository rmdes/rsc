import type { PageServerLoad, Actions } from './$types'
import { fail, isRedirect } from '@sveltejs/kit'
import { getFollowing, addFollow, removeFollow, getOwnerFollowing, unsubscribeSource, importOpmlV2, findFeedAgain } from '#lib/api.ts'
import { getLogicalRiverOrEmpty } from '#lib/logical-api.ts'
import type { FollowRow, OwnerFollowingView, PublicFollowingEntry } from '#lib/types.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { leaveOldName } from '#lib/server/moved.ts'
import { authedFetch, cookieHeader, ensureSessionFetch } from '#lib/server/session.ts'
import { readPicked, subscribePicked } from '#lib/server/subscribe-picked.ts'

// The owner's own projection: the only one that can carry a pending source.
// One command id per rendered unsubscribe form, so a no-JS retry replays it.
const ownerRows = (v: OwnerFollowingView): FollowRow[] => [
	...v.localFollows.map((l) => ({ kind: 'local' as const, id: l.id, handle: l.handle, displayName: l.displayName })),
	...v.sourceSubscriptions.map((s) => ({
		kind: 'source' as const,
		sourceId: s.sourceId,
		url: s.url,
		label: s.url,
		pending: s.subscriptionState !== 'active',
		commandId: crypto.randomUUID(),
		...(s.problem && { problem: s.problem })
	}))
]

// What a visitor sees: core filters this projection to active + allowed, so a
// pending source is unreachable here, not merely hidden.
const publicRows = (entries: PublicFollowingEntry[]): FollowRow[] =>
	entries.map((e) =>
		e.kind === 'local'
			? { kind: 'local', id: e.id, handle: e.handle, displayName: e.displayName }
			: { kind: 'source', sourceId: e.sourceId, url: e.url, label: e.displayName || e.url, pending: false, commandId: '' }
	)

export const load: PageServerLoad = async ({ fetch, params, url, parent, cookies }) => {
	const handle = params.handle.toLowerCase() // handles are stored lowercase; a mixed-case URL must not demote the owner to visitor mode
	const before = url.searchParams.get('before') ?? undefined
	const isFirstPage = !before
	const { me } = await parent()
	const isOwner = me?.user.handle === handle
	// Core hides someone waiting for approval from everybody but themselves.
	const f = isOwner ? authedFetch(fetch, url.origin, cookieHeader(cookies)) : fetch
	try {
		await leaveOldName(fetch, handle, `/following${url.search}`)
		// The follows list is fetched in parallel with the river.
		const followingP = getFollowing(f, handle)
		// Cold-pod hazard: a throw in the awaits below leaves this rejection
		// unhandled and kills the process (see the home load).
		followingP.catch(() => {})
		const { entries: timeline, nextCursor } = await getLogicalRiverOrEmpty(f, { before, followedBy: handle })
		const following = await followingP
		const page = { handle, isOwner, timeline: enrichEntries(timeline), nextCursor, isFirstPage }
		// Core serves /users/:handle/follows with the public projection — same
		// path, same in-flight call, different shape depending on ownership.
		const rows = isOwner
			? ownerRows(await getOwnerFollowing(f))
			: publicRows(following as unknown as PublicFollowingEntry[])
		return {
			...page,
			following: [],
			rows,
			commandIds: { subscribe: crypto.randomUUID(), import: crypto.randomUUID() }
		}
	} catch (e) {
		if (isRedirect(e)) throw e
		return { handle, isOwner, timeline: [], nextCursor: null, isFirstPage, following: [], coreDown: true }
	}
}

export const actions = {
	follow: async (event) => {
		const target = String((await event.request.formData()).get('target') ?? '').trim().toLowerCase()
		if (!target) return fail(400, { error: 'target handle is required' })
		try {
			const f = await ensureSessionFetch(event)
			await addFollow(f, target)
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'follow failed' })
		}
		return { ok: true }
	},
	unfollow: async (event) => {
		const target = String((await event.request.formData()).get('target') ?? '').trim().toLowerCase()
		try {
			const f = await ensureSessionFetch(event)
			await removeFollow(f, target)
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'unfollow failed' })
		}
		return { ok: true }
	},
	// v2-only: the markup that renders this form exists only while the flag is
	// on, and it always carries its own command id — no capability probe needed.
	unsubscribe: async (event) => {
		const form = await event.request.formData()
		const sourceId = String(form.get('sourceId') ?? '').trim()
		if (!sourceId) return fail(400, { error: 'sourceId is required' })
		try {
			const f = authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
			await unsubscribeSource(f, sourceId, String(form.get('commandId') ?? '') || crypto.randomUUID())
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'unsubscribe failed' })
		}
		return { ok: true }
	},
	// "Find the feed again" on a feed that brings nothing.
	find: async (event) => {
		const sourceId = String((await event.request.formData()).get('sourceId') ?? '')
		try {
			const answer = await findFeedAgain(authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies)), sourceId)
			return answer ? fail(422, { sourceId, answer }) : { sourceId, works: true }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'find failed' })
		}
	},
	// Another feed in its place: the new one first, so a failure leaves the old one.
	replace: async (event) => {
		const form = await event.request.formData()
		const sourceId = String(form.get('sourceId') ?? '')
		const { urls, commandId, typed } = readPicked(form)
		if (!sourceId || urls.length === 0) return fail(400, { error: 'Tick at least one feed.' })
		const f = authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
		const outcomes = await subscribePicked(f, urls, commandId)
		// Not if the new one waits for review, or if one of them is the old feed itself.
		if (outcomes.some((o) => !o.error && !o.pending) && !urls.includes(typed) && !outcomes.some((o) => o.sourceId === sourceId)) {
			try {
				await unsubscribeSource(f, sourceId, `${commandId.slice(0, 100)}:old`)
			} catch (err) {
				return fail(400, { outcomes, error: `The old feed is still there: ${err instanceof Error ? err.message : 'unsubscribe failed'}` })
			}
		}
		return outcomes.some((o) => o.error) ? fail(400, { outcomes }) : { outcomes }
	},
	import: async (event) => {
		const form = await event.request.formData()
		const file = form.get('opml')
		if (!(file instanceof File)) return fail(400, { error: 'choose an OPML file' })
		try {
			// no mint: OPML import is registered-only; a sessionless POST gets core's 401/403
			const f = authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
			const opml = await file.text()
			// The load's coreDown catch can drop `commandIds` from the rendered form
			// (a core blip mid-load); mint one here (mirrors unsubscribe above) when
			// the form carries none.
			const result = await importOpmlV2(f, opml, String(form.get('commandId') ?? '') || crypto.randomUUID())
			return { ok: true, result }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'import failed' })
		}
	}
} satisfies Actions
