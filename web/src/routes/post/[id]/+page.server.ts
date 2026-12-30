import type { PageServerLoad, Actions } from './$types'
import { error, fail, redirect } from '@sveltejs/kit'
import { createPost, deletePost, removeLinkCard } from '#lib/api.ts'
import { getLogicalThread } from '#lib/logical-api.ts'
import type { AuditCategory } from '#lib/logical-types.ts'
import { sendPictures } from '#lib/server/pictures.ts'
import { postMeta } from '#lib/server/meta.ts'
import { enrichEntries, enrichReplies } from '#lib/server/render.ts'
import { authedFetch, cookieHeader, ensureSessionFetch } from '#lib/server/session.ts'
import { underResponses } from '#lib/wedge.ts'

export const load: PageServerLoad = async ({ fetch, params, url, parent, locals }) => {
	const heldFlash = url.searchParams.get('held') === '1'
	// A malformed reply throws like an outage does: neither is "no such conversation".
	// Placeholder (unavailable-ancestor) nodes ride through as neutral marker entries;
	// item nodes render as cards (D11). 503, so a search engine tries again.
	const t = await getLogicalThread(fetch, params.id).catch(() => error(503, "Can't load this page right now — try again shortly."))
	if (!t) error(404, 'No such conversation.')
	if (t.deleted) {
		if (t.entries.length === 0) error(410, 'This post was deleted.')
		locals.gone = true // hooks.server.ts sets the status
	}
	const replies = enrichReplies(t.responses.replies)
	const thread = underResponses(enrichEntries(t.entries), replies)
	// The response to answer. One that is unknown or not shown leaves the ordinary form.
	const to = url.searchParams.get('to')
	const answerTo = replies.find((r) => r.id === to && r.postId === params.id) ?? null
	const { site } = await parent()
	return {
		postId: params.id, thread, rootId: t.rootId ?? params.id, heldFlash, meta: postMeta(thread.find((e) => e.id === params.id), site.name),
		responses: { replies, lines: t.responses.lines }, answerTo, answering: t.answering, webmentionEndpoint: t.webmentionEndpoint
	}
}

export const actions = {
	reply: async (event) => {
		const form = await event.request.formData()
		const content = String(form.get('content') ?? '').trim()
		if (!content) return fail(400, { error: 'content is required' })
		const answers = String(form.get('answers') ?? '') || undefined
		let held: boolean
		try {
			const f = await ensureSessionFetch(event)
			held = (await createPost(f, { content, inReplyTo: event.params.id, answers, pictures: await sendPictures(f, form) })).held
		} catch (err) {
			const message = err instanceof Error ? err.message : 'reply failed'
			// Hidden while it was being answered. The page reads the thread anew and has the ordinary form.
			if (answers && message === 'unknown response') return fail(409, { error: 'That response is no longer shown. Send again to reply to the post.', content })
			return fail(400, { error: message, content })
		}
		throw redirect(303, `/post/${event.params.id}${held ? '?held=1' : ''}`)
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
		// This page may be gone now (a deleted post without replies is a 410).
		if (id === event.params.id) redirect(303, '/')
		return { removed: true }
	},
	removeCard: async (event) => {
		const id = String((await event.request.formData()).get('id') ?? '').trim()
		if (!id) return fail(400, { error: 'id required' })
		try {
			await removeLinkCard(authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies)), id)
		} catch (err) {
			const { status, message } = err as Error & { status?: number }
			return fail(status ?? 502, { error: status === 404 ? 'This post has no card.' : message })
		}
		return { cardRemoved: true }
	}
} satisfies Actions
