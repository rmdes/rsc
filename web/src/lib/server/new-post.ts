import type { RequestEvent } from '@sveltejs/kit'
import { refusal } from '#lib/acts.ts'
import { act, createPost, type CreatedPost } from '#lib/api.ts'
import { eventFrom, isRsvp, whenIn, type EventInfo, type Rsvp, type When } from '#lib/events.ts'
import { POST_TYPES, typeOf, type TypeName } from '#lib/post-types.ts'
import { readCopies } from './networks.ts'
import { sendPictures } from './pictures.ts'
import { ensureSessionFetch, fetcher } from './session.ts'
import { withUnlock } from './unlock.ts'

// What NewFields.svelte sends. missing: what is not filled in, for whoever has no JavaScript.
export function readNew(form: FormData): { type: TypeName; title: string; content: string; answer: Rsvp | undefined; when: When; event: EventInfo | null; missing: string | null } {
	const type = typeOf(form.get('type')), content = String(form.get('content') ?? '').trim(), title = String(form.get('title') ?? '').trim()
	const { about, words } = POST_TYPES[type], said = form.get('answer')
	// A reply to an event can say whether one goes. Then it is an RSVP and needs no words.
	const answer = (type === 'reply' || type === 'rsvp') && isRsvp(said) ? said : undefined
	const when = whenIn((k) => form.get(k)), made = type === 'event' ? readEvent(form) : null
	const missing = type === 'event' && !title ? 'Give your event a name.' : typeof made === 'string' ? made
		: type === 'article' && !title ? 'Give your article a title.'
		: about && !['post', 'card', 'url'].some((n) => form.get(n)) ? 'Enter the address of the page.'
		: type === 'rsvp' && !answer ? 'Choose an answer.'
		: answer && [...form.values()].some((v) => v instanceof File && v.size > 0) ? 'An answer takes no pictures. Take them out, or write a reply without an answer.'
		: words && !content && !answer ? (form.has('event') ? 'Choose an answer or write something.' : 'Write something first.') : null
	return { type, title, content, answer, when, event: typeof made === 'string' ? null : made, missing }
}

// The fields of EventFields.svelte. What is wrong, or null where there are none.
export const readEvent = (form: FormData): EventInfo | string | null =>
	form.has('day') ? eventFrom(whenIn((k) => form.get(k)), { start: String(form.get('zone') ?? ''), end: String(form.get('endZone') ?? '') }) : null

export const NO_ANSWER = 'The server could not be reached. Try again in a moment.'
const TOO_LONG = 'That is too long. A post can have at most 100,000 characters.'

// Core's own words are for programs.
export function sentence(status: number | undefined, message: string, picture = false): string {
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

// Makes the post. Only a post of one's own words may begin a guest's session. once: the number of a draft, for which
// routes/drafts has the session already: if that ends in between, the draft must not go out under a new guest.
export async function publishNew(event: RequestEvent, form: FormData, once?: string): Promise<CreatedPost> {
	const { type, title, content, answer, event: made } = readNew(form), { about, pictures: takes } = POST_TYPES[type]
	const f = once || about || type === 'event' ? fetcher(event) : await ensureSessionFetch(event), own = withUnlock(event, f)
	const pictures = takes && !answer ? await sendPictures(f, form) : undefined
	if (type === 'photo' && !pictures?.length) throw Object.assign(new Error('Add a picture first.'), { status: 400, picture: true })
	const target = ['post', 'card', 'url'].flatMap((n) => (form.get(n) ? [[n, String(form.get(n))]] : []))[0]
	const to = Object.fromEntries(target ? [target] : []) as { post: string } | { card: string } | { url: string }
	const all = { content, pictures, copies: readCopies(form), once }
	const said = (k: string) => String(form.get(k) ?? '') || undefined
	if (!about) return createPost(own, { ...all, ...((type === 'article' || type === 'event') && { title }), ...(made && { event: made }) })
	if (answer) return content ? createPost(own, { ...all, act: { does: 'rsvp', answer, ...to } }) : { held: false, id: (await act(own, 'rsvp', to, all.copies, answer)).id, missed: [] }
	if (type === 'reply') return createPost(own, { ...all, ...('post' in to ? { inReplyTo: to.post, answers: said('answers'), answerThere: said('answerThere') } : { replyPage: to }) })
	if (content) return createPost(own, { ...all, act: { does: type as 'quote', ...to } })
	return { held: false, id: (await act(own, type as 'like', to, all.copies)).id, missed: [] }
}
