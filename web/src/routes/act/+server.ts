import type { RequestHandler } from './$types'
import { error, json, redirect } from '@sveltejs/kit'
import { act, chooseActs, deletePost } from '#lib/api.ts'
import { ACTS, refusal } from '#lib/acts.ts'
import { isRsvp } from '#lib/events.ts'
import { backTo } from '#lib/server/back.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import { withUnlock } from '#lib/server/unlock.ts'

// Like, repost, bookmark and whether one goes to an event, and taking them back. A plain form, answered with the page it stands on; with
// JavaScript the button asks for JSON (lib/ActionBar.svelte). Never signs anybody in as a guest.
export const POST: RequestHandler = async ({ request, url, cookies, fetch }) => {
	const form = await request.formData()
	const script = request.headers.get('accept')?.includes('application/json')
	const does = form.get('does'), undo = form.get('undo'), answer = form.get('answer'), post = String(form.get('post') ?? '')
	// The key of the device: these go to the member's own website too, if they said so.
	const f = withUnlock({ cookies, request }, fetcher({ fetch, url, cookies }))
	// The answer to "Also on ann.example?", for the post that was asked about.
	const site = form.get('site')
	let id: string | null = null, ask: string | null = null
	try {
		if (!hasSession(cookies)) throw Object.assign(new Error('unauthorized'), { status: 401 })
		if (site === 'yes' || site === 'no') await chooseActs(f, site === 'yes', String(form.get('about') ?? ''))
		else if (typeof undo === 'string' && undo) await deletePost(f, undo)
		else if (post && ACTS.includes(does as never)) ({ id, ask } = await act(f, does as (typeof ACTS)[number], { post }))
		else if (post && does === 'rsvp' && isRsvp(answer)) ({ id, ask } = await act(f, does, { post }, undefined, answer))
		else throw Object.assign(new Error('body invalid'), { status: 400 })
	} catch (err) {
		const { status = 503, code, message } = err as { status?: number; code?: string; message: string }
		const why = message === 'This event is cancelled.' ? message : refusal(status, code) // the one sentence of core's that is for people
		// Taken back already, in another tab.
		if (!(undo && status === 404)) {
			if (script) return json({ error: why, code }, { status })
			if (status === 401) redirect(303, '/login')
			if (code === 'guest') redirect(303, '/register')
			error(status, why)
		}
	}
	if (script) return json({ id, ask })
	redirect(303, backTo(form.get('to'), url))
}
