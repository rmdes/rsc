import type { PageServerLoad, Actions } from './$types'
import { fail, isRedirect, type RequestEvent } from '@sveltejs/kit'
import { getFollowing, addFollow, removeFollow, getOwnerFollowing, unsubscribeSource, importOpmlV2, findFeedAgain, getTags, setTag, getChannels, addChannel, renameChannel, deleteChannel, orderChannels, setChannels } from '#lib/api.ts'
import { getLogicalRiverOrEmpty } from '#lib/logical-api.ts'
import type { FollowRow, OwnerFollowingView, PublicFollowingEntry } from '#lib/types.ts'
import { withNumbers } from '#lib/server/numbers.ts'
import { enrichEntries } from '#lib/server/render.ts'
import type { FollowKind } from '#lib/channels.ts'
import { leaveOldName } from '#lib/server/moved.ts'
import { ensureSessionFetch, fetcher } from '#lib/server/session.ts'
import { readPicked, subscribePicked } from '#lib/server/subscribe-picked.ts'

// The owner's own projection: the only one that can carry a pending source.
// One command id per rendered unsubscribe form, so a no-JS retry replays it.
const ownerRows = (v: OwnerFollowingView): FollowRow[] => [
	...v.localFollows.map((l) => ({ kind: 'local' as const, id: l.id, handle: l.handle, displayName: l.displayName, avatar: l.avatar })),
	...v.sourceSubscriptions.map((s) => ({
		kind: 'source' as const,
		sourceId: s.sourceId,
		url: s.url,
		label: s.name ?? s.url,
		logo: s.logo,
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

export const load: PageServerLoad = async ({ fetch, params, url, parent, cookies, locals }) => {
	const handle = params.handle.toLowerCase() // handles are stored lowercase; a mixed-case URL must not demote the owner to visitor mode
	const before = url.searchParams.get('before') ?? undefined
	const { me } = await parent()
	const isOwner = me?.user.handle === handle
	// Core hides someone waiting for approval from everybody but themselves.
	const f = isOwner ? fetcher({ fetch, url, cookies }) : fetch
	try {
		await leaveOldName(fetch, handle, `/following${url.search}`)
		// The follows list is fetched in parallel with the river.
		const rowsP = isOwner ? getOwnerFollowing(f).then(ownerRows) : getFollowing(f, handle).then(publicRows)
		// Cold-pod hazard: a throw in the awaits below leaves this rejection
		// unhandled and kills the process (see the home load).
		rowsP.catch(() => {})
		const tagsP = isOwner && !me?.isAnonymous ? getTags(f).catch(() => []) : []
		// The owner has the posts themselves in the tab Following, by channel.
		const sorted = isOwner && !me?.isAnonymous ? await getChannels(f).catch(() => null) : null
		const { entries: timeline, nextCursor } = sorted ? { entries: [], nextCursor: null } : await getLogicalRiverOrEmpty(f, { before, followedBy: handle })
		return {
			handle,
			isOwner,
			timeline: await withNumbers({ fetch, url, cookies }, enrichEntries(timeline)),
			nextCursor,
			sorted,
			rows: await rowsP,
			tags: await tagsP,
			commandIds: { subscribe: crypto.randomUUID(), import: crypto.randomUUID() }
		}
	} catch (e) {
		if (isRedirect(e)) throw e
		locals.down = true
		return { handle, isOwner, timeline: [], nextCursor: null, coreDown: true }
	}
}

async function changed(event: RequestEvent, work: (f: typeof fetch, of: (name: string) => string, form: FormData) => Promise<unknown>) {
	const form = await event.request.formData()
	try {
		await work(fetcher(event), (name) => String(form.get(name) ?? ''), form)
	} catch (err) {
		const { status } = err as { status?: number }
		return fail(status ?? 503, { error: status && err instanceof Error ? err.message : "Can't do that right now. Try again shortly." })
	}
	return { ok: true }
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
	unsubscribe: async (event) => {
		const form = await event.request.formData()
		const sourceId = String(form.get('sourceId') ?? '').trim()
		if (!sourceId) return fail(400, { error: 'sourceId is required' })
		try {
			const f = fetcher(event)
			await unsubscribeSource(f, sourceId, String(form.get('commandId') ?? '') || crypto.randomUUID())
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'unsubscribe failed' })
		}
		return { ok: true }
	},
	untag: async (event) => {
		const form = await event.request.formData(), of = (name: string) => String(form.get(name) ?? '') || undefined
		try {
			await setTag(fetcher(event), { tag: of('tag') ?? '', author: of('author'), publisher: of('publisher'), on: false })
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'unfollow failed' })
		}
		return { ok: true }
	},
	// "Find the feed again" on a feed that brings nothing.
	find: async (event) => {
		const sourceId = String((await event.request.formData()).get('sourceId') ?? '')
		try {
			const answer = await findFeedAgain(fetcher(event), sourceId)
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
		const f = fetcher(event)
		// Into the channels of the one it takes the place of.
		const there = await getChannels(f).then((m) => m.follows.find((x) => x.kind === 'feed' && x.ref === sourceId)?.channels.filter((c) => c !== 'people')).catch(() => undefined)
		const outcomes = await subscribePicked(f, urls, commandId, there)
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
	// --- channels ---
	channel: (event) => changed(event, (f, of) => addChannel(f, of('name'))),
	rename: (event) => changed(event, (f, of) => renameChannel(f, of('id'), of('name'))),
	drop: (event) => changed(event, (f, of) => deleteChannel(f, of('id'))),
	// Changes places with the one above or below.
	move: (event) => changed(event, async (f, of) => {
		const ids = (await getChannels(f)).channels.filter((c) => c.kind !== 'people').map((c) => c.id), i = ids.indexOf(of('id')), j = of('to') === 'up' ? i - 1 : i + 1
		if (i >= 0 && ids[j]) await orderChannels(f, [ids[Math.max(i, j)], ids[Math.min(i, j)]])
	}),
	place: (event) => changed(event, (f, of, form) => setChannels(f, { kind: of('kind') as FollowKind, ref: of('ref'), channels: form.getAll('channel').map(String) })),
	import: async (event) => {
		const form = await event.request.formData()
		const file = form.get('opml')
		if (!(file instanceof File)) return fail(400, { error: 'choose an OPML file' })
		try {
			// no mint: OPML import is registered-only; a sessionless POST gets core's 401/403
			const f = fetcher(event)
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
