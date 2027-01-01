import { fail, type Actions, type RequestEvent } from '@sveltejs/kit'
import { addChannel, addFollow, deleteChannel, findFeedAgain, getChannels, importOpmlV2, newAddress, orderChannels, removeFollow, renameChannel, setChannels, setPublic, setTag, sortFeeds, subscribeToSource, unsubscribeAll, unsubscribeSource } from '#lib/api.ts'
import type { FollowKind } from '#lib/channels.ts'
import { ensureSessionFetch, fetcher } from './session.ts'
import { readPicked, subscribePicked } from './subscribe-picked.ts'

// What one does with what one follows, for the three pages that show it: Following, Feeds and Channels.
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

export const followActions = {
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
	// Its OPML feed: an address or another one, and whether the channel is on the profile.
	address: (event) => changed(event, (f, of) => newAddress(f, of('id'))),
	share: (event) => changed(event, (f, of) => setPublic(f, of('id'), of('on') === '1')),
	// The ticked feeds. The pressed button says what happens, with the channel as its value.
	many: async (event) => {
		const form = await event.request.formData(), ids = [...new Set(form.getAll('feed').map(String))], of = (name: string) => String(form.get(name) ?? ''), feeds = (n: number) => (n === 1 ? '1 feed' : `${n} feeds`)
		if (!ids.length) return fail(400, { error: 'Tick at least one feed.' })
		const f = fetcher(event), id = of('add') || of('remove')
		if (!id && !of('unsubscribe')) return fail(400, { error: 'Choose what to do with the ticked feeds.' })
		try {
			if (!id) {
				return { ok: true, done: `Unsubscribed from ${feeds(await unsubscribeAll(f, ids))}.` }
			}
			const moved = await sortFeeds(f, id, of('add') ? 'add' : 'remove', ids), name = (await getChannels(f)).channels.find((c) => c.id === id)?.name
			if (of('add')) return { ok: true, done: moved ? `Added ${feeds(moved)} to ${name}.` : `What you ticked is in ${name} already.` }
			return { ok: true, done: moved ? `Removed ${feeds(moved)} from ${name}.` : id === 'feeds' ? `Nothing changed. What is in no other channel stays in ${name}.` : `Nothing changed. What you ticked is not in ${name}.` }
		} catch (err) {
			const { status } = err as { status?: number }
			return fail(status ?? 503, { error: status && err instanceof Error ? err.message : "Can't do that right now. Try again shortly." })
		}
	},
	// Somebody on another site, who is followed by their feed.
	join: async (event) => {
		const form = await event.request.formData()
		try {
			const outcome = await subscribeToSource(fetcher(event), { url: String(form.get('url') ?? ''), commandId: crypto.randomUUID() })
			return outcome.kind === 'answer' ? fail(422, { error: 'RSC cannot read their feed right now.' }) : { ok: true }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'follow failed' })
		}
	},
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
