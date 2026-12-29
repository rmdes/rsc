import { fail } from '@sveltejs/kit'
import { authedFetch, cookieHeader } from '#lib/server/session.ts'
import { getReview, approvePerson, deletePerson, banPerson, deleteWaitingGuests, type SeenPerson } from '#lib/api.ts'
import type { Actions, PageServerLoad, RequestEvent } from './$types'

export const load: PageServerLoad = async ({ fetch, url, cookies }) => {
	const f = authedFetch(fetch, url.origin, cookieHeader(cookies))
	const who = url.searchParams.get('who') === 'registered' ? 'registered' : ''
	const cursor = url.searchParams.get('cursor') ?? undefined
	const page = await getReview(f, { cursor, who })
	return { ...page, who, cursor }
}

const fetcher = (event: RequestEvent) => authedFetch(event.fetch, event.url.origin, cookieHeader(event.cookies))
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// Every action takes the people as they were SHOWN (name, post ids, time of the last profile edit), one value per
// person, so single and bulk submits are the same form. Sequential: each write takes
// core's one database lock anyway, and results keep their order.
async function each(event: RequestEvent, act: (f: typeof fetch, p: SeenPerson, form: FormData) => Promise<string>) {
	const form = await event.request.formData()
	// Enter on a tick box arrives without a verb (EnterGuard.svelte).
	if (!form.get('verb')) return fail(400, { error: 'Nothing was done. Press one of the buttons to choose.' })
	const f = fetcher(event)
	const results: { id: string; name: string; ok: boolean; message: string }[] = []
	for (const raw of form.getAll('person')) {
		let p: SeenPerson
		try {
			p = JSON.parse(String(raw)) as SeenPerson
		} catch {
			return fail(400, { error: 'invalid selection' })
		}
		try {
			results.push({ id: p.id, name: `@${p.handle}`, ok: true, message: await act(f, p, form) })
		} catch (err) {
			results.push({ id: p.id, name: `@${p.handle}`, ok: false, message: err instanceof Error ? err.message : 'failed' })
		}
	}
	return { results }
}

export const actions = {
	approve: (event) =>
		each(event, async (f, p) => {
			const r = await approvePerson(f, p)
			const dropped = r.dropped ? `, ${plural(r.dropped, 'reply', 'replies')} dropped because the post they answer is gone` : ''
			return `approved, ${plural(r.published, 'post', 'posts')} published${dropped}`
		}),
	remove: (event) =>
		each(event, async (f, p) => {
			await deletePerson(f, p.id)
			return 'deleted'
		}),
	ban: (event) =>
		each(event, async (f, p, form) => {
			const r = await banPerson(f, p.id, form.get('domain') === '1')
			return `deleted and banned${r.stillActive.length ? `. Still active with a matching address: ${r.stillActive.join(', ')}` : ''}`
		}),
	clearGuests: async (event) => {
		try {
			const { deleted } = await deleteWaitingGuests(fetcher(event))
			return { results: [{ name: 'Waiting guests', ok: true, message: `${deleted} deleted` }] }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'delete failed' })
		}
	}
} satisfies Actions
