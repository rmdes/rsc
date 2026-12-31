import type { IconName } from './Icon.svelte'

// What can be made with New. The type is picked first and decides the fields (plan 2026-12-31-own-site).
// about: it is about a page or post, whose address comes first. words: whether it can go out without any.
export interface PostType { label: string; icon: IconName; send: string; about: boolean; words: boolean; placeholder: string; pictures: boolean }
const t = (label: string, icon: IconName, send: string, over: Partial<PostType> = {}): PostType => ({ label, icon, send, about: false, words: true, placeholder: "what's happening?", pictures: true, ...over })
const act = { about: true, words: false, pictures: false, placeholder: 'a few words, if you like' }
export const POST_TYPES = {
	note: t('Note', 'note', 'Post'),
	article: t('Article', 'article', 'Publish article', { placeholder: 'write your article' }),
	photo: t('Photo', 'photo', 'Post photo', { words: false, placeholder: 'a few words, if you like' }),
	reply: t('Reply', 'reply', 'Publish reply', { about: true, placeholder: 'write a reply' }),
	quote: t('Quote', 'quote', 'Publish quote', { about: true, placeholder: 'say something about it' }),
	event: t('Event', 'event', 'Publish event', { words: false, placeholder: 'what is it about?' }),
	rsvp: t('RSVP', 'rsvp', 'Send answer', act),
	repost: t('Repost', 'repost', 'Repost', act),
	like: t('Like', 'like', 'Like', act),
	bookmark: t('Bookmark', 'bookmark', 'Bookmark (public)', act)
} as const satisfies Record<string, PostType>
export type TypeName = keyof typeof POST_TYPES
export const typeOf = (v: unknown): TypeName => (typeof v === 'string' && Object.hasOwn(POST_TYPES, v) ? (v as TypeName) : 'note')

// Core refuses the others too. Somebody who waits for approval may write and answer, and no more.
export function typesFor(me: { isAnonymous: boolean; isWaiting?: boolean; pictures?: unknown } | null | undefined): TypeName[] {
	const all = Object.keys(POST_TYPES) as TypeName[]
	const member = !!me && !me.isAnonymous
	return all.filter((n) => (n === 'event' ? member && !me.isWaiting : POST_TYPES[n].about ? member && (n === 'reply' || !me.isWaiting) : n !== 'photo' || !!me?.pictures))
}
export const SHARED = 'rsc.shared' // cookie: the type a page was last shared as
