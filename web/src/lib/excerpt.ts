import { kindOf } from '@rsc/render/src/enclosure.ts'
import { decodeEntities, plaintext } from '@rsc/render/src/plaintext.ts'
import type { LinkCardInfo, TimelineEntry } from './types'
import { isWeb } from './link'
import { answeredPage } from './wedge'

type Words = Pick<TimelineEntry, 'content' | 'contentHtml'>

// The beginning of a post as plain text, for the views that show no more.
export const excerpt = (post: Words): string => plaintext(post.contentHtml ?? post.content).slice(0, 600)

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
