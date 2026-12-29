import type { PageServerLoad, Actions } from './$types'
import { error, fail, redirect } from '@sveltejs/kit'
import { createPost, deletePost } from '#lib/api.ts'
import { getLogicalThread } from '#lib/logical-api.ts'
import type { AuditCategory } from '#lib/logical-types.ts'
import { postMeta } from '#lib/server/meta.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { authedFetch, cookieHeader, ensureSessionFetch } from '#lib/server/session.ts'

export const load: PageServerLoad = async ({ fetch, params, url, parent }) => {
	const heldFlash = url.searchParams.get('held') === '1'
	// A malformed reply throws like an outage does: neither is "no such conversation".
	// Placeholder (unavailable-ancestor) nodes ride through as neutral marker entries;
	// item nodes render as cards (D11). 503, so a search engine tries again.
	const t = await getLogicalThread(fetch, params.id).catch(() => error(503, "Can't load this page right now — try again shortly."))
	if (!t) error(404, 'No such conversation.')
	const thread = enrichEntries(t.entries)
	const { site } = await parent()
	return { postId: params.id, thread, rootId: t.rootId ?? params.id, heldFlash, meta: postMeta(thread.find((e) => e.id === params.id), site.name) }
}

export const actions = {
	reply: async (event) => {
		const form = await event.request.formData()
		const content = String(form.get('content') ?? '').trim()
		if (!content) return fail(400, { error: 'content is required' })
		let held: boolean
		try {
			const f = await ensureSessionFetch(event)
			held = (await createPost(f, { content, inReplyTo: event.params.id })).held
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'reply failed' })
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
		// This page may be gone now (a post without replies is a 404).
		if (id === event.params.id) redirect(303, '/')
		return { removed: true }
	}
} satisfies Actions
