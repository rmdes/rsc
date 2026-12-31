import type { PageServerLoad, Actions } from './$types'
import { error, fail, redirect } from '@sveltejs/kit'
import { editPost, getPostText } from '#lib/api.ts'
import { getLogicalThread } from '#lib/logical-api.ts'
import { EVENT_REFUSED, whenIn } from '#lib/events.ts'
import { readEvent } from '#lib/server/new-post.ts'
import { ownCopies } from '#lib/server/networks.ts'
import { sendPictures } from '#lib/server/pictures.ts'
import { ensureSessionFetch, fetcher } from '#lib/server/session.ts'
import { withUnlock } from '#lib/server/unlock.ts'

export const load: PageServerLoad = async ({ fetch, params, parent, url, cookies }) => {
	const { me } = await parent()
	// The v2 /thread path serves the LogicalThreadEnvelope, whose mapped entries
	// carry source/author so the ownership check below is shape-independent.
	// Any failure (malformed envelope included) degrades to the 404 below.
	const post = await (async () => {
		const t = await getLogicalThread(fetch, params.id)
		return t?.deleted ? undefined : t?.entries.find((p) => p.id === params.id)
	})().catch(() => undefined)
	if (!post) throw error(404, 'no such post')
	if (post.source !== 'local' || !me || me.user.id !== post.author.id) throw error(403, 'not your post')
	const [text, sent] = await Promise.all([
		getPostText(fetcher({ fetch, url, cookies }), post.id).catch(() => post.content),
		me.isAnonymous ? [] : ownCopies({ fetch, url, cookies }, post.id)
	])
	// By the address each is shown at.
	const had = (post.enclosures ?? []).flatMap((e) => {
		const id = /\/pictures\/([^/]+)\.jpg$/.exec(e.url)?.[1]
		return id ? [{ id, src: `/pictures/${id}.jpg`, alt: e.title ?? '' }] : []
	})
	return { post, text, had, sent } // not `copies`: the layout has that
}

export const actions = {
	edit: async (event) => {
		const form = await event.request.formData()
		const title = form.get('title')
		const content = String(form.get('content') ?? '').trim()
		const made = readEvent(form), when = made === null ? undefined : whenIn((k) => form.get(k))
		if (typeof made === 'string') return fail(400, { error: made, when })
		try {
			const f = await ensureSessionFetch(event)
			await editPost(withUnlock(event, f), event.params.id, content, await sendPictures(f, form), title === null ? undefined : String(title).trim(), made ?? undefined)
		} catch (err) {
			const { code } = err as { code?: string }
			if (made && code && EVENT_REFUSED[code]) return fail(400, { error: EVENT_REFUSED[code], when })
			return fail(400, { when, error: err instanceof Error ? ({ 'words are needed': 'Write something first.', 'title invalid': made ? 'Give your event a name.' : 'Give your article a title.' }[err.message] ?? err.message) : 'edit failed' })
		}
		throw redirect(303, `/post/${event.params.id}`)
	}
} satisfies Actions
