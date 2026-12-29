import { renderPostHtml } from '@rsc/render/src/render.ts'

// The XSS gate, and the choice of path through it, live in render/src/render.ts
// (@rsc/render). This is web's only source of display HTML.
export { renderPostHtml }

export function enrichEntries<T extends { content: string; contentMarkdown?: string | null; source: 'local' | 'remote' }>(entries: T[]): (T & { contentHtml: string })[] {
	return entries.map((e) => ({ ...e, contentHtml: renderPostHtml(e) }))
}
