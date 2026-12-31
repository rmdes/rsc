import { error } from '@sveltejs/kit'
import { calendarOf } from '#lib/events.ts'
import { getLogicalThread } from '#lib/logical-api.ts'
import type { RequestHandler } from './$types'

// "Add to calendar", for every event RSC knows, also those of other sites.
export const GET: RequestHandler = async ({ fetch, params, url }) => {
	const t = await getLogicalThread(fetch, params.id).catch(() => error(503, "Can't load this page right now — try again shortly."))
	const post = t?.entries.find((e) => e.id === params.id)
	if (!post?.event) error(404, 'No such event.')
	const here = new URL(`/post/${encodeURIComponent(post.id)}`, url).href
	const ics = calendarOf(post.event, { title: post.title ?? post.linkCard?.title ?? 'Event', url: here, changedAt: post.editedAt ?? post.publishedAt })
	return new Response(ics, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="event.ics"', 'x-robots-tag': 'noindex' } })
}
