import { kindOf } from '@rsc/render/src/enclosure.ts'
import { decodeEntities, plaintext } from '@rsc/render/src/plaintext.ts'
import type { LinkCardInfo, TimelineEntry } from './types'
import { isWeb } from './link'
import { answeredPage } from './wedge'

type Words = Pick<TimelineEntry, 'content' | 'contentHtml'>

// The beginning of a post as plain text, for the views that show no more.
export const excerpt = (post: Words): string => plaintext(post.contentHtml ?? post.content).slice(0, 600)

// What an answer to it is called in Drafts. A like or RSVP has its type beside it there.
export function aboutWords(kind: 'reply' | 'quote' | 'act', name: string, text: string): string {
	const first = text.trim().slice(0, 80)
	return `${{ reply: 'Reply to ', quote: 'Quote of ', act: '' }[kind]}${name}${first && `: ${first}`}`
}

// The same words with the links that stand in them.
export interface Piece { text: string; href?: string; tag?: true } // tag: one of ours, see TagMenu.svelte
export function pieces(post: Words): Piece[] {
	const out: Piece[] = []
	let href: string | undefined, tag = false, room = 600, spaced = true
	for (const part of (post.contentHtml ?? post.content).split(/(<a\s[^<>]*>|<\/a>)/i)) {
		if (room <= 0) break
		if (/^<\/?a[\s>]/i.test(part)) {
			const to = decodeEntities(/\shref="([^"]*)"/i.exec(part)?.[1] ?? '')
			// Without contentHtml nothing was sanitized, so nothing becomes a link.
			href = post.contentHtml !== undefined && (isWeb(to) || /^\/(?![/\\])/.test(to)) ? to : undefined
			tag = href !== undefined && part.endsWith(' rel="tag">')
			continue
		}
		let text = plaintext(`x${part}x`).slice(1, -1) // keeps the space at its ends
		if (spaced) text = text.trimStart()
		if (!text) continue
		spaced = text.endsWith(' ')
		text = text.slice(0, room)
		room -= text.length
		out.push(href ? { text, href, ...(tag && { tag }) } : { text })
	}
	return out
}

// Whether a post is probably cut in the shortened view. The browser measures it afterwards.
export const isLong = (post: Words): boolean => /<(img|pre|table)/.test(post.contentHtml ?? '') || excerpt(post).length > 300

// The first picture of a post itself. contentHtml is the sanitizer's, so its quoting is known.
export function firstPicture(post: Pick<TimelineEntry, 'enclosures' | 'contentHtml'>): string | null {
	const attached = post.enclosures?.find((e) => kindOf(e.mimeType, e.url) === 'image' && (e.url.startsWith('https://') || e.url.startsWith('/pictures/')))
	if (attached) return attached.url
	const inText = /<img [^<>]*?src="(https:\/\/[^"]+)"/.exec(post.contentHtml ?? '')
	return inText ? decodeEntities(inText[1]) : null
}

// The card of the page a post points to, if it is shown at all. `me`: whether the reader wants these.
export function linkCard(post: TimelineEntry, me: { linkCards?: boolean } | null | undefined): LinkCardInfo | null {
	return post.linkCard && isWeb(post.linkCard.url) && !answeredPage(post) && me?.linkCards !== false ? post.linkCard : null
}
export const cardPicture = (card: LinkCardInfo | null): string | null => (card?.picture?.startsWith('https://') ? card.picture : null)
