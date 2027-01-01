import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { mf2 } from 'microformats-parser'
import type { LinkCardInfo, TimelineEntry } from './types.ts'
import { VIEWS } from './views.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))
const { default: Post } = await import('./Post.svelte')

const ann = { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' as const }
const far = { id: 'f', handle: '', displayName: 'Far', kind: 'remote' as const, feedUrl: 'https://far.example/feed' }
const local = { id: 'p1', title: 'Monday', content: 'x', contentHtml: '<p>words</p>', url: null, publishedAt: '2026-07-20T00:00:00.000Z', source: 'local', author: ann } as TimelineEntry
const remote = { ...local, source: 'remote', author: far, publisherId: 'pub', url: 'https://far.example/1' } as TimelineEntry
const html = (props: object) => render(Post as never, { props } as never).body.replace(/<!--.*?-->/g, '')
const PLACES = ['river', 'page', 'reply', 'own'] as const

test('only what is asked for carries microformats', () => {
	for (const at of PLACES) {
		expect(html({ post: remote, at })).not.toMatch(/\b(h-|p-|u-|e-|dt-)[a-z]/)
		expect(html({ post: local, at, mf: 'entry' })).toMatch(/<li class="post person h-entry/)
		expect(html({ post: local, at, mf: 'cite' })).toMatch(/<li class="post person u-comment h-cite/)
	}
})

test('no address but one of the web becomes a link, wherever the post stands', () => {
	for (const at of PLACES) for (const mf of ['entry', null]) expect(html({ post: { ...remote, url: 'javascript:alert(1)' }, at, mf })).not.toContain('javascript:')
})

test('the page of a member or feed names them, so its posts do not', () => {
	expect(html({ post: remote, at: 'own' })).not.toContain('>Far<')
	expect(html({ post: local, at: 'own', mf: 'entry' })).toMatch(/<a class="p-author h-card" href="\/u\/ann" hidden(="")?>Ann<\/a>/)
	expect(html({ post: remote })).toContain('<strong>Far</strong>')
})

test('Edit is for the author, Remove only where the page can do it', () => {
	const me = { user: { id: 'u1' } }
	expect(html({ post: local, me })).toContain('/post/p1/edit')
	expect(html({ post: local, me })).not.toContain('>Remove<')
	expect(html({ post: local, me, remove: '?/x' })).toContain('>Remove<')
	for (const other of [{ user: { id: 'u2' } }, null]) expect(html({ post: local, me: other, remove: '?/x' })).not.toMatch(/\/edit|>Remove</)
})

test('a feed that has an address on the web is one link in the menu, else none', () => {
	expect(html({ post: local })).toContain('href="/u/ann/feed.xml"')
	expect(html({ post: remote })).toContain('href="https://far.example/feed"')
	for (const feedUrl of [null, undefined, 'javascript:alert(1)']) expect(html({ post: { ...remote, author: { ...far, feedUrl } } })).not.toMatch(/Feed of|feed\.xml/)
})

test('the replies are a direct part of the row of actions, which gives them their size', () => {
	expect(html({ post: local, replies: { count: 2, expanded: false, busy: false, toggle: () => {} } })).toMatch(/<div class="actions[^"]*">\s*<a [^>]*href="\/post\/p1#reply"[^>]*aria-label="Reply, 2 replies"/)
})

const long = `<p>${'many words '.repeat(100)}</p><p>the very end</p>`
const picture = { url: 'https://pics.example/own.jpg', mimeType: 'image/jpeg', title: 'Mine', sizeBytes: null, durationSeconds: null }
const sound = { url: 'https://pics.example/s.mp3', mimeType: 'audio/mpeg', title: 'Song', sizeBytes: null, durationSeconds: null }
const pageCard = { id: 'c1', url: 'https://jane.example/1', site: 'jane.example', title: 'Moving day', summary: null, author: null, authorPhoto: false, picture: false }
const link: LinkCardInfo = { kind: 'link', url: 'https://fern.example/a', site: 'fern.example', title: 'Ferns', summary: null, picture: 'https://fern.example/og.jpg' }

test('the whole post is in the page in every view', () => {
	for (const view of VIEWS) for (const post of [local, remote]) {
		const page = html({ post: { ...post, contentHtml: long, enclosures: [picture, sound] }, view, mf: 'entry' })
		for (const part of [long, picture.url, sound.url, 'Monday']) expect(page, view).toContain(part)
	}
})

test('other sites read the same post in every view', () => {
	const read = (props: object) => mf2(`<html><body><ul class="h-feed">${html({ mf: 'entry', ...props })}</ul></body></html>`, { baseUrl: 'https://rsc.test/' }).items[0].children!
	const base = { contentHtml: long, enclosures: [picture, sound], linkCard: link, editedAt: '2026-07-21T00:00:00.000Z' }
	const posts = [
		{ ...local, ...base, replyAddress: 'https://jane.example/1', pageCard, copies: [{ network: 'bluesky', url: 'https://bsky.app/a' }] },
		{ ...local, ...base, title: null, inReplyToPostId: 'x', replyAddress: 'https://rsc.test/post/x' },
		{ ...remote, ...base }, { ...remote, ...base, title: null }, { ...remote, ...base, author: { ...far, person } }
	]
	for (const post of posts) for (const at of ['river', 'own'] as const) {
		const full = read({ post, at, view: 'full' })
		expect(full).toHaveLength(1)
		expect(full[0].type).toEqual(['h-entry'])
		for (const name of ['author', 'content', 'published', 'url', 'photo', 'updated']) expect(full[0].properties[name], name).toHaveLength(1)
		expect(full[0].properties.name).toEqual(post.title ? ['Monday'] : undefined)
		expect(full[0].properties['in-reply-to']?.length).toBe('replyAddress' in post ? 1 : undefined)
		for (const view of VIEWS) expect(read({ post, at, view }), `${view} ${at}`).toEqual(full)
	}
})

const person = { name: 'Far', handle: 'far', site: 'rsc.far.example', picture: 'https://rsc.far.example/u/far/avatar.jpg?v=1', profile: 'https://rsc.far.example/u/far' }
const text = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

test('a person is round, with @handle or the site; a feed is square, with its site', () => {
	const from = (author: object, view = 'full') => html({ post: { ...remote, author: { ...far, ...author } }, view })
	for (const view of VIEWS) {
		const member = html({ post: local, view })
		expect(member).toMatch(/<li class="post person/)
		expect(text(member)).toContain('@ann')
		expect(member).not.toMatch(/class="avatar square/)
		// Of a connected site, and a website that a member here has proven to be theirs.
		for (const who of [person, { ...person, handle: 'ann', site: 'ann.example', profile: '/u/ann', picture: '/u/ann/avatar.jpg?v=2' }]) {
			const page = from({ person: who }, view)
			expect(page).toMatch(/<li class="post person/)
			expect(page).toMatch(new RegExp(`<img src="${RegExp.escape(who.picture)}"[^>]*class="avatar[ "]`))
			expect(page).not.toMatch(/class="avatar square/)
			expect(text(page)).toContain(`on ${who.site}`)
		}
		const feed = from({ logo: 'https://far.example/logo.png' }, view)
		expect(feed).toMatch(/<li class="post feed/)
		expect(feed).toMatch(/<img src="https:\/\/far\.example\/logo\.png"[^>]*class="avatar square/)
		expect(feed).not.toMatch(/@|class="[^"]*\bhandle\b/)
		expect(text(from({ feedUrl: 'https://www.far.example/feed.xml' }, view))).toContain('Feed of far.example')
		for (const logo of ['http://far.example/logo.png', 'javascript:alert(1)', 'data:image/svg+xml,x', '//far.example/x.png', null]) {
			expect(from({ logo }, view), String(logo)).toMatch(/<span class="avatar square[^>]*>F</)
			expect(from({ logo }, view)).not.toContain('<img')
		}
	}
})

test('a look-alike site shows, and a name of markup stays text, in every view', () => {
	for (const view of VIEWS) {
		const page = html({ post: { ...remote, title: '<img src=x onerror=1>', author: { ...far, displayName: '<b>Far</b>', person: { ...person, site: 'b\u00fccher.example', picture: null } } }, view })
		expect(text(page)).toContain('on xn--bcher-kva.example')
		expect(page).not.toMatch(/<b>|<img/)
	}
})

test('a title leads to the original, or to the page of the post; there it is no link', () => {
	const title = (props: object) => /<h[23][^>]*>([\s\S]*?)<\/h[23]>/.exec(html(props))![1]
	expect(title({ post: remote })).toBe('<a href="https://far.example/1" rel="noreferrer">Monday</a>')
	expect(title({ post: local })).toBe('<a href="/post/p1">Monday</a>')
	expect(title({ post: { ...remote, url: 'javascript:alert(1)' } })).toBe('<a href="/post/p1">Monday</a>')
	expect(title({ post: local, at: 'page' })).toBe('Monday')
	expect(title({ post: local, at: 'reply', here: true })).toBe('Monday')
	expect(html({ post: { ...local, title: null } })).not.toMatch(/<h[23]/)
})

test('the picture of a card: its own first, then that of a page', () => {
	const shown = (view: string, over: object) => /<img class="picture[^"]*" src="([^"]*)"/.exec(html({ post: { ...local, ...over }, view }))?.[1]
	const own = { ...link, kind: 'own' as const }
	for (const view of ['cards', 'rich']) {
		expect(shown(view, { enclosures: [picture], linkCard: own })).toBe(picture.url)
		expect(shown(view, { contentHtml: '<p>x</p><img src="https://pics.example/in.jpg">', linkCard: own })).toBe('https://pics.example/in.jpg')
		expect(shown(view, { linkCard: own })).toBe(link.picture) // the post's own page
		expect(shown(view, {})).toBeUndefined()
		for (const bad of ['http://fern.example/og.jpg', 'javascript:alert(1)']) expect(shown(view, { linkCard: { ...own, picture: bad } })).toBeUndefined()
	}
	// Another page's picture stands for the post only where pictures are large; else it stays on that page's card.
	expect(shown('rich', { linkCard: link })).toBe(link.picture)
	expect(shown('cards', { linkCard: link })).toBeUndefined()
	for (const view of ['cards', 'rich']) expect(html({ post: { ...local, linkCard: link }, view }).split(link.picture!)).toHaveLength(2)
	for (const view of ['list', 'short', 'full']) expect(shown(view, { enclosures: [picture], linkCard: own })).toBeUndefined()
})

test('"Show all" is a link to the post, only under a long one, only in the shortened view', () => {
	for (const view of VIEWS) {
		expect(html({ post: { ...local, contentHtml: long }, view }).match(/<a class="show-all" href="\/post\/p1">Show all<\/a>/g)?.length, view).toBe(view === 'short' ? 1 : undefined)
		expect(html({ post: local, view }), view).not.toContain('Show all')
	}
})

const event = { start: '2099-01-23T10:00+01:00', end: null, place: 'Old steps' }
const numbers = { reposts: 0, likes: 0, mine: null }

test('an event is one card, whose name is the post\'s, with the four answers while it is not over', () => {
	const post = { ...remote, postKind: 'event', title: 'Low tide', event, numbers }
	const out = html({ post, mf: 'entry' })
	expect(out).toContain('posted an event')
	expect(out.match(/Low tide/g)).toHaveLength(1)
	expect(out.replace(/<[^>]*>/g, '')).toContain('Old steps · far.example')
	// For other sites the post is the event, not something in it: XRay looks no deeper. On its own page only that, or XRay reads an article.
	const [item] = mf2(`<ul>${out}</ul>`, { baseUrl: 'https://rsc.test/' }).items
	expect(item).toMatchObject({ type: ['h-entry', 'h-event'], properties: { name: ['Low tide'], start: [event.start], location: ['Old steps'] } })
	expect(item.children).toBeUndefined()
	expect(mf2(`<ul>${html({ post, mf: 'entry', here: true })}</ul>`, { baseUrl: 'https://rsc.test/' }).items[0].type).toEqual(['h-event'])
	const cancelled = html({ post: { ...post, event: { ...event, cancelled: true } }, here: true })
	expect(cancelled).toContain('This event is cancelled.')
	expect(cancelled).not.toMatch(/Can’t go|event\.ics/)
	expect(html({ post, here: true })).toContain('href="/post/p1/event.ics"')
	expect(out).not.toContain('event.ics') // only on its page
	const mine = { post: { ...local, postKind: 'event', event }, me: { user: { id: 'u1' } } }
	expect(html(mine)).toContain('/post/p1/cancel')
	for (const other of [{ ...mine, me: { user: { id: 'u2' } } }, { ...mine, post: { ...mine.post, event: { ...event, cancelled: true } } }]) expect(html(other)).not.toContain('/post/p1/cancel')
	expect([...out.matchAll(/aria-label="(Going|Interested|Maybe|Can’t go): log in first"/g)]).toHaveLength(4)
	const over = html({ post: { ...post, event: { ...event, start: '2020-01-23T10:00+01:00' } } })
	expect(over).toContain('Low tide')
	expect(over).not.toContain('Can’t go')
	expect(html({ post: { ...post, numbers: null } })).not.toContain('Can’t go') // nobody can answer it
	for (const view of VIEWS) expect(html({ post, view }), view).toContain('Low tide')
})

test('an answer says who goes where, and other sites can read it', () => {
	const act = { does: 'rsvp', answer: 'maybe', url: 'https://tide.example/1', words: false, gone: false, item: { id: 'e1', author: 'Tide', person: false, title: 'Low tide', text: '', picture: null, event } }
	const post = { ...local, title: null, content: '', contentHtml: '', postKind: 'rsvp', act }
	const out = html({ post, mf: 'entry' })
	expect(out).toContain('might go')
	expect(out).toMatch(/href="\/post\/e1"/)
	expect(out).not.toContain('Can’t go')
	const item = mf2(`<ul>${out}</ul>`, { baseUrl: 'https://rsc.test/' }).items.find((i) => i.type?.includes('h-entry'))!
	expect(item.properties.rsvp).toEqual(['maybe'])
	expect(JSON.stringify(item.properties['in-reply-to'])).toContain('https://tide.example/1')
	expect(html({ post: { ...post, editedAt: '2026-07-21T00:00:00.000Z' } })).not.toContain('/history')
	expect(html({ post, view: 'list' })).toContain('might go to “Low tide”')
	expect(html({ post: { ...post, act: { ...act, url: null, gone: true, item: null } } })).toContain('no longer here')
})

test('the author of a post has their picture, where there is one', () => {
	const author = (over: object) => (mf2(`<ul>${html({ post: { ...local, author: { ...ann, ...over } }, mf: 'entry' })}</ul>`, { baseUrl: 'https://rsc.test/' }).items[0].properties.author as { properties: object }[])[0].properties
	expect(author({ avatar: 'v1' })).toMatchObject({ name: ['Ann'], url: ['https://rsc.test/u/ann'], photo: ['https://rsc.test/u/ann/avatar.jpg?v=v1'] })
	expect(author({ avatar: null })).not.toHaveProperty('photo')
	expect(html({ post: { ...local, author: { ...ann, avatar: 'v1' } } })).not.toContain('u-photo')
})
