import { fail, redirect, type RequestEvent } from '@sveltejs/kit'
import { deletePost } from '#lib/api.ts'
import type { AuditCategory } from '#lib/logical-types.ts'
import type { LeftCopy } from '#lib/networks.ts'
import { fetcher } from './session.ts'
import { withUnlock } from './unlock.ts'

const tried = (work: () => Promise<LeftCopy[]>) =>
	Promise.resolve().then(work).then((left) => ({ removed: true as const, left }), (err: unknown) => fail(400, { error: err instanceof Error ? err.message : 'remove failed' }))

// As its author: core refuses anybody else.
export const removeOwn = (event: RequestEvent, id: string) => tried(() => deletePost(withUnlock(event, fetcher(event)), id, { asAdmin: false }))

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
	const done = await (asAdmin ? tried(() => deletePost(fetcher(event), id, { asAdmin, category: category as AuditCategory, ...(note ? { note } : {}) })) : removeOwn(event, id))
	// The post's own page may be gone now (a deleted post without replies is a 410).
	if ('removed' in done && id === event.params.id) redirect(303, done.left.length ? `/?left=${encodeURIComponent(id)}` : '/')
	return done
}
