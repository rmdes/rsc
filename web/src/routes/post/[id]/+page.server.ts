import type { PageServerLoad, Actions } from './$types'
import { error, fail, redirect } from '@sveltejs/kit'
import { createPost, removeLinkCard } from '#lib/api.ts'
import { getLogicalThread } from '#lib/logical-api.ts'
import { missedChange } from '#lib/networks.ts'
import { actOnCopy, missedOf, onAnswer, ownCopies, readCopies, tellMissed } from '#lib/server/networks.ts'
import { onFar } from '#lib/server/far.ts'
import { sendPictures } from '#lib/server/pictures.ts'
import { removePost } from '#lib/server/remove-post.ts'
import { postMeta } from '#lib/server/meta.ts'
import { withNumbers } from '#lib/server/numbers.ts'
import { enrichEntries, enrichReplies } from '#lib/server/render.ts'
import { ensureSessionFetch, fetcher } from '#lib/server/session.ts'
import { withUnlock } from '#lib/server/unlock.ts'
import { underResponses } from '#lib/wedge.ts'

export const load: PageServerLoad = async ({ fetch, params, url, parent, locals, cookies }) => {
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
	const thread = underResponses(await withNumbers({ fetch, url, cookies }, enrichEntries(t.entries)), replies, t.there?.answers)
	// The response to answer. One that is unknown or not shown leaves the ordinary form.
	const to = url.searchParams.get('to')
	const answerTo = replies.find((r) => r.id === to && r.postId === params.id) ?? null
	const wanted = url.searchParams.get('answer')
	const answerThere = t.there?.answers.find((a) => a.key === wanted) ?? null
	const { site, me } = await parent()
	const viewed = thread.find((e) => e.id === params.id)
	const own = viewed?.source === 'local' && me && !me.isAnonymous && me.user.id === viewed.author.id ? await ownCopies({ fetch, url, cookies }, params.id) : []
	// Copies on other networks that did not go out; only the author learns of them.
	const troubles = own.filter((c) => c.state === 'refused' || c.state === 'unclear').map((c) => ({ ...c, postId: params.id, postGone: false }))
	return {
		postId: params.id, thread, rootId: t.rootId ?? params.id, heldFlash, meta: postMeta(viewed, site.name), troubles, missed: own.flatMap((c) => missedChange(c) ?? []),
		responses: { replies }, rows: t.rows, answerTo, webmentionEndpoint: t.webmentionEndpoint,
		there: t.there, goes: t.goes, answerThere, missedCopies: me && !me.isAnonymous ? missedOf(url) : undefined
	}
}

export const actions = {
	reply: async (event) => {
		const form = await event.request.formData()
		const content = String(form.get('content') ?? '').trim()
		if (!content) return fail(400, { error: 'content is required' })
		const answers = String(form.get('answers') ?? '') || undefined
		const answerThere = String(form.get('answerThere') ?? '') || undefined
		let done: Awaited<ReturnType<typeof createPost>>
		try {
			const f = await ensureSessionFetch(event)
			done = await createPost(withUnlock(event, f), { content, inReplyTo: event.params.id, answers, answerThere, pictures: await sendPictures(f, form), copies: readCopies(form) })
		} catch (err) {
			const message = err instanceof Error ? err.message : 'reply failed'
			// Hidden while it was being answered. The page reads the thread anew and has the ordinary form.
			if (answers && message === 'unknown response') return fail(409, { error: 'That interaction is no longer shown. Send again to reply to the post.', content })
			return fail(400, { error: message, content })
		}
		throw redirect(303, tellMissed(`/post/${event.params.id}${done.held ? '?held=1' : ''}`, done.missed))
	},
	deletePost: removePost,
	copy: actOnCopy,
	answer: onAnswer,
	far: onFar,
	removeCard: async (event) => {
		const id = String((await event.request.formData()).get('id') ?? '').trim()
		if (!id) return fail(400, { error: 'id required' })
		try {
			await removeLinkCard(fetcher(event), id)
		} catch (err) {
			const { status, message } = err as Error & { status?: number }
			return fail(status ?? 502, { error: status === 404 ? 'This post has no card.' : message })
		}
		return { cardRemoved: true }
	}
} satisfies Actions
