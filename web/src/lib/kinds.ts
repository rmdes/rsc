import type { IconName } from './Icon.svelte'
import type { Act, PostKind, TimelineEntry } from './types'

// What stands below a name. A note says nothing of itself, and an article has its headline.
export const SAID: Partial<Record<PostKind, { icon: IconName; words: string }>> = {
	reply: { icon: 'reply', words: 'replied' },
	repost: { icon: 'repost', words: 'reposted' },
	like: { icon: 'like', words: 'liked' },
	bookmark: { icon: 'bookmark', words: 'bookmarked' },
	quote: { icon: 'quote', words: 'quoted' },
	video: { icon: 'video', words: 'posted a video' },
	recording: { icon: 'recording', words: 'new recording' },
	photo: { icon: 'photo', words: 'posted a photo' }
}
// How other sites read it.
export const ACT_CLASS: Record<Act['does'], string> = { reply: 'u-in-reply-to', repost: 'u-repost-of', like: 'u-like-of', bookmark: 'u-bookmark-of', quote: 'u-quotation-of' }

// Only a like, bookmark or repost, with no words of its own: there is nothing to answer.
export const isWordless = (post: Pick<TimelineEntry, 'act'>): boolean => !!post.act && !post.act.words && ['like', 'bookmark', 'repost'].includes(post.act.does)
