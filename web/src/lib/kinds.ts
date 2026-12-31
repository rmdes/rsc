import type { IconName } from './Icon.svelte'
import { ANSWERS } from './events'
import type { Act, PostKind, TimelineEntry } from './types'

// What stands below a name. A note says nothing of itself, and an article has its headline.
// of: in one line with the name of what it is about, where that needs another word.
export type Said = { icon: IconName; words: string; of?: string }
const SAID: Partial<Record<PostKind, Said>> = {
	reply: { icon: 'reply', words: 'replied' },
	repost: { icon: 'repost', words: 'reposted' },
	like: { icon: 'like', words: 'liked' },
	bookmark: { icon: 'bookmark', words: 'bookmarked' },
	quote: { icon: 'quote', words: 'quoted' },
	video: { icon: 'video', words: 'posted a video' },
	recording: { icon: 'recording', words: 'new recording' },
	photo: { icon: 'photo', words: 'posted a photo' },
	event: { icon: 'event', words: 'posted an event' }
}
export function saidOf(kind: PostKind, act?: Act | null): Said | undefined {
	const goes = kind === 'rsvp' && ANSWERS.find((a) => a.is === act?.answer)
	return goes ? { icon: 'event', words: goes.said, of: goes.of } : SAID[kind]
}
// How other sites read it.
export const ACT_CLASS: Record<Act['does'], string> = { reply: 'u-in-reply-to', repost: 'u-repost-of', like: 'u-like-of', bookmark: 'u-bookmark-of', quote: 'u-quotation-of', rsvp: 'u-in-reply-to' }

// Only a like, bookmark, repost or RSVP, with no words of its own: there is nothing to answer.
export const isWordless = (post: Pick<TimelineEntry, 'act'>): boolean => !!post.act && !post.act.words && ['like', 'bookmark', 'repost', 'rsvp'].includes(post.act.does)
