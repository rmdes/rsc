import { redirect } from '@sveltejs/kit'
import { addressIn } from '#lib/address.ts'
import { POST_TYPES, SHARED, typeOf } from '#lib/post-types.ts'
import { keepAfter } from '#lib/server/after.ts'
import { hasSession } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

// Where a phone brings what is shared to RSC (manifest.webmanifest), and where the Shortcut of an iPhone leads. It posts
// nothing: anybody can write a link to here.
const MOST = 3000 // bytes as they stand in an address: servers on the way refuse longer headers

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
	const q = url.searchParams
	const to = addressIn(q.get('url'), q.get('text'), q.get('title'))
	if (!to || encodeURIComponent(to).length > MOST) {
		const text = (q.get('text') || q.get('title') || '').trim()
		if (!text) redirect(303, '/new')
		const some = fitting(text)
		redirect(303, `/new?type=note&text=${encodeURIComponent(some)}&shared=1${some === text ? '' : '&cut=1'}`)
	}
	const type = [q.get('type'), cookies.get(SHARED)].find((t) => POST_TYPES[typeOf(t)].about) ?? 'bookmark'
	if (!hasSession(cookies)) {
		// A picture or a frame in a stranger's post must not decide where a login leads.
		if ((request.headers.get('sec-fetch-dest') ?? 'document') === 'document') keepAfter(cookies, '/share?', new URLSearchParams({ url: to, type }))
		redirect(303, '/login')
	}
	redirect(303, `/new?type=${type}&to=${encodeURIComponent(to)}&shared=1`)
}
