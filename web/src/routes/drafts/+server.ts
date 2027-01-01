import { json } from '@sveltejs/kit'
import { refusal } from '#lib/acts.ts'
import { getMe, lookUpPage, posted, type CreatedPost } from '#lib/api.ts'
import type { Code, Said } from '#lib/drafts.ts'
import { EVENT_REFUSED } from '#lib/events.ts'
import { POST_TYPES, SHARED } from '#lib/post-types.ts'
import { COOKIE_AGE } from '#lib/remember.ts'
import { tellMissed } from '#lib/server/networks.ts'
import { publishNew, readNew, sentence } from '#lib/server/new-post.ts'
import { ensureSessionFetch, fetcher, hasSession } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

// Where a draft goes out, from a page or from the service worker (spec 2027-01-01-offline §4). The post is made as
// New makes it (publishNew); the forms themselves are for who has no JavaScript.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const no = (status: number, error: string, code?: Code, link?: string) => json({ error, code, link } satisfies Said, { status })
const AGAIN = 'that page has to be read again'

export const POST: RequestHandler = async (event) => {
	const form = await event.request.formData()
	const of = (k: string) => String(form.get(k) ?? '')
	const number = of('id'), member = of('member')
	if (!UUID.test(number)) return no(400, 'That did not work.')
	// A guest's session in an answer of its own: if the post's answer is lost, the same guest sends it again.
	const begin = async () => {
		await ensureSessionFetch(event)
		return json({ code: 'session', error: '' } satisfies Said)
	}
	try {
		if (!hasSession(event.cookies)) return member ? no(401, refusal(401), 'login') : await begin()
		const f = fetcher(event), me = await getMe(f)
		if (!me) return member ? no(401, refusal(401), 'login') : await begin()
		if ((me.isAnonymous ? '' : me.user.id) !== member) return no(409, 'This is from another account.', 'other')
		for (const was of form.getAll('was').map(String).filter((k) => UUID.test(k))) {
			const had = await posted(f, was)
			if (had.known) return no(409, 'It went out before you changed it.', 'changed', had.id ? `/post/${encodeURIComponent(had.id)}` : undefined)
		}
		// Before anything is uploaded or read: both count against a limit.
		if (form.has('tried')) {
			const had = await posted(f, number)
			if (had.known) return out({ id: had.id ?? null, held: false, missed: [] })
		}
		const { type, missing } = readNew(form)
		if (missing) return no(400, missing)
		const read = async (): Promise<Response | null> => {
			const looked = await lookUpPage(f, of('url'))
			if (looked.kind === 'refused') return no(422, looked.why)
			for (const k of ['card', 'url', 'post']) form.delete(k)
			if (looked.kind === 'post') form.set('post', looked.id)
			else if (looked.kind === 'bare') form.set('url', looked.url)
			else if (looked.card.id) form.set('card', looked.card.id)
			else form.set('url', looked.card.url)
			return null
		}
		const address = of('url')
		if (POST_TYPES[type].about && address && !of('card') && !of('post')) {
			const refused = await read()
			if (refused) return refused
		}
		try {
			return out(await publishNew(event, form, number))
		} catch (err) {
			if ((err as Error).message !== AGAIN || !address) throw err
			form.set('url', address)
			return (await read()) ?? out(await publishNew(event, form, number))
		}
	} catch (err) {
		const { status, message, code, id, picture } = err as Error & { status?: number; code?: string; id?: string; picture?: boolean }
		if (status === 401) return no(401, refusal(401), 'login')
		if (code === 'response') return no(409, 'That interaction is no longer shown. Send again to reply to the post.', 'response')
		if (code === 'had') return no(409, `You have a ${of('type')} of that already, with words. You can change them there.`, 'had', `/post/${encodeURIComponent(id ?? '')}`)
		// It waits until there is room: each try uploads its pictures, which count for a day.
		if (code === 'full' || (picture && status === 409)) return no(409, message, 'full')
		if (message === AGAIN) return no(400, 'That page has to be read again.')
		// In the words of New (routes/new).
		return no(status ?? 503, of('type') === 'event' && code && EVENT_REFUSED[code] ? EVENT_REFUSED[code] : code ? refusal(status, code) : sentence(status, message, picture))
	}

	// Without an id and not held: it had arrived before and went to review then. Where it is now is not known.
	function out({ id, held, missed }: Pick<CreatedPost, 'id' | 'held' | 'missed'>) {
		const { type } = readNew(form), shared = of('shared')
		if (shared && POST_TYPES[type].about && type !== 'rsvp') event.cookies.set(SHARED, type, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: COOKIE_AGE })
		const at = id ? (shared ? `/share/done?id=${encodeURIComponent(id)}` : `/post/${encodeURIComponent(id)}`) : held ? (shared ? '/share/done?held=1' : '/?held=1') : '/'
		return json({ ok: true, id, held, location: tellMissed(at, missed) } satisfies Said)
	}
}
