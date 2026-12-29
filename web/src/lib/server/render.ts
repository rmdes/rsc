import { renderPostHtml } from '@rsc/render/src/render.ts'
import type { ThreadReply } from '#lib/types.ts'

// The XSS gate, and the choice of path through it, live in render/src/render.ts
// (@rsc/render). This is web's only source of display HTML.
export { renderPostHtml }

export function enrichEntries<T extends { content: string; contentMarkdown?: string | null; source: 'local' | 'remote' }>(entries: T[]): (T & { contentHtml: string })[] {
	return entries.map((e) => ({ ...e, contentHtml: renderPostHtml(e) }))
}

// A stranger's page, so through the gate like any remote post. The raw text stays here.
export function enrichReplies(replies: ThreadReply[]): (ThreadReply & { contentHtml: string })[] {
	return replies.map((r) => ({ ...r, content: '', contentHtml: renderPostHtml({ content: r.content, source: 'remote' }) }))
}
