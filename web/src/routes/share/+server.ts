import { redirect } from '@sveltejs/kit'
import { SHARED } from '#lib/post-types.ts'
import { keepAfter } from '#lib/server/after.ts'
import { isOpened } from '#lib/server/opened.ts'
import { hasSession } from '#lib/server/session.ts'
import { isId, noteAt, shareIn } from '#lib/share.ts'
import type { RequestHandler } from './$types'

// Where a phone brings what is shared to RSC (manifest.webmanifest), and where the Shortcut of an iPhone leads. It posts
// nothing: anybody can write a link to here.

export const GET: RequestHandler = ({ url, cookies, request }) => {
	const draft = url.searchParams.get('draft')
	if (isId(draft)) {
		if (hasSession(cookies)) redirect(303, `/new?type=photo&shared=1&draft=${draft}`)
		if (isOpened(request)) keepAfter(cookies, '/share?', new URLSearchParams({ draft }))
		redirect(303, '/login')
	}
	const shared = shareIn(url.searchParams, cookies.get(SHARED))
	if (!shared) redirect(303, '/new')
	if ('text' in shared) redirect(303, noteAt(shared.text))
	const { type, to } = shared
	if (!hasSession(cookies)) {
		// A picture or a frame in a stranger's post must not decide where a login leads.
		if (isOpened(request)) keepAfter(cookies, '/share?', new URLSearchParams({ url: to, type }))
		redirect(303, '/login')
	}
	redirect(303, `/new?type=${type}&to=${encodeURIComponent(to)}&shared=1`)
}
