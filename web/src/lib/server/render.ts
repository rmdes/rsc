import { linkTags } from '@rsc/render/src/hashtags.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import type { ThreadReply } from '#lib/types.ts'

// The XSS gate, and the choice of path through it, live in render/src/render.ts
// (@rsc/render). This is web's only source of display HTML.
export { renderPostHtml }

// As a page shows a post: its hashtags are links here. Our feeds say the text without them (core/src/domain/feed.ts).
export const shownHtml = (post: Parameters<typeof renderPostHtml>[0]): string => linkTags(renderPostHtml(post))

export function enrichEntries<T extends { content: string; contentMarkdown?: string | null; source: 'local' | 'remote' }>(entries: T[]): (T & { contentHtml: string })[] {
	return entries.map((e) => ({ ...e, contentHtml: shownHtml(e) }))
}

// A stranger's page, so through the gate like any remote post. The raw text stays here.
export function enrichReplies(replies: ThreadReply[]): (ThreadReply & { contentHtml: string })[] {
	return replies.map((r) => ({ ...r, content: '', contentHtml: renderPostHtml({ content: r.content, source: 'remote' }) }))
}
