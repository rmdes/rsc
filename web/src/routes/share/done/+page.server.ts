import { error, redirect } from '@sveltejs/kit'
import { getLogicalThread } from '#lib/logical-api.ts'
import { leftOf, missedOf, ownCopies } from '#lib/server/networks.ts'
import { removePost } from '#lib/server/remove-post.ts'
import type { LeftCopy, OwnCopy } from '#lib/networks.ts'
import type { TimelineEntry } from '#lib/types.ts'
import type { Actions, PageServerLoad } from './$types'

// After something shared was posted: short, so that one step back leads to the app one came from.
const FRESH_MS = 10 * 60_000

export const load: PageServerLoad = async ({ url, parent, fetch, cookies }) => {
	const { me } = await parent()
	if (!me) error(404, 'Not found') // a guest too may have written a note
	const undone = url.searchParams.get('undone'), id = url.searchParams.get('id')
	const all = {
		meta: { title: 'Shared', noindex: true as const }, missedCopies: missedOf(url),
		held: url.searchParams.has('held'), undone: !!undone, left: [] as LeftCopy[], post: null as TimelineEntry | null, copies: [] as OwnCopy[], fresh: false
	}
	if (all.held) return all
	if (undone) return { ...all, left: await leftOf({ fetch, url, cookies }, undone) }
	const thread = id ? await getLogicalThread(fetch, id).catch(() => error(503, "Can't load this page right now — try again shortly.")) : null
	const post = thread?.entries.find((e) => e.id === id)
	if (!post || post.source !== 'local' || post.author.id !== me.user.id) error(404, 'Not found')
	// Core gives back the old post when a page is bookmarked a second time: that one is not undone with one tap.
	return { ...all, post, copies: await ownCopies({ fetch, url, cookies }, post.id), fresh: Date.now() - Date.parse(post.publishedAt) < FRESH_MS }
}

export const actions = {
	undo: async (event) => {
		const done = await removePost(event)
		if ('removed' in done) redirect(303, `/share/done?undone=${encodeURIComponent(event.url.searchParams.get('id') ?? '')}`)
		return done
	}
} satisfies Actions
