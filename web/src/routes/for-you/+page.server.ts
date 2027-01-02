import type { PageServerLoad, Actions } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { getMyAnswers, getResponseSettings, markForYouSeen } from '#lib/api.ts'
import { getForYou } from '#lib/logical-api.ts'
import { reachOf } from '#lib/responses.ts'
import { onAnswer } from '#lib/server/networks.ts'
import { withNumbers } from '#lib/server/numbers.ts'
import { enrichEntries, enrichReplies } from '#lib/server/render.ts'
import { loadResponses, makeResponseActions } from '#lib/server/response-actions.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'

const WEB = '/me/webmentions'

// The newest that wait for the member's OK, from websites and from other networks. Core refuses guests. What does not
// come is left out, also if nobody could say what Approve does.
async function whatWaits(event: Parameters<typeof loadResponses>[0]) {
	const f = fetcher(event)
	const [list, settings, answers] = await Promise.all([loadResponses(event, WEB, { state: 'waiting' }, 5).catch(() => null), getResponseSettings(f).catch(() => null), getMyAnswers(f).catch(() => null)])
	const web = (settings && list?.items) ?? []
	const there = ((answers && answers.mode !== 'off' && answers.waiting) || []).slice(0, 5)
	// Something may have come or gone between the questions.
	const all = (here: unknown[], count = 0) => here.length && Math.max(here.length, count)
	if (!web.length && !there.length) return null
	return { web, there, thereMode: answers?.mode ?? 'hold', count: all(web, settings?.waiting) + all(there, answers?.count), reach: settings ? reachOf(settings) : 'one' as const }
}

// Changes nothing: the browser loads this as soon as somebody points at the link. And no
// parent(): the menu is asked for again once the page is seen, and that would run this
// again and take the marks away.
export const load: PageServerLoad = async ({ fetch, url, cookies, locals }) => {
	if (!hasSession(cookies)) redirect(303, '/login')
	const before = url.searchParams.get('before')
	const isFirstPage = !before
	try {
		const [{ entries, nextCursor, asOf, seenAt }, waits] = await Promise.all([getForYou(fetcher({ fetch, url, cookies }), before), isFirstPage ? whatWaits({ fetch, url, cookies }) : null])
		// Older pages: by now the first one was marked as seen. Its times came along in the link.
		const newest = (!isFirstPage && url.searchParams.get('asOf')) || asOf
		const posts = new Map((await withNumbers({ fetch, url, cookies }, enrichEntries(entries.flatMap((e) => e.post ?? [])))).map((p) => [p.id, p]))
		return {
			entries: entries.map((e) => ({ ...e, post: e.post && posts.get(e.post.id)!, response: e.response && enrichReplies([e.response])[0] })),
			nextCursor,
			isFirstPage,
			waits,
			asOf: newest,
			since: (isFirstPage ? null : url.searchParams.get('since')) ?? seenAt ?? '',
			unseen: newest !== null && newest > (seenAt ?? '')
		}
	} catch (err) {
		const { status } = err as { status?: number }
		if (status === 401 || status === 403) redirect(303, '/login') // logged out by now, or a guest
		locals.down = true
		return { entries: [], nextCursor: null, isFirstPage, waits: null, asOf: null, unseen: false, coreDown: true }
	}
}

export const actions = {
	seen: async ({ request, fetch, url, cookies }) => {
		const asOf = String((await request.formData()).get('asOf') ?? '')
		try {
			await markForYouSeen(fetcher({ fetch, url, cookies }), asOf)
		} catch (err) {
			const { status } = err as { status?: number }
			return fail(status ?? 503, { error: status && err instanceof Error ? err.message : "Can't do that right now. Try again shortly." })
		}
		redirect(303, '/for-you')
	},
	act: makeResponseActions(WEB).act,
	answer: onAnswer
} satisfies Actions
