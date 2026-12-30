import { beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { mf2 } from 'microformats-parser'
import type { LinkCardInfo, TimelineEntry } from './types.ts'
import { logicalToEntry, type LogicalItemDto } from './logical-types.ts'

const at = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown> } }))
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, afterNavigate: () => {}, goto: () => {}, invalidate: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => at)

const { default: LinkCard } = await import('./LinkCard.svelte')
const { default: ReplyTree } = await import('./ReplyTree.svelte')
const { default: Home } = await import('../routes/+page.svelte')
const { default: Profile } = await import('../routes/u/[handle]/+page.svelte')
const { default: Following } = await import('../routes/u/[handle]/following/+page.svelte')
const { default: ForYou } = await import('../routes/for-you/+page.svelte')
const { default: Publisher } = await import('../routes/p/[publisherId]/+page.svelte')
const { default: Thread } = await import('../routes/post/[id]/+page.svelte')

const own: LinkCardInfo = { kind: 'own', url: 'https://port.example/bridge?a=1&b=2', site: 'port.example', title: 'Bridge open', summary: 'Trams run again from Monday.', picture: '2026-12-30T10:00:00.000Z' }
const link: LinkCardInfo = { kind: 'link', url: 'https://fern.example/uncurl', site: 'fern.example', title: 'How ferns uncurl', summary: 'Pressure opens the leaf.', picture: '2026-12-30T10:00:00.000Z' }
const ann = { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' as const }
const post = (over: Partial<TimelineEntry> = {}): TimelineEntry => ({
	id: 'p1', title: null, content: 'my text', contentHtml: '<p>my text</p>', url: null, publishedAt: '2026-12-30T00:00:00.000Z', source: 'local', author: ann, linkCard: link, ...over
})
const card = (over: Partial<TimelineEntry> = {}, props: object = {}) => render(LinkCard, { props: { post: post(over), ...props } }).body
const words = (html: string) => html.replace(/<!--.*?-->/gs, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

beforeEach(() => { at.page.data = { me: null } })

test('the post\'s own page: host, summary and a picture that leads there; no title, no label', () => {
	const html = card({ title: 'Bridge open', linkCard: own })
	expect(words(html)).toBe('port.example Trams run again from Monday.')
	const a = html.match(/<a [^>]*>/g)!
	expect(a).toHaveLength(1)
	for (const part of ['href="https://port.example/bridge?a=1&amp;b=2"', 'rel="nofollow noopener"', 'aria-label="Open the page at port.example"']) expect(a[0]).toContain(part)
	expect(html).toMatch(/<a [^>]*>\s*<img [^>]*src="\/link-card\/p1\/picture\.jpg\?v=2026-12-30T10%3A00%3A00\.000Z"/)
	expect(card({ linkCard: { ...own, summary: null } })).toContain('<img')
	expect(card({ linkCard: { ...own, picture: null } })).not.toMatch(/<img|<a /)
})

test('a page a post links to: label, host, title as the only link, summary, picture', () => {
	const html = card()
	expect(words(html)).toBe('Link fern.example How ferns uncurl Pressure opens the leaf.')
	const a = html.match(/<a [^>]*>/g)!
	expect(a).toHaveLength(1)
	for (const part of ['href="https://fern.example/uncurl"', 'rel="nofollow noopener"']) expect(a[0]).toContain(part)
	expect(html).toContain('/link-card/p1/picture.jpg?v=')
	expect(words(card({ linkCard: { ...link, title: null } }))).toBe('Link fern.example Pressure opens the leaf.')
})

test('what a stranger\'s page says stays text, and leads only to the web', () => {
	const evil = '"><img src=x onerror=alert(1)>{@html}**b**'
	for (const kind of ['own', 'link'] as const) {
		const html = card({ linkCard: { kind, url: 'https://e.example/"><script>', site: evil, title: evil, summary: evil, picture: '"><script>' } })
		expect(html).toContain('&lt;img src=x onerror=alert(1)>')
		expect(html.match(/<img/g)).toHaveLength(1)
		expect(html).not.toContain('<script')
		expect(card({ linkCard: { ...own, kind, url: 'javascript:alert(1)' } })).not.toContain('page-card')
	}
})

test('nothing without a card, nor below the card of the page a post answers', () => {
	expect(card({ linkCard: null })).not.toContain('<div')
	expect(card({ linkCard: undefined })).not.toContain('<div')
	expect(card({ replyAddress: 'https://jane.example/1' })).not.toContain('<div')
	expect(card({ replyAddress: 'https://rsc.test/post/a', inReplyToPostId: 'a' })).toContain('How ferns uncurl')
})

test('a member who switched them off sees none; visitors and guests do', () => {
	at.page.data = { me: { user: ann, isAnonymous: false, linkCards: false } }
	expect(card()).not.toContain('<div')
	for (const me of [null, { user: ann, isAnonymous: true, linkCards: true }, { user: ann, isAnonymous: false }]) {
		at.page.data = { me }
		expect(card()).toContain('How ferns uncurl')
	}
})

test('an admin gets a link to the admin page of the post, not the form', () => {
	at.page.data = { me: { user: { ...ann, id: 'admin' }, isAnonymous: false, linkCards: true, isAdmin: true } }
	for (const source of ['local', 'remote'] as const) {
		const html = card({ source }, { removable: true })
		expect(html).toMatch(/<a class="danger-link[^"]*" href="\/admin\/items\/p1">Remove card<\/a>/)
		expect(html).not.toContain('<form')
	}
	expect(card()).not.toContain('Remove card')
})

test('"Remove card" is offered only where asked for, to the author, as a plain form', () => {
	at.page.data = { me: { user: ann, isAnonymous: false, linkCards: true } }
	const html = card({}, { removable: true })
	expect(html).toMatch(/<form method="POST" action="\?\/removeCard"/)
	expect(html).toContain('<input type="hidden" name="id" value="p1"')
	expect(html).toContain('Remove card')
	expect(card()).not.toContain('Remove card')
	expect(card({ linkCard: null }, { removable: true })).not.toContain('Remove card')
	expect(card({ author: { ...ann, id: 'u2' } }, { removable: true })).not.toContain('Remove card')
	expect(card({ source: 'remote' }, { removable: true })).not.toContain('Remove card')
	at.page.data = { me: null }
	expect(card({}, { removable: true })).not.toContain('Remove card')
})

test('core\'s item brings its card into the page; one without the field has none', () => {
	const dto = { kind: 'logical_item', id: 'i', origin: 'remote', parentResolutionState: 'none', selectedAuthor: ann, enclosures: [], publishedAt: '', conversationReplyCount: 0, classification: { personal: false, federated: false } } as unknown as LogicalItemDto
	expect(logicalToEntry({ ...dto, linkCard: own }).linkCard).toEqual(own)
	expect(logicalToEntry(dto).linkCard).toBeNull()
})

const site = { name: 'RSC', description: '', imageUrl: null }
const stats = { posts: 1, following: 0, followers: 0, kind: 'local' }
const top = post({ id: 'top', linkCard: null, contentHtml: '<p>top text</p>' })
const surfaces: [string, (p: TimelineEntry) => { body: string }][] = [
	['home', (p) => render(Home, { props: { data: { timeline: [p], site, peers: [], tab: 'local', tabLabels: {}, tabSubtitles: {}, me: at.page.data.me }, form: null } } as never)],
	['profile', (p) => render(Profile, { props: { data: { handle: 'ann', displayName: 'Ann', stats, site, timeline: [p] }, form: null } } as never)],
	['following', (p) => render(Following, { props: { data: { handle: 'ann', rows: [], timeline: [p] }, form: null } } as never)],
	['for you', (p) => render(ForYou, { props: { data: { site, entries: [{ why: 'mention', arrivedAt: '', yours: null, post: p }] }, form: null } } as never)],
	['publisher', (p) => render(Publisher, { props: { data: { publisher: { id: 'pub', displayName: 'P', canonicalFeedUrl: 'https://p.example/f' }, timeline: [p] } } } as never)],
	['post page', (p) => render(Thread, { props: { data: { postId: 'p1', rootId: 'p1', thread: [p] }, form: null } } as never)],
	['a reply on its page', (p) => render(Thread, { props: { data: { postId: 'p1', rootId: 'top', thread: [top, { ...p, inReplyToPostId: 'top' }] }, form: null } } as never)],
	['opened thread', (p) => render(ReplyTree, { props: { thread: [{ ...p, inReplyToPostId: 'top' }], parentId: 'top' } })]
]

describe.each(surfaces)('%s', (_name, show) => {
	const remote = () => post({ title: 'Bridge open', source: 'remote', url: own.url, author: { id: 'f', handle: '', displayName: 'Port', kind: 'remote' }, linkCard: own })

	test('the card stands once, right below the text and above what can be done', () => {
		for (const [p, says] of [[post(), 'How ferns uncurl'], [remote(), 'Trams run again']] as const) {
			const { body } = show(p)
			expect(body.split(says)).toHaveLength(2)
			const between = body.slice(body.indexOf('my text'), body.indexOf(says))
			expect(between).toContain('page-card')
			expect(between).not.toMatch(/class="(source|edit|actions)|>Reply</)
		}
	})

	test('a member who switched them off sees none', () => {
		at.page.data = { me: { user: ann, isAnonymous: false, linkCards: false } }
		expect(show(post()).body).not.toContain('page-card')
	})

	test('other sites read the same post with it as without', () => {
		// Without Svelte's markers, which stand in the text the parser gives back.
		const read = (p: TimelineEntry) => mf2(`<html><body>${show(p).body.replaceAll(/<!--.*?-->/gs, '')}</body></html>`, { baseUrl: 'https://rsc.test/' }).items
		for (const p of [post(), remote()]) expect(JSON.stringify(read(p)).replaceAll(/\s+/g, ' ')).toBe(JSON.stringify(read({ ...p, linkCard: null })).replaceAll(/\s+/g, ' '))
	})
})

test('only the post page offers "Remove card", on the post that was asked for', () => {
	at.page.data = { me: { user: ann, isAnonymous: false, linkCards: true } }
	for (const [name, show] of surfaces) expect(show(post()).body.includes('?/removeCard'), name).toBe(['post page', 'a reply on its page'].includes(name))
})
