import { fail, redirect } from '@sveltejs/kit'
import { authedFetch, cookieHeader } from '#lib/server/session.ts'
import { listPeople, getPersonDetail, deletePerson, banPerson, removeProfile } from '#lib/api.ts'
import { plaintext } from '@rsc/render/src/plaintext.ts'
import type { Actions, PageServerLoad, RequestEvent } from './$types'

const fetcher = (e: Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))
const message = (err: unknown) => (err instanceof Error ? err.message : 'failed')

export const load: PageServerLoad = async (event) => {
	const f = fetcher(event)
	const [q, cursor, open] = ['q', 'cursor', 'open'].map((k) => event.url.searchParams.get(k))
	const [list, detail] = await Promise.all([listPeople(f, { q, cursor }), open ? getPersonDetail(f, open).catch(() => null) : null])
	return {
		q, cursor, list: list.items, nextCursor: list.nextCursor, missing: open !== null && detail === null,
		detail: detail && { ...detail, posts: detail.posts.map((p) => ({ ...p, content: plaintext(p.content).slice(0, 120) || '(no text)' })) },
		deleted: event.url.searchParams.has('deleted')
	}
}

// By id: a handle can be renamed between the page and the click.
const VERBS = ['delete', 'ban']
const NO_VERB = 'Nothing was done. Press one of the buttons to choose.'
async function remove(f: typeof fetch, id: string, form: FormData): Promise<string | null> {
	const feeds = form.get('feeds') === '1'
	if (form.get('verb') !== 'ban') { await deletePerson(f, id, feeds); return null }
	const r = await banPerson(f, id, form.get('domain') === '1', feeds)
	return r.stillActive.length ? `Still active with a matching address: ${r.stillActive.join(', ')}` : null
}

export const actions: Actions = {
	remove: async (event) => {
		const form = await event.request.formData()
		if (!VERBS.includes(String(form.get('verb')))) return fail(400, { error: NO_VERB })
		let note: string | null
		try { note = await remove(fetcher(event), String(form.get('id') ?? ''), form) } catch (err) { return fail(400, { error: message(err) }) }
		if (note) return { results: [{ name: 'Deleted and banned', note }] } // stay: the note must be read
		const params = new URLSearchParams({ deleted: '1' })
		for (const k of ['q', 'cursor']) { const v = event.url.searchParams.get(k); if (v) params.set(k, v) }
		const next = String(form.get('next') ?? '')
		if (next) params.set('open', next)
		throw redirect(303, `/admin/users?${params}`)
	},
	removeProfile: async (event) => {
		const form = await event.request.formData()
		if (form.get('verb') !== 'profile') return fail(400, { error: NO_VERB })
		try { await removeProfile(fetcher(event), String(form.get('id') ?? '')) } catch (err) { return fail(400, { error: message(err) }) }
		return { results: [{ name: String(form.get('handle') ?? ''), note: 'profile removed' }] }
	},
	bulk: async (event) => {
		const form = await event.request.formData()
		if (!VERBS.includes(String(form.get('verb')))) return fail(400, { error: NO_VERB })
		const results: { name: string; note: string }[] = []
		for (const picked of form.getAll('pick').map(String)) {
			const [id, name] = picked.split('|')
			try { results.push({ name, note: (await remove(fetcher(event), id, form)) ?? 'deleted' }) } catch (err) { results.push({ name, note: message(err) }) }
		}
		return { results }
	}
}
