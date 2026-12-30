import { fail, redirect } from '@sveltejs/kit'
import { createPost, lookUpPage, type LookedUp } from '#lib/api.ts'
import { authedFetch, cookieHeader, hasSession } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

const NO_ANSWER = 'The server could not be reached. Try again in a moment.'

// Reads a page someone else may have chosen, just by being opened. Hence only for members,
// and core counts it against their hour. Pointing at a link to here makes a data request:
// that only fills in the address, wherever on the site a stranger's link stands.
export const load: PageServerLoad = async ({ url, cookies, fetch, parent, isDataRequest }) => {
	const to = url.searchParams.get('to')?.trim() ?? ''
	const page = { to, origin: url.origin, looked: null as Exclude<LookedUp, { kind: 'post' }> | null }
	if (!hasSession(cookies)) return { ...page, who: 'out' as const }
	const { me } = await parent()
	if (!me) return { ...page, who: 'out' as const }
	if (me.isAnonymous) return { ...page, who: 'guest' as const }
	if (!to || isDataRequest) return { ...page, who: 'member' as const }
	const looked = await lookUpPage(authedFetch(fetch, url.origin, cookieHeader(cookies)), to)
		.catch((): LookedUp => ({ kind: 'refused', why: NO_ANSWER }))
	if (looked.kind === 'post') redirect(303, `/post/${encodeURIComponent(looked.id)}#reply`)
	return { ...page, who: 'member' as const, looked }
}

export const actions = {
	publish: async ({ request, url, cookies, fetch }) => {
		const form = await request.formData()
		const content = String(form.get('content') ?? '').trim()
		if (!content) return fail(400, { error: 'Write something first.', content })
		const card = String(form.get('card') ?? '')
		let done: { held: boolean; id: string | null }
		try {
			done = await createPost(authedFetch(fetch, url.origin, cookieHeader(cookies)), { content, replyPage: card ? { card } : { url: String(form.get('url') ?? '') } })
		} catch (err) {
			const { status, message } = err as Error & { status?: number }
			// 409 also says that ten posts wait already. The form is a plain one, so this load
			// runs again and reads the page anew.
			if (status === 409 && message === 'that page has to be read again') return fail(409, { error: 'That page has to be read again. Look at the card, then publish.', content })
			return fail(status && status < 500 ? 400 : 500, { error: status ? message : NO_ANSWER, content })
		}
		redirect(303, done.id ? `/post/${encodeURIComponent(done.id)}` : '/?held=1')
	}
} satisfies Actions
