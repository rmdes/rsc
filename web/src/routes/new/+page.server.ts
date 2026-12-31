import { fail, redirect } from '@sveltejs/kit'
import { refusal } from '#lib/acts.ts'
import { getMe, lookUpPage, type LookedUp } from '#lib/api.ts'
import { EVENT_REFUSED } from '#lib/events.ts'
import { POST_TYPES, SHARED, typeOf } from '#lib/post-types.ts'
import { COOKIE_AGE } from '#lib/remember.ts'
import { keepAfter, waitsFor } from '#lib/server/after.ts'
import { tellMissed } from '#lib/server/networks.ts'
import { publishNew, readNew } from '#lib/server/new-post.ts'
import { fetcher, hasSession } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

const NO_ANSWER = 'The server could not be reached. Try again in a moment.'
const TOO_LONG = 'That is too long. A post can have at most 100,000 characters.'

// Core's own words are for programs.
function sentence(status: number | undefined, message: string, picture = false): string {
	if (picture && status !== 401) return message // names the picture and why it was refused
	if (!status) return NO_ANSWER
	if (status >= 500) return 'Something went wrong on the server. Try again in a moment.'
	if (status === 401) return 'You are no longer logged in. Log in in another tab, then publish again.'
	if (status === 413 || message === 'content invalid') return TOO_LONG
	if (message === 'unknown post' || message === 'post invalid') return refusal(404)
	if (message === 'replyPage invalid') return 'RSC cannot use that address. Use another one.'
	if (message === 'registration required') return 'Register to answer pages on other sites.'
	return message
}

// Reads a page someone else may have chosen, just by being opened. Hence only for members,
// and core counts it against their hour. Pointing at a link to here makes a data request:
// that only fills in the address, wherever on the site a stranger's link stands. So does
// anything else that is no page: a post may hold <img src="/new?type=reply&to=…">.
export const load: PageServerLoad = async ({ url, cookies, fetch, parent, isDataRequest, request }) => {
	const type = typeOf(url.searchParams.get('type'))
	const to = url.searchParams.get('to')?.trim() ?? ''
	// Set by routes/share, but anybody can write such a link: the page says of its text that it was shared, or it would look like one's own.
	const shared = url.searchParams.get('shared') === '1'
	const page = {
		type, to, origin: url.origin, looked: null as LookedUp | null, shared, again: shared && url.searchParams.has('again'),
		text: shared && !POST_TYPES[type].about ? (url.searchParams.get('text') ?? '') : '', cut: shared && url.searchParams.has('cut')
	}
	// One's own words need no page and no account: the page says itself who may write.
	if (!POST_TYPES[type].about) return { ...page, who: 'member' as const }
	// Old browsers do not send the header.
	const real = !isDataRequest && (request.headers.get('sec-fetch-dest') ?? 'document') === 'document'
	// What was shared opens again after logging in (routes/share does the same). `back`: false if it cannot, the address being too long.
	const loggedOff = <W extends 'out' | 'guest'>(who: W) => {
		const keeps = shared && !!to && real
		if (keeps) keepAfter(cookies, '/share?', new URLSearchParams({ url: to, type }))
		return { ...page, who, back: keeps && waitsFor(cookies) === 'share' }
	}
	if (!hasSession(cookies)) return loggedOff('out')
	const authed = fetcher({ fetch, url, cookies })
	let { me } = await parent()
	// The layout does not say whether the session has ended or core did not answer.
	try {
		me ??= await getMe(authed)
	} catch {
		return { ...page, who: 'down' as const }
	}
	if (!me) return loggedOff('out')
	if (me.isAnonymous) return loggedOff('guest')
	if (!to || !real) return { ...page, who: 'member' as const }
	const looked = await lookUpPage(authed, to)
		.catch((): LookedUp => ({ kind: 'refused', why: NO_ANSWER }))
	// After a refused reply its text is only in the answer to this request, or in the draft of the page that was shared.
	if (looked.kind === 'post' && type === 'reply' && request.method !== 'POST' && !page.again) redirect(303, `/post/${encodeURIComponent(looked.id)}#reply`)
	return { ...page, who: 'member' as const, looked }
}

export const actions = {
	// For the "New post" window (lib/ComposerDialog.svelte), which shows the card itself.
	look: async ({ request, url, cookies, fetch }) => {
		const to = String((await request.formData()).get('to') ?? '').trim()
		if (!to) return fail(400, { error: 'Enter the address of the page.' })
		if (!hasSession(cookies)) return fail(401, { error: sentence(401, '') })
		try {
			return { looked: await lookUpPage(fetcher({ fetch, url, cookies }), to) }
		} catch (err) {
			const { status, message } = err as Error & { status?: number }
			return fail(status ?? 503, { error: sentence(status, message) })
		}
	},
	publish: async (event) => {
		const { request, url } = event
		const form = await request.formData()
		const { type, title, content, answer, when, missing } = readNew(form)
		const kept = { type, title, content, answer, when, again: false }
		if (missing) return fail(400, { error: missing, ...kept })
		let done: Awaited<ReturnType<typeof publishNew>>
		try {
			done = await publishNew(event, form)
		} catch (err) {
			const { status, message, picture, code, id } = err as Error & { status?: number; picture?: boolean; code?: string; id?: string }
			// 409 also says that ten posts wait already. The form is a plain one, so this load
			// runs again and reads the page anew; what comes next depends on what it finds.
			if (status === 409 && message === 'that page has to be read again') return fail(409, { error: 'That page has to be read again.', ...kept, again: true })
			if (code === 'had') return fail(409, { error: `You have a ${type} of that already, with words. You can change them there.`, ...kept, had: id })
			return fail(status && status < 500 ? 400 : 500, { error: type === 'event' && code && EVENT_REFUSED[code] ? EVENT_REFUSED[code] : code ? refusal(status, code) : sentence(status, message, picture), ...kept })
		}
		if (url.searchParams.get('shared') === '1') {
			// Not an RSVP: the next page is hardly an event too.
			if (POST_TYPES[type].about && type !== 'rsvp') event.cookies.set(SHARED, type, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: COOKIE_AGE })
			redirect(303, tellMissed(done.id ? `/share/done?id=${encodeURIComponent(done.id)}` : '/share/done?held=1', done.missed))
		}
		// The mark lets the layout forget the draft.
		redirect(303, tellMissed(done.id ? `/post/${encodeURIComponent(done.id)}?replied=1` : '/?held=1&replied=1', done.missed))
	}
} satisfies Actions
