import type { PageServerLoad, Actions } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { markForYouSeen } from '#lib/api.ts'
import { getForYou } from '#lib/logical-api.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { authedFetch, cookieHeader, hasSession } from '#lib/server/session.ts'

// Changes nothing: the browser loads this as soon as somebody points at the link. And no
// parent(): the menu is asked for again once the page is seen, and that would run this
// again and take the marks away.
export const load: PageServerLoad = async ({ fetch, url, cookies }) => {
	if (!hasSession(cookies)) redirect(303, '/login')
	const before = url.searchParams.get('before')
	const isFirstPage = !before
	try {
		const { entries, nextCursor, asOf, seenAt } = await getForYou(authedFetch(fetch, url.origin, cookieHeader(cookies)), before)
		const posts = enrichEntries(entries.map((e) => e.post))
		// Older pages: by now the first one was marked as seen. Its times came along in the link.
		const newest = (!isFirstPage && url.searchParams.get('asOf')) || asOf
		return {
			entries: entries.map((e, i) => ({ ...e, post: posts[i] })),
			nextCursor,
			isFirstPage,
			asOf: newest,
			since: (isFirstPage ? null : url.searchParams.get('since')) ?? seenAt ?? '',
			unseen: newest !== null && newest > (seenAt ?? '')
		}
	} catch (err) {
		const { status } = err as { status?: number }
		if (status === 401 || status === 403) redirect(303, '/login') // logged out by now, or a guest
		return { entries: [], nextCursor: null, isFirstPage, asOf: null, unseen: false, coreDown: true }
	}
}

export const actions = {
	seen: async ({ request, fetch, url, cookies }) => {
		const asOf = String((await request.formData()).get('asOf') ?? '')
		try {
			await markForYouSeen(authedFetch(fetch, url.origin, cookieHeader(cookies)), asOf)
		} catch (err) {
			const { status } = err as { status?: number }
			return fail(status ?? 503, { error: status && err instanceof Error ? err.message : "Can't do that right now. Try again shortly." })
		}
		redirect(303, '/for-you')
	}
} satisfies Actions
