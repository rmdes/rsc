import { createHash } from 'node:crypto'
import { cardText, cut, nameCard } from '@rsc/render/src/card-text.ts'
import type { PageMeta, TimelineEntry } from '#lib/types.ts'

// A new address for a changed card: apps keep a preview picture for as long as its
// address stays the same. Core ignores the value.
const version = (...parts: (string | null)[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 10)

export function postMeta(post: (TimelineEntry & { contentHtml: string }) | undefined, siteName: string): PageMeta {
	if (!post || post.placeholder) return { title: `Conversation — ${siteName}`, noindex: true }
	const author = post.author.displayName
	const t = cardText({ title: post.title, author, html: post.contentHtml, enclosures: post.enclosures, siteName })
	return {
		title: `${t.headline} — ${siteName}`,
		ogTitle: t.ogTitle,
		description: t.description,
		type: 'article',
		...(t.drawable ? { image: `/post/${encodeURIComponent(post.id)}/card.jpg?v=${version(author, t.body, siteName, t.photo)}`, alt: `${author}: ${t.body}` } : {}),
		...(post.source === 'remote' && post.url ? { canonical: post.url } : {})
	}
}

// A person or a publisher. `path` is their page; `line` is the small line on the card.
export function nameMeta(p: { title: string; name: string; line: string; path: string; bio?: string }, siteName: string): PageMeta {
	const card = nameCard({ name: p.name, line: p.line, siteName })
	return {
		title: `${p.title} — ${siteName}`,
		ogTitle: p.name,
		description: p.bio ? cut(p.bio.replace(/\s+/g, ' '), 200) : `Posts by ${p.name} on ${siteName}`,
		type: 'profile',
		...(card.drawable ? { image: `${p.path}/card.jpg?v=${version(p.line, card.body, siteName, null)}`, alt: p.name } : {})
	}
}
