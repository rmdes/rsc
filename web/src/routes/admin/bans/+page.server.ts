import { fail } from '@sveltejs/kit'
import { authedFetch, cookieHeader } from '$lib/server/session'
import { getBans, addBan, liftBan } from '$lib/api'
import type { Actions, PageServerLoad, RequestEvent } from './$types'

const fetcher = (e: Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>) => authedFetch(e.fetch, e.url.origin, cookieHeader(e.cookies))

export const load: PageServerLoad = async (event) => ({ bans: await getBans(fetcher(event)) })

export const actions = {
	add: async (event) => {
		const value = String((await event.request.formData()).get('value') ?? '').trim()
		// "@example.com" and "example.com" are domains; anything before an @ is an address.
		const kind = value.lastIndexOf('@') > 0 ? 'email' : 'domain'
		try {
			const r = await addBan(fetcher(event), kind, value)
			return { added: value, ...r }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'could not add the ban' })
		}
	},
	lift: async (event) => {
		const form = await event.request.formData()
		try {
			await liftBan(fetcher(event), String(form.get('kind')), String(form.get('value')))
			return { lifted: String(form.get('value')) }
		} catch (err) {
			return fail(400, { error: err instanceof Error ? err.message : 'could not lift the ban' })
		}
	}
} satisfies Actions
