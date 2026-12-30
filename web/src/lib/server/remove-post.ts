import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { deletePost } from '#lib/api.ts'
import type { AuditCategory } from '#lib/logical-types.ts'
import type { LeftCopy } from '#lib/networks.ts'
import { fetcher } from './session.ts'
import { withUnlock } from './unlock.ts'

// The answer to RemovePost.svelte, on the home page and on a post's own.
export async function removePost(event: RequestEvent) {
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
	let left: LeftCopy[]
	try {
		const f = fetcher(event)
		left = asAdmin ? await deletePost(f, id, { asAdmin, category: category as AuditCategory, ...(note ? { note } : {}) }) : await deletePost(withUnlock(event, f), id, { asAdmin })
	} catch (err) {
		return fail(400, { error: err instanceof Error ? err.message : 'remove failed' })
	}
	// The post's own page may be gone now (a deleted post without replies is a 410).
	if (id === event.params.id) redirect(303, left.length ? `/?left=${encodeURIComponent(id)}` : '/')
	return { removed: true, left }
}
