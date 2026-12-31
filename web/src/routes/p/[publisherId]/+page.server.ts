import type { PageServerLoad } from './$types'
import { error } from '@sveltejs/kit'
import { getLogicalTimeline } from '#lib/logical-api.ts'
import { nameMeta } from '#lib/server/meta.ts'
import { withNumbers } from '#lib/server/numbers.ts'
import { enrichEntries } from '#lib/server/render.ts'

// The publisher page (spec §3.6) is logical-v2 ONLY: it reuses core's
// /timeline?publisher=<opaque stableId>. A page exists only for a feed-anchored
// publisher supported by ordinary evidence — core returns a neutral 404 for
// unknown, administrator-only, source-scoped fallback, and non-navigable
// publishers, and this load turns that, a bad ?before=, or a lens that is not a
// publisher into the same ordinary 404. An outage or a malformed envelope is a
// 503. An empty descriptor (a valid publisher lens with no items) still renders. No publisher follow and
// no publisher feed are introduced; /u stays local-account only.
export const load: PageServerLoad = async ({ fetch, params, url, parent, cookies }) => {
	const before = url.searchParams.get('before') ?? undefined
	const page = await getLogicalTimeline(fetch, { publisher: params.publisherId, before }).catch((e: unknown) => {
		// core's 404 (unknown or non-public publisher) and its 400 (a bad ?before=)
		// are the same neutral 404; anything else is an outage or a broken reply.
		if (e instanceof Error && /^timeline 40[04]$/.test(e.message)) error(404, 'no such page')
		error(503, "Can't load this page right now — try again shortly.")
	})
	if (page.lens.kind !== 'publisher') error(404, 'no such page')
	const { publisher } = page.lens
	const { site } = await parent()
	const line = new URL(publisher.canonicalFeedUrl).host
	return { publisher, timeline: await withNumbers({ fetch, url, cookies }, enrichEntries(page.entries)), nextCursor: page.nextCursor,
		meta: nameMeta({ title: publisher.displayName, name: publisher.displayName, line, path: `/p/${encodeURIComponent(params.publisherId)}` }, site.name) }
}
