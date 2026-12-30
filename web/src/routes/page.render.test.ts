/// <reference path="../../../core/src/domain/mf2tojf2.d.ts" />
import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import type { TimelineEntry } from '#lib/types.ts'
import { mf2 } from 'microformats-parser'
import { discoverFeed } from '../../../core/src/domain/discovery.ts'

// SvelteKit virtual modules the home page's import graph pulls in ($effect's
// SSE stream never runs during SSR, but the module-level imports still need
// to resolve). Test-only stubs, not deps — same pattern as thread.render.test.ts.
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))

const { default: Page } = await import('./+page.svelte')

const post = (over: Partial<TimelineEntry> & { contentHtml?: string } = {}): TimelineEntry & { contentHtml?: string } => ({
	id: 'p1',
	title: null,
	content: 'hello',
	contentHtml: '<p>hello</p>',
	url: null,
	publishedAt: '2026-07-20T00:00:00.000Z',
	source: 'local',
	author: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' },
	...over
})

const baseData = (over: Record<string, unknown> = {}) => ({
	timeline: [post()],
	nextCursor: null,
	isFirstPage: true,
	site: { name: 'RSC', description: '', imageUrl: null },
	peers: [],
	tab: 'local',
	tabLabels: { local: 'Local' },
	tabSubtitles: { local: 'local posts' },
	coreDown: false,
	...over
})

test('Edit is present for an own post owned by the viewer', () => {
	const ordinary = post()
	const data = baseData({ timeline: [ordinary], me: { user: ordinary.author, isAnonymous: false } })
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('/post/p1/edit')
})

// Coverage gap: nothing asserted the moderation category <select> renders on
// the inline Remove forms — deleting it would leave the suite green while
// every admin removal 400s (core's DELETE /admin/posts/:id requires
// {category, note?}), the same class of bug this branch's Critical fixed.
test('an admin removing someone else\'s post gets a category select', () => {
	const other = post({ author: { id: 'u2', handle: 'bob', displayName: 'Bob', kind: 'local' } })
	const data = baseData({ timeline: [other], me: { user: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' }, isAnonymous: false, isAdmin: true } })
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('name="category"')
	expect(body).toContain('remove-cat-p1')
})

test('the author\'s own plain Remove has no category select', () => {
	const ordinary = post()
	const data = baseData({ timeline: [ordinary], me: { user: ordinary.author, isAnonymous: false } })
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('name="category"')
})

test('waiting posts render with a plain delete form, and the flash says who can see them', () => {
	const held = [{ id: 'h1', content: '<img src=x> [a](https://b.test)', inReplyToId: 'p9', createdAt: '2026-12-28T00:00:00.000Z' }]
	const { body } = render(Page, { props: { data: baseData({ held, heldFlash: true }), form: null } } as never)
	expect(body).toContain('Your post is waiting for review. Only you can see it.')
	expect(body).toContain('action="?tab=local&amp;/deleteHeld"')
	expect(body).toContain('name="id" value="h1"')
	expect(body).toContain('href="/post/p9"')
	expect(body).toContain('&lt;img src=x> [a](https://b.test)</pre>')
	expect(body).not.toContain('<img')
	expect(body).toContain('aria-label="Your waiting post 1"')
	expect(body).toContain('aria-label="Confirm delete your waiting post 1"')
	expect(render(Page, { props: { data: baseData({ held: [], heldFlash: false }), form: null } } as never).body).not.toContain('aiting for review')
})

test('other sites read the timeline as one feed of its posts', () => {
	const timeline = [
		post({ title: 'Monday', editedAt: '2026-07-21T00:00:00.000Z', replyCount: 2 }),
		post({ id: 'p2', source: 'remote', url: 'https://far.example/2', contentHtml: '<p>from far</p>', author: { id: 'f', handle: '', displayName: 'Far', kind: 'remote' }, publisherId: 'pub', sourceFeedUrl: 'https://far.example/feed' }),
		post({ id: 'p3', contentHtml: '<p>an answer</p>', inReplyTo: 'https://far.example/1', replyAddress: 'https://far.example/1', replyContextAuthor: 'Far' }),
		post({ id: 'p4', source: 'remote', url: 'javascript:alert(1)', contentHtml: '<p>odd</p>', author: { id: 'o', handle: '', displayName: 'Odd', kind: 'remote' } })
	]
	const read = (posts: TimelineEntry[]) => {
		const { head, body } = render(Page, { props: { data: baseData({ timeline: posts, peers: [{ feedUrl: 'https://peer.example/feed' }] }), form: null } } as never)
		return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
	}
	const html = read(timeline)
	const items = mf2(html, { baseUrl: 'https://rsc.test/' }).items
	expect(items.map((i) => i.type)).toEqual([['h-feed']])
	const entries = items[0].children!
	expect(entries.map((i) => i.type)).toEqual(timeline.map(() => ['h-entry']))
	expect(entries[0].properties).toMatchObject({ name: ['Monday'], url: ['https://rsc.test/post/p1'], updated: ['2026-07-21T00:00:00.000Z'], author: [{ type: ['h-card'], properties: { name: ['Alice'], url: ['https://rsc.test/u/alice'] } }] })
	expect(entries[1].properties).toMatchObject({ url: ['https://far.example/2'], author: [{ properties: { name: ['Far'], url: ['https://rsc.test/p/pub'] } }] })
	expect(entries[1].properties.name).toBeUndefined()

	expect(discoverFeed(html, 'https://rsc.test/').hentries).toMatchObject([
		{ title: 'Monday', content: 'hello', url: 'https://rsc.test/post/p1', publishedAt: '2026-07-20T00:00:00.000Z', inReplyTo: null },
		{ title: null, content: 'from far', url: 'https://far.example/2' },
		{ title: null, content: 'an answer', url: 'https://rsc.test/post/p3', inReplyTo: 'https://far.example/1' },
		{ title: null, content: 'odd', url: null }
	])
	expect(html).not.toContain('javascript:')
	expect(discoverFeed(read([post()]), 'https://rsc.test/').hentries).toHaveLength(1)
})

test('registered members find the way to reply to a web page below the composer', () => {
	const shown = (isAnonymous: boolean) => render(Page, { props: { data: baseData({ me: { user: post().author, isAnonymous } }), form: null } } as never).body
	expect(shown(false)).toMatch(/<a[^>]* href="\/reply"[^>]*>Reply to a web page<\/a>/)
	expect(shown(true)).not.toContain('/reply"')
})

const address = 'https://jane.example/moving'
const card = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving day', summary: 'Boxes everywhere.', author: { name: 'Jane Doe', url: 'https://jane.example/' }, authorPhoto: true, picture: true }
const answer = (over: Partial<TimelineEntry> = {}) => post({ replyAddress: address, pageCard: card, contentHtml: '<p>I agree</p>', ...over })
const home = (over: Record<string, unknown>) => render(Page, { props: { data: baseData(over), form: null } } as never).body
const replies = (body: string) => mf2(body, { baseUrl: 'https://rsc.test/' }).items[0].children![0].properties['in-reply-to']

test('a post that answers a web page shows its card, which is its only in-reply-to', () => {
	const body = home({ timeline: [answer()] })
	expect(replies(body)).toMatchObject([{ type: ['h-cite'], properties: { url: [address], name: ['Moving day'], author: [{ type: ['h-card'], properties: { name: ['Jane Doe'] } }] } }])
	expect(body.indexOf('Moving day')).toBeLessThan(body.indexOf('I agree'))
	expect(body).not.toContain('in reply to ↗')
	expect(discoverFeed(body, 'https://rsc.test/').hentries).toMatchObject([{ content: 'I agree', inReplyTo: address }])
})

test('without a card the address stands there, with its query', () => {
	const url = 'https://jane.example/?p=12&q=<b>'
	const body = home({ timeline: [answer({ replyAddress: url, pageCard: null })] })
	expect(replies(body)).toMatchObject([{ type: ['h-cite'], properties: { url: [url] } }])
	expect(body).toContain('>jane.example?p=12&amp;q=%3Cb%3E</a>')
})

test('what a stranger wrote on a card stays text', () => {
	const evil = '<img src=x onerror=alert(1)>{@html}'
	const body = home({ timeline: [answer({ pageCard: { ...card, title: evil, summary: evil, site: evil, author: { name: evil, url: 'javascript:alert(1)' }, authorPhoto: false, picture: false } })] })
	expect(body).not.toMatch(/<img|javascript:/)
	expect(body).toContain('&lt;img src=x onerror=alert(1)>')
})

test('a waiting post shows the card or the address it answers, its pictures inside the page', () => {
	const held = [
		{ id: 'h1', content: 'one', inReplyToId: null, createdAt: '', page: { url: address, card, authorPhoto: 'data:image/jpeg;base64,AAAA', picture: 'data:image/jpeg;base64,BBBB' } },
		{ id: 'h2', content: 'two', inReplyToId: null, createdAt: '', page: { url: 'https://bare.example/x', card: null, authorPhoto: null, picture: null } }
	]
	const body = home({ timeline: [], held })
	expect(body).toContain('src="data:image/jpeg;base64,AAAA"')
	expect(body).toContain('src="data:image/jpeg;base64,BBBB"')
	expect(body).not.toContain('/page-card/')
	expect(body).toContain('href="https://bare.example/x"')
	expect(body.indexOf('Moving day')).toBeLessThan(body.indexOf('>one</pre>'))
	expect(body).not.toMatch(/u-in-reply-to/)
})

test('a note with no author is not named after the whole card', () => {
	const body = home({ timeline: [answer({ pageCard: { ...card, title: null, author: null, authorPhoto: false } })] })
	expect(replies(body)).toMatchObject([{ properties: { url: [address], content: ['Boxes everywhere.'] } }])
	expect((replies(body)![0] as { properties: object }).properties).not.toHaveProperty('name')
})

test('the answer to an address that is no feed stands above the timeline, with the address back in the field', () => {
	const me = { user: { id: 'u9', handle: 'me', displayName: 'Me', kind: 'local' }, isAnonymous: false }
	const form = { url: 'a.test', answer: { reason: 'not_a_feed', status: null, canForce: false, choices: [], more: false } }
	const { body } = render(Page, { props: { data: baseData({ me }), form } } as never)
	expect(body.indexOf('RSC found no feed on it.')).toBeGreaterThan(0)
	expect(body.indexOf('RSC found no feed on it.')).toBeLessThan(body.indexOf('class="timeline'))
	const field = body.match(/<input id="sub-url"[^>]*>/)![0]
	expect(field).toContain('value="a.test"')
	expect(field).toContain('type="text"')
})
