import type { PageServerLoad } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { getChannels, getPeers, markRead, subscribeToSource, getHeldPosts, deleteHeldPost } from '#lib/api.ts'
import { getLogicalTimeline, type V2Lens } from '#lib/logical-api.ts'
import { withNumbers } from '#lib/server/numbers.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { publishNew, readNew } from '#lib/server/new-post.ts'
import { takeAfter } from '#lib/server/after.ts'
import { isOpened } from '#lib/server/opened.ts'
import { fetcher } from '#lib/server/session.ts'
import { leftOf, missedOf, tellMissed } from '#lib/server/networks.ts'
import { removePost } from '#lib/server/remove-post.ts'
import { readPicked, subscribePicked } from '#lib/server/subscribe-picked.ts'
import { TABS, resolveTab, type Tab } from '#lib/tabs.ts'
import { FOLLOWING } from '#lib/channels.ts'

// The lens for a home tab (spec §3.5).
const tabLens = (tab: Tab, meHandle: string | undefined): V2Lens => {
	if (tab === 'local') return { origin: 'local' }
	if (tab === 'federated') return { federated: true }
	if (tab === 'personal') return meHandle ? { followedBy: meHandle } : {}
	return {}
}

export const load: PageServerLoad = async ({ fetch, url, parent, cookies, isDataRequest, request, locals, depends }) => {
	depends(FOLLOWING)
	const before = url.searchParams.get('before') ?? undefined
	// Post-redirect success flash for add-remote (same SSR pattern as login's ?reset=1).
	const addedFeed = url.searchParams.get('feed') ?? undefined
	// Post-subscribe flash for the v2 path, which has no handle to name. Two
	// known values only — never echo a raw query value.
	const sub = url.searchParams.get('sub')
	const subscribed = sub === 'added' || sub === 'pending' ? sub : undefined
	const isFirstPage = !before
	const { me } = await parent()
	// Logged in because an app asked, or to share a page: back to that. Not when somebody only points at the link here.
	const after = me && !me.isAnonymous && !isDataRequest && isOpened(request) ? takeAfter(cookies) : null
	if (after) redirect(303, after)
	const tab = resolveTab(url.searchParams.get('tab'), me)
	const authed = fetcher({ fetch, url, cookies })
	// The personal lens needs the session: core hides someone who is waiting for
	// approval from everybody but themselves.
	const riverFetch = tab === 'personal' ? authed : fetch
	// Following can be sorted. A channel that is not there (any more) shows all.
	const mine = tab === 'personal' && me && !me.isAnonymous ? await getChannels(authed).catch(() => null) : null
	const chosen = mine?.channels.find((c) => c.id === url.searchParams.get('channel'))?.id ?? null
	// Not gated on me.isWaiting: posts stay held when their author is approved another
	// way (the setting turned off), and must stay visible and deletable.
	const held = me ? await getHeldPosts(authed).catch(() => []) : []
	// A post was deleted on its own page (remove-post.ts): what core says is left of it elsewhere.
	const gone = url.searchParams.get('left')
	const left = gone && me && !me.isAnonymous ? await leftOf({ fetch, url, cookies }, gone) : undefined
	const missedCopies = me && !me.isAnonymous ? missedOf(url) : undefined
	const waiting = { left, missedCopies, heldFlash: url.searchParams.get('held') === '1', held }
	try {
		// The PRIMARY home river validates + maps the logical envelope. A malformed
		// envelope FAILS CLOSED (spec §5.6 carve 2) by throwing LogicalContractError,
		// which the catch below turns into coreDown — the same "can't load this page"
		// notice a core outage shows. It is NEVER rendered as an empty river (that
		// would present a validation failure as "no posts").
		// journalCursor is the snapshot cursor the live stream reconnects from; the
		// client opens /stream?last=<journalCursor> so Core serves from here instead
		// of forcing a reset (an empty cursor would loop reset↔refetch).
		const { entries: timeline, nextCursor, journalCursor, asOf } = await getLogicalTimeline(riverFetch, { before, ...(chosen ? { channel: chosen } : tabLens(tab, me?.user.handle)) })
		// Widget data, never load-bearing: a peers failure must not down the page.
		const peers = await getPeers(fetch).catch(() => [])
		return {
			timeline: await withNumbers({ fetch, url, cookies }, enrichEntries(timeline)),
			nextCursor,
			following: mine && { channels: mine.channels, all: mine.all, chosen, asOf },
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
		locals.down = true
		return { timeline: [], nextCursor: null, isFirstPage, coreDown: true, peers: [], addedFeed, ...waiting, tab }
	}
}

// Named-action URLs replace the query string, so forms carry ?tab=<tab>&/action
// (SvelteKit takes the first param starting with '/'). Echo only known tabs.
const tabHome = (url: URL): string => {
	const raw = url.searchParams.get('tab')
	const channel = raw === 'personal' ? url.searchParams.get('channel') : null
	return raw && (TABS as readonly string[]).includes(raw) ? `/?tab=${raw}${channel ? `&channel=${encodeURIComponent(channel)}` : ''}` : '/'
}

export const actions = {
	// From the "New" window, for a post of one's own words: back to the timeline it was opened on.
	compose: async (event) => {
		const form = await event.request.formData()
		const { missing } = readNew(form)
		if (missing) return fail(400, { error: missing })
		let done: Awaited<ReturnType<typeof publishNew>>
		try {
			done = await publishNew(event, form)
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'createPost failed' })
		}
		const home = tabHome(event.url)
		throw redirect(303, tellMissed(done.held ? `${home}${home.includes('?') ? '&' : '?'}held=1` : home, done.missed))
	},
	deleteHeld: async (event) => {
		const id = String((await event.request.formData()).get('id') ?? '').trim()
		if (!id) return fail(400, { error: 'id required' })
		try {
			await deleteHeldPost(fetcher(event), id)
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
		const channel = String(form.get('channel') ?? '')
		let outcome
		try {
			// no mint: subscribing is registered-only; a sessionless POST gets core's 401/403
			const f = fetcher(event)
			outcome = await subscribeToSource(f, { url, commandId, ...(channel && { channels: [channel] }) })
		} catch (err) {
			return fail(400, { url, channel, error: err instanceof Error ? err.message : 'subscribe failed' })
		}
		if (outcome.kind === 'answer') return fail(422, { url, channel, answer: outcome.answer })
		// Landing tab = where the outcome is visible (deliberate exception to tabHome).
		if (outcome.kind === 'local') throw redirect(303, outcome.created ? `/?tab=personal&feed=${encodeURIComponent(outcome.handle)}` : '/?tab=personal')
		throw redirect(303, outcome.kind === 'pending' ? '/?tab=personal&sub=pending' : '/?tab=personal&sub=added')
	},
	// The feeds ticked in FeedChoices.svelte, or its "Subscribe anyway".
	subscribePicked: async (event) => {
		const { urls, commandId, typed, channels } = readPicked(await event.request.formData())
		// The address goes back into the field, so the list is one press away.
		if (urls.length === 0) return fail(400, { url: typed, channel: channels[0], error: 'Tick at least one feed.' })
		const outcomes = await subscribePicked(fetcher(event), urls, commandId, channels)
		if (outcomes.some((o) => o.error)) return fail(400, { outcomes })
		throw redirect(303, outcomes.every((o) => o.pending) ? '/?tab=personal&sub=pending' : '/?tab=personal&sub=added')
	},
	// One post that was opened or played, or all of a channel up to what the page had.
	read: async (event) => {
		const form = await event.request.formData(), of = (name: string) => String(form.get(name) ?? ''), id = of('id')
		try {
			await markRead(fetcher(event), id ? { ids: [id] } : { channel: of('channel'), asOf: of('asOf') })
		} catch (err) {
			const { status } = err as { status?: number }
			return fail(status ?? 503, { error: status && err instanceof Error ? err.message : "Can't do that right now. Try again shortly." })
		}
		redirect(303, tabHome(event.url))
	},
	deletePost: removePost
} satisfies import('./$types').Actions
