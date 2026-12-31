import { error, fail, redirect } from '@sveltejs/kit'
import { cancelEvent } from '#lib/api.ts'
import { getLogicalThread } from '#lib/logical-api.ts'
import { fetcher } from '#lib/server/session.ts'
import { withUnlock } from '#lib/server/unlock.ts'
import type { Actions, PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ fetch, params, parent }) => {
	const { me } = await parent()
	const t = await getLogicalThread(fetch, params.id).catch(() => null), post = t?.entries.find((e) => e.id === params.id)
	if (!post?.event) error(404, 'No such event.')
	if (post.source !== 'local' || me?.user.id !== post.author.id) error(403, 'This is not your event.')
	if (post.event.cancelled) redirect(303, `/post/${encodeURIComponent(post.id)}`)
	return { post }
}

export const actions = {
	default: async (event) => {
		try {
			await cancelEvent(withUnlock(event, fetcher(event)), event.params.id)
		} catch (err) {
			return fail((err as { status?: number }).status ?? 503, { error: 'That did not work. Try again in a moment.' })
		}
		redirect(303, `/post/${encodeURIComponent(event.params.id)}`)
	}
} satisfies Actions
