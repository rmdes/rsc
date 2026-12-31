import { error, fail, redirect } from '@sveltejs/kit'
import { getLogicalThread } from '#lib/logical-api.ts'
import { leftOf, missedOf, ownCopies } from '#lib/server/networks.ts'
import { removeOwn } from '#lib/server/remove-post.ts'
import { hasSession } from '#lib/server/session.ts'
import type { LeftCopy, OwnCopy } from '#lib/networks.ts'
import type { TimelineEntry } from '#lib/types.ts'
import type { Actions, PageServerLoad } from './$types'

const DOWN = "Can't load this page right now — try again shortly."

// After something shared was posted: short, so that one step back leads to the app one came from.
const FRESH_MS = 10 * 60_000
const isFresh = (post: TimelineEntry) => Date.now() - Date.parse(post.publishedAt) < FRESH_MS

// Every deleted post leaves a mark in core. One that is hidden or unknown is neither here nor deleted. Throws when core does not answer.
async function look(f: typeof fetch, id: string): Promise<{ post: TimelineEntry | null; deleted: boolean }> {
	const thread = await getLogicalThread(f, id)
	return { post: thread?.entries.find((e) => e.id === id && !e.placeholder) ?? null, deleted: !!thread?.deleted }
}

export const load: PageServerLoad = async ({ url, parent, fetch, cookies }) => {
	const { me } = await parent()
	// A guest too may have written a note. With a session and no name, core may not have answered.
	if (!me) error(hasSession(cookies) ? 503 : 404, hasSession(cookies) ? DOWN : 'Not found')
	const undone = url.searchParams.get('undone'), id = url.searchParams.get('id')
	const all = {
		meta: { title: 'Shared', noindex: true as const }, missedCopies: missedOf(url),
		held: url.searchParams.has('held'), undone: !!undone, left: [] as LeftCopy[], post: null as TimelineEntry | null, sent: [] as OwnCopy[], fresh: false, asks: false
	}
	if (all.held) {
		// Approved since, or approval is off: the front page has the post, or what still waits.
		if (!me.isWaiting) redirect(303, '/')
		return all
	}
	const asked = undone || id
	const { post, deleted } = asked ? await look(fetch, asked).catch(() => error(503, DOWN)) : { post: null, deleted: false }
	if (undone && deleted) return { ...all, left: await leftOf({ fetch, url, cookies }, undone) }
	if (!post || post.source !== 'local' || post.author.id !== me.user.id) error(404, 'Not found')
	if (undone) redirect(303, `/share/done?id=${encodeURIComponent(undone)}`)
	// Core gives back the old post when a page is bookmarked a second time: that one is not undone with one tap.
	return {
		...all, post, sent: await ownCopies({ fetch, url, cookies }, post.id), fresh: isFresh(post),
		// What is one's own is not thrown away by one tap.
		asks: !!(post.act ? post.act.words : post.content.trim() || post.title) || !!post.enclosures?.length
	}
}

export const actions = {
	undo: async (event) => {
		const id = event.url.searchParams.get('id') ?? '', gone = `/share/done?undone=${encodeURIComponent(id)}`
		const before = await look(event.fetch, id).catch(() => null)
		if (before?.deleted && !before.post) redirect(303, gone)
		if (!before?.post) return fail(before ? 404 : 503, { error: 'That did not work. Try again shortly.' })
		if (!isFresh(before.post)) return fail(409, { error: 'This post is older than ten minutes. Press “Look at it”: there, “Remove” is behind “…”.' })
		const done = await removeOwn(event, id)
		// A second tap finds the post gone, which is what was wanted.
		if ('removed' in done || (await look(event.fetch, id).catch(() => null))?.deleted) redirect(303, gone)
		return done
	}
} satisfies Actions
