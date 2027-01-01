import { redirect } from '@sveltejs/kit'
import { SHARED } from '#lib/post-types.ts'
import { keepAfter } from '#lib/server/after.ts'
import { isOpened } from '#lib/server/opened.ts'
import { hasSession } from '#lib/server/session.ts'
import { MOST, shareIn } from '#lib/share.ts'
import type { RequestHandler } from './$types'

// Where a phone brings what is shared to RSC (manifest.webmanifest), and where the Shortcut of an iPhone leads. It posts
// nothing: anybody can write a link to here.

// Whole characters, as many as fit.
function fitting(text: string): string {
	let out = '', bytes = 0
	for (const { segment } of new Intl.Segmenter().segment(text.slice(0, MOST))) {
		bytes += encodeURIComponent(segment.toWellFormed()).length
		if (bytes > MOST) break
		out += segment
	}
	return out
}

export const GET: RequestHandler = ({ url, cookies, request }) => {
	const shared = shareIn(url.searchParams, cookies.get(SHARED))
	if (!shared) redirect(303, '/new')
	if ('text' in shared) {
		const some = fitting(shared.text)
		redirect(303, `/new?type=note&text=${encodeURIComponent(some)}&shared=1${some === shared.text ? '' : '&cut=1'}`)
	}
	const { type, to } = shared
	if (!hasSession(cookies)) {
		// A picture or a frame in a stranger's post must not decide where a login leads.
		if (isOpened(request)) keepAfter(cookies, '/share?', new URLSearchParams({ url: to, type }))
		redirect(303, '/login')
	}
	redirect(303, `/new?type=${type}&to=${encodeURIComponent(to)}&shared=1`)
}
