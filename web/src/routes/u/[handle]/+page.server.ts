import type { PageServerLoad } from './$types'
import { error, redirect, isRedirect, isHttpError } from '@sveltejs/kit'
import { getLogicalRiverOrEmpty } from '#lib/logical-api.ts'
import { nameMeta } from '#lib/server/meta.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { base } from '#lib/server/session.ts'
import { getHandleStats } from '#lib/api.ts'

// The permanent reserved-handle redirect (V4 §3.5). A legacy remote handle
// converted from a single_publisher source is reserved at conversion (an
// aggregate source's handle never is); /u is local-accounts only, so a
// reserved handle redirects permanently to its publisher page. The reservation outlives source
// removal and purge, so a hit does NOT promise the publisher still exists —
// after a purge the redirect still fires and /p/:publisherId 404s through the
// ordinary not-found path (spec WP5). There is deliberately no post-purge branch.
// A non-200 (unreserved handle, or a core blip) simply renders the page as today.
async function reservedPublisher(f: typeof fetch, handle: string): Promise<string | null> {
	const res = await f(`${base()}/handles/${encodeURIComponent(handle)}`)
	if (!res.ok) return null
	const body = (await res.json()) as { reserved?: unknown; publisherId?: unknown }
	return body.reserved === true && typeof body.publisherId === 'string' ? body.publisherId : null
}

export const load: PageServerLoad = async ({ fetch, params, url, parent }) => {
	const before = url.searchParams.get('before') ?? undefined
	const isFirstPage = !before
	// Kept across the try so a river failure after stats succeeds still renders
	// the coreDown page WITH its stats (same as before).
	let stats: Awaited<ReturnType<typeof getHandleStats>> = null
	try {
		// The reservation lookup is a converted-instance fact; asking before the
		// stats/river avoids 404ing (or rendering) a page we are about to leave.
		// 308 keeps the method and marks the move permanent.
		const publisherId = await reservedPublisher(fetch, params.handle)
		if (publisherId) throw redirect(308, `/p/${publisherId}`)
		// Resolve the handle before rendering: an unknown handle (core 404 from
		// stats) is a not-found, NOT a blank river. Any other stats failure falls
		// through to the coreDown fallback below, same as a river failure.
		stats = await getHandleStats(fetch, params.handle)
		if (stats === null) throw error(404, 'No such user')
		const { lens, entries: timeline, nextCursor } = await getLogicalRiverOrEmpty(fetch, { before, author: params.handle })
		const { site } = await parent()
		// /u/Alice works too: the account's own handle is the one address.
		const account = lens?.kind === 'local_author' ? lens.account : null
		const handle = account?.handle ?? params.handle
		const path = `/u/${encodeURIComponent(handle)}`
		return { handle: params.handle, timeline: enrichEntries(timeline), nextCursor, isFirstPage, stats,
			meta: { ...nameMeta({ title: `@${handle}`, name: account?.displayName ?? `@${handle}`, line: `@${handle}`, path }, site.name), canonical: url.origin + path } }
	} catch (e) {
		// A redirect or a 404 is control flow, not a core failure — never swallow
		// them into the coreDown fallback below.
		if (isRedirect(e) || isHttpError(e)) throw e
		return { handle: params.handle, timeline: [], nextCursor: null, isFirstPage, coreDown: true, stats }
	}
}
