import { redirect } from '@sveltejs/kit'
import { base } from './session.ts'

// Leaves a page under /u/:handle when the handle is not that of a member any more:
// - the member changed their name: the same page under the new one. Temporary for browsers,
//   as the name may be taken back;
// - a legacy remote handle converted from a single_publisher source (V4 §3.5) is reserved at
//   conversion (an aggregate source's handle never is): permanently its publisher page. The
//   reservation outlives source removal and purge, so a hit does NOT promise the publisher
//   still exists — after a purge /p/:publisherId 404s through the ordinary not-found path
//   (spec WP5). There is deliberately no post-purge branch.
// Any other answer, or a core blip, renders the page as asked.
export async function leaveOldName(f: typeof fetch, handle: string, rest = ''): Promise<void> {
	const res = await f(`${base()}/handles/${encodeURIComponent(handle)}`)
	if (!res.ok) return
	const body = (await res.json()) as { movedTo?: unknown; reserved?: unknown; publisherId?: unknown }
	if (typeof body.movedTo === 'string') redirect(307, `/u/${encodeURIComponent(body.movedTo)}${rest}`)
	if (body.reserved === true && typeof body.publisherId === 'string') redirect(308, `/p/${body.publisherId}`)
}
