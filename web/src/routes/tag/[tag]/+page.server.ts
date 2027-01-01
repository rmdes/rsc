import { error, fail, redirect } from '@sveltejs/kit'
import { tagKey, tagPath } from '@rsc/render/src/hashtags.ts'
import { refusal } from '#lib/acts.ts'
import { getTags, setTag } from '#lib/api.ts'
import { getLogicalTimeline } from '#lib/logical-api.ts'
import { withNumbers } from '#lib/server/numbers.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

// Only of one member, or of one feed.
const whose = (url: URL) => ({ author: url.searchParams.get('author') ?? undefined, publisher: url.searchParams.get('publisher') ?? undefined })

export const load: PageServerLoad = async ({ fetch, params, url, parent, cookies }) => {
	const tag = tagKey(params.tag), only = whose(url), before = url.searchParams.get('before') ?? undefined
	if (tag !== params.tag) redirect(301, tagPath(tag) + url.search)
	const page = await getLogicalTimeline(fetch, { tag, ...only, before }).catch((e: unknown) => {
		if (e instanceof Error && /^timeline 40[04]$/.test(e.message)) error(404, 'No such tag.')
		error(503, "Can't load this page right now — try again shortly.")
	})
	if (page.lens.kind !== 'tag') error(404, 'No such tag.')
	// A page for every word one can think of would be endless.
	if (page.entries.length === 0 && !before && !only.author && !only.publisher) error(404, `No posts with #${tag} yet.`)
	const { me, site } = await parent()
	const member = !!me && !me.isAnonymous && hasSession(cookies)
	const from = page.lens.author ?? page.lens.publisher ?? null
	const query = only.author ? `?author=${encodeURIComponent(only.author)}` : only.publisher ? `?publisher=${encodeURIComponent(only.publisher)}` : ''
	const followed = member ? await getTags(fetcher({ fetch, url, cookies })).catch(() => []) : []
	return {
		tag, query, from: from && { name: from.displayName, page: page.lens.author ? `/u/${encodeURIComponent(page.lens.author.handle)}` : `/p/${encodeURIComponent(from.id)}` },
		follows: member && !me.isWaiting ? followed.some((f) => f.tag === tag && (f.author?.id ?? f.publisher?.id) === from?.id) : null,
		timeline: await withNumbers({ fetch, url, cookies }, enrichEntries(page.entries)), nextCursor: page.nextCursor,
		meta: { title: `#${tag}${from ? ` from ${from.displayName}` : ''} — ${site.name}`, description: from ? `Posts from ${from.displayName} with the tag #${tag}` : `All public posts on ${site.name} with the tag #${tag}` }
	}
}

export const actions = {
	default: async (event) => {
		const on = (await event.request.formData()).get('on') === '1'
		if (!hasSession(event.cookies)) redirect(303, '/login')
		try {
			await setTag(fetcher(event), { tag: event.params.tag, ...whose(event.url), on })
		} catch (err) {
			const { status, code } = err as { status?: number; code?: string }
			return fail(status ?? 503, { error: refusal(status, code) })
		}
		return { done: true }
	}
} satisfies Actions
