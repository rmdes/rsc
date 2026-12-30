import type { PageServerLoad } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { getPeers, createPost, deletePost, subscribeToSource, getHeldPosts, deleteHeldPost } from '#lib/api.ts'
import { getLogicalTimeline, type V2Lens } from '#lib/logical-api.ts'
import type { AuditCategory } from '#lib/logical-types.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { authedFetch, cookieHeader, ensureSessionFetch } from '#lib/server/session.ts'
import { sendPictures } from '#lib/server/pictures.ts'
import { readPicked, subscribePicked } from '#lib/server/subscribe-picked.ts'
import { TABS, resolveTab, type Tab } from '#lib/tabs.ts'

// The lens for a home tab (spec §3.5).
const tabLens = (tab: Tab, meHandle: string | undefined): V2Lens => {
	if (tab === 'local') return { origin: 'local' }
	if (tab === 'federated') return { federated: true }
	if (tab === 'personal') return meHandle ? { followedBy: meHandle } : {}
	return {}
}

export const load: PageServerLoad = async ({ fetch, url, parent, cookies }) => {
	const before = url.searchParams.get('before') ?? undefined
	// Post-redirect success flash for add-remote (same SSR pattern as login's ?reset=1).
	const addedFeed = url.searchParams.get('feed') ?? undefined
	// Post-subscribe flash for the v2 path, which has no handle to name. Two
	// known values only — never echo a raw query value.
	const sub = url.searchParams.get('sub')
	const subscribed = sub === 'added' || sub === 'pending' ? sub : undefined
	const isFirstPage = !before
	const { me } = await parent()
	const tab = resolveTab(url.searchParams.get('tab'), me)
	const authed = authedFetch(fetch, url.origin, cookieHeader(cookies))
	// The personal lens needs the session: core hides someone who is waiting for
	// approval from everybody but themselves.
	const riverFetch = tab === 'personal' ? authed : fetch
	// Not gated on me.isWaiting: posts stay held when their author is approved another
	// way (the setting turned off), and must stay visible and deletable.
	const held = me ? await getHeldPosts(authed).catch(() => []) : []
	const waiting = { heldFlash: url.searchParams.get('held') === '1', held }
	try {
		// The PRIMARY home river validates + maps the logical envelope. A malformed
		// envelope FAILS CLOSED (spec §5.6 carve 2) by throwing LogicalContractError,
		// which the catch below turns into coreDown — the same "can't load this page"
		// notice a core outage shows. It is NEVER rendered as an empty river (that
		// would present a validation failure as "no posts").
		// journalCursor is the snapshot cursor the live stream reconnects from; the
		// client opens /stream?last=<journalCursor> so Core serves from here instead
		// of forcing a reset (an empty cursor would loop reset↔refetch).
		const { entries: timeline, nextCursor, journalCursor } = await getLogicalTimeline(riverFetch, { before, ...tabLens(tab, me?.user.handle) })
		// Widget data, never load-bearing: a peers failure must not down the page.
		const peers = await getPeers(fetch).catch(() => [])
		return {
			timeline: enrichEntries(timeline),
			nextCursor,
			isFirstPage,
			peers,
			addedFeed,
			subscribed,
			...waiting,
			tab,
			journalCursor,
			// One id per rendered form: resubmitting THIS form (no-JS retry) replays
			// the same command server-side instead of mutating twice.
			subscribeCommandId: crypto.randomUUID()
		}
	} catch {
		return { timeline: [], nextCursor: null, isFirstPage, coreDown: true, peers: [], addedFeed, ...waiting, tab }
	}
}

// Named-action URLs replace the query string, so forms carry ?tab=<tab>&/action
// (SvelteKit takes the first param starting with '/'). Echo only known tabs.
const tabHome = (url: URL): string => {
	const raw = url.searchParams.get('tab')
	return raw && (TABS as readonly string[]).includes(raw) ? `/?tab=${raw}` : '/'
}

export const actions = {
	compose: async (event) => {
		const form = await event.request.formData()
		const content = String(form.get('content') ?? '').trim()
		if (!content) return fail(400, { error: 'content is required' })
		let held: boolean
		try {
			const f = await ensureSessionFetch(event)
			held = (await createPost(f, { content, pictures: await sendPictures(f, form) })).held
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'createPost failed' })
		}
		const home = tabHome(event.url)
		throw redirect(303, held ? `${home}${home.includes('?') ? '&' : '?'}held=1` : home)
	},
	deleteHeld: async (event) => {
		const id = String((await event.request.formData()).get('id') ?? '').trim()
		if (!id) return fail(400, { error: 'id required' })
		try {
			await deleteHeldPost(authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies)), id)
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'delete failed' })
		}
		throw redirect(303, tabHome(event.url))
	},
	subscribe: async (event) => {
		const form = await event.request.formData()
		const url = String(form.get('url') ?? '').trim()
		if (!url) return fail(400, { error: 'url is required' })
		// ponytail: a stale rendered form may carry no command id; mint one so the
		// submit still works (it only loses retry idempotency).
		const commandId = String(form.get('commandId') ?? '') || crypto.randomUUID()
		let outcome
		try {
			// no mint: subscribing is registered-only; a sessionless POST gets core's 401/403
			const f = authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
			outcome = await subscribeToSource(f, { url, commandId })
		} catch (err) {
			return fail(400, { url, error: err instanceof Error ? err.message : 'subscribe failed' })
		}
		if (outcome.kind === 'answer') return fail(422, { url, answer: outcome.answer })
		// Landing tab = where the outcome is visible (deliberate exception to tabHome).
		if (outcome.kind === 'local') throw redirect(303, outcome.created ? `/?tab=personal&feed=${encodeURIComponent(outcome.handle)}` : '/?tab=personal')
		throw redirect(303, outcome.kind === 'pending' ? '/?tab=personal&sub=pending' : '/?tab=personal&sub=added')
	},
	// The feeds ticked in FeedChoices.svelte, or its "Subscribe anyway".
	subscribePicked: async (event) => {
		const { urls, commandId, typed } = readPicked(await event.request.formData())
		// The address goes back into the field, so the list is one press away.
		if (urls.length === 0) return fail(400, { url: typed, error: 'Tick at least one feed.' })
		const outcomes = await subscribePicked(authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies)), urls, commandId)
		if (outcomes.some((o) => o.error)) return fail(400, { outcomes })
		throw redirect(303, outcomes.every((o) => o.pending) ? '/?tab=personal&sub=pending' : '/?tab=personal&sub=added')
	},
	deletePost: async (event) => {
		const form = await event.request.formData()
		const id = String(form.get('id') ?? '').trim()
		if (!id) return fail(400, { error: 'id required' })
		// asAdmin picks which core endpoint to call; core independently re-checks
		// ownership/admin-ness on both, so this is a routing hint, not a trust boundary.
		const asAdmin = form.get('asAdmin') === '1'
		// Only the admin route takes a body — core's DELETE /admin/posts/:id
		// requires {category, note?} (the same removal-audit vocabulary as
		// hide/restore); the author's own DELETE /posts/:id takes none.
		const category = String(form.get('category') ?? '').trim()
		if (asAdmin && !category) return fail(400, { error: 'a moderation category is required' })
		const note = String(form.get('note') ?? '').trim()
		try {
			const f = authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
			await deletePost(f, id, asAdmin ? { asAdmin, category: category as AuditCategory, ...(note ? { note } : {}) } : { asAdmin })
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'remove failed' })
		}
		return { removed: true }
	}
} satisfies import('./$types').Actions
