import type { RequestEvent } from '@sveltejs/kit'
import { act, createPost, type CreatedPost } from '#lib/api.ts'
import { isRsvp, type Rsvp } from '#lib/events.ts'
import { POST_TYPES, typeOf, type TypeName } from '#lib/post-types.ts'
import { readCopies } from './networks.ts'
import { sendPictures } from './pictures.ts'
import { ensureSessionFetch, fetcher } from './session.ts'
import { withUnlock } from './unlock.ts'

// What NewFields.svelte sends. missing: what is not filled in, for whoever has no JavaScript.
export function readNew(form: FormData): { type: TypeName; title: string; content: string; answer: Rsvp | undefined; missing: string | null } {
	const type = typeOf(form.get('type')), content = String(form.get('content') ?? '').trim(), title = String(form.get('title') ?? '').trim()
	const { about, words } = POST_TYPES[type], said = form.get('answer')
	// A reply to an event can say whether one goes. Then it is an RSVP and needs no words.
	const answer = (type === 'reply' || type === 'rsvp') && isRsvp(said) ? said : undefined
	const missing = type === 'article' && !title ? 'Give your article a title.'
		: about && !['post', 'card', 'url'].some((n) => form.get(n)) ? 'Enter the address of the page.'
		: type === 'rsvp' && !answer ? 'Choose an answer.'
		: answer && [...form.values()].some((v) => v instanceof File && v.size > 0) ? 'An answer takes no pictures. Take them out, or write a reply without an answer.'
		: words && !content && !answer ? (form.has('event') ? 'Choose an answer or write something.' : 'Write something first.') : null
	return { type, title, content, answer, missing }
}

// Makes the post. Only a post of one's own words may begin a guest's session.
export async function publishNew(event: RequestEvent, form: FormData): Promise<CreatedPost> {
	const { type, title, content, answer } = readNew(form), { about, pictures: takes } = POST_TYPES[type]
	const f = about ? fetcher(event) : await ensureSessionFetch(event), own = withUnlock(event, f)
	const pictures = takes && !answer ? await sendPictures(f, form) : undefined
	if (type === 'photo' && !pictures?.length) throw Object.assign(new Error('Add a picture first.'), { status: 400, picture: true })
	const target = ['post', 'card', 'url'].flatMap((n) => (form.get(n) ? [[n, String(form.get(n))]] : []))[0]
	const to = Object.fromEntries(target ? [target] : []) as { post: string } | { card: string } | { url: string }
	const all = { content, pictures, copies: readCopies(form) }
	if (!about) return createPost(own, { ...all, ...(type === 'article' && { title }) })
	if (answer) return content ? createPost(own, { ...all, act: { does: 'rsvp', answer, ...to } }) : { held: false, id: (await act(own, 'rsvp', to, all.copies, answer)).id, missed: [] }
	if (type === 'reply') return createPost(own, { ...all, ...('post' in to ? { inReplyTo: to.post } : { replyPage: to }) })
	if (content) return createPost(own, { ...all, act: { does: type as 'quote', ...to } })
	return { held: false, id: (await act(own, type as 'like', to, all.copies)).id, missed: [] }
}
