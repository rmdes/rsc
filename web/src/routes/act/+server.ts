import type { RequestHandler } from './$types'
import { error, json, redirect } from '@sveltejs/kit'
import { act, deletePost } from '#lib/api.ts'
import { ACTS, refusal } from '#lib/acts.ts'
import { backTo } from '#lib/server/back.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'

// Like, repost and bookmark, and taking them back. A plain form, answered with the page it stands on; with
// JavaScript the button asks for JSON (lib/ActionBar.svelte). Never signs anybody in as a guest.
export const POST: RequestHandler = async ({ request, url, cookies, fetch }) => {
	const form = await request.formData()
	const script = request.headers.get('accept')?.includes('application/json')
	const does = form.get('does'), undo = form.get('undo'), post = String(form.get('post') ?? '')
	const f = fetcher({ fetch, url, cookies })
	let id: string | null = null
	try {
		if (!hasSession(cookies)) throw Object.assign(new Error('unauthorized'), { status: 401 })
		if (typeof undo === 'string' && undo) await deletePost(f, undo)
		else if (post && ACTS.includes(does as never)) id = await act(f, does as (typeof ACTS)[number], { post })
		else throw Object.assign(new Error('body invalid'), { status: 400 })
	} catch (err) {
		const { status = 503, code } = err as { status?: number; code?: string }
		// Taken back already, in another tab.
		if (!(undo && status === 404)) {
			if (script) return json({ error: refusal(status, code), code }, { status })
			if (status === 401) redirect(303, '/login')
			if (code === 'guest') redirect(303, '/register')
			error(status, refusal(status, code))
		}
	}
	if (script) return json({ id })
	redirect(303, backTo(form.get('to'), url))
}
