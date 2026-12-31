import { error, fail, redirect } from '@sveltejs/kit'
import { createPost } from '#lib/api.ts'
import { refusal } from '#lib/acts.ts'
import { getLogicalThread } from '#lib/logical-api.ts'
import { readCopies, tellMissed } from '#lib/server/networks.ts'
import { sendPictures } from '#lib/server/pictures.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import { withUnlock } from '#lib/server/unlock.ts'
import type { Actions, PageServerLoad } from './$types'

// A post with your words and somebody else's post. The page is for who has no JavaScript; with it
// the same form stands below the post (lib/InlineEditor.svelte).
export const load: PageServerLoad = async ({ url, fetch, parent }) => {
	const { me } = await parent()
	if (!me) redirect(303, '/login')
	if (me.isAnonymous) redirect(303, '/register')
	const id = url.searchParams.get('post') ?? ''
	const thread = id ? await getLogicalThread(fetch, id).catch(() => error(503, "Can't load this page right now — try again shortly.")) : null
	const quoted = enrichEntries(thread?.entries ?? []).find((e) => e.id === id && !e.placeholder)
	if (!quoted) error(404, 'No such post.')
	return { quoted }
}

export const actions = {
	default: async (event) => {
		const { request, url, cookies } = event
		const form = await request.formData()
		const content = String(form.get('content') ?? '').trim()
		if (!content) return fail(400, { error: 'Write something first.', content })
		if (!hasSession(cookies)) return fail(401, { error: refusal(401), content })
		let done: Awaited<ReturnType<typeof createPost>>
		try {
			const f = fetcher(event)
			done = await createPost(withUnlock({ cookies }, f), { content, quote: url.searchParams.get('post') ?? '', pictures: await sendPictures(f, form), copies: readCopies(form) })
		} catch (err) {
			const { status, code, picture, message } = err as Error & { status?: number; code?: string; picture?: boolean }
			return fail(status && status < 500 ? status : 503, { error: picture ? message : refusal(status, code), content })
		}
		redirect(303, tellMissed(`/post/${encodeURIComponent(done.id ?? '')}`, done.missed))
	}
} satisfies Actions
