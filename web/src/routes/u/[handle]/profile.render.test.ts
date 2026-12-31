import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { mf2 } from 'microformats-parser'
import type { OwnProfile, TimelineEntry } from '#lib/types.ts'
import { enrichEntries } from '#lib/server/render.ts'
import { readProfile } from '../../../../../core/src/domain/hcard.ts'
import { discoverFeed } from '../../../../../core/src/domain/discovery.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))

const { default: Page } = await import('./+page.svelte')

const post = (over: Partial<TimelineEntry> = {}): TimelineEntry => ({
	id: 'p1',
	title: null,
	content: 'hello',
	url: null,
	publishedAt: '2026-07-20T00:00:00.000Z',
	source: 'local',
	author: { id: 'u1', handle: 'ann', displayName: 'Ann Example', kind: 'local' },
	...over
})
const empty: OwnProfile = { bio: '', role: '', pronouns: '', place: '', links: [], avatar: null }
const full: OwnProfile = {
	bio: 'Bakes bread.\nWrites <b>about</b> it & more.', role: 'Baker', pronouns: 'she/her', place: 'Ghent, Belgium', avatar: 'v1',
	links: [{ url: 'https://ann.example/', verified: true }, { url: 'https://xn--bcher-kva.example/ann?a=1', verified: false }]
}
const page = (profile: OwnProfile | undefined, over: Record<string, unknown> = {}) => {
	const { timeline = [post()], ...rest } = over as { timeline?: TimelineEntry[] }
	const data = {
		handle: 'ann', displayName: 'Ann Example', isOwner: false, picture: null, following: null, nextCursor: null,
		stats: { posts: 1, following: 2, followers: 3, kind: 'local', profile }, site: { name: 'RSC', description: '', imageUrl: null },
		timeline: enrichEntries(timeline), ...rest
	}
	return render(Page, { props: { data, form: null } } as never)
}
const html = (...args: Parameters<typeof page>) => { const { head, body } = page(...args); return `<!doctype html><html><head>${head}</head><body>${body}</body></html>` }
const ADDRESS = 'https://rsc.test/u/ann'

test('Edit is present for an ordinary (not removed) post owned by the viewer, on the profile page', () => {
	const ordinary = post()
	expect(page(empty, { timeline: [ordinary], me: { user: ordinary.author, isAnonymous: false } }).body).toContain('/post/p1/edit')
})

test('a full header: every field, the bio as text, links by host and path with their marks', () => {
	const { body } = page(full)
	expect(body).toMatch(/<h1[^>]*>Ann Example<\/h1>/)
	expect(body).toContain('src="/u/ann/avatar.jpg?v=v1"')
	expect(body).toContain('Bakes bread.\nWrites &lt;b>about&lt;/b> it &amp; more.')
	for (const text of ['Baker', 'she/her', 'Ghent, Belgium', '>ann.example</a>', '>xn--bcher-kva.example/ann</a>']) expect(body).toContain(text)
	expect(body.match(/rel="me nofollow noopener"/g)).toHaveLength(2)
	expect(body.match(/>\s*verified\s*</g)).toHaveLength(1)
})

test('an empty profile, or a core that sends none, leaves no empty parts', () => {
	for (const profile of [empty, undefined]) {
		const { body } = page(profile)
		expect(body).toContain('Ann Example')
		expect(body).toMatch(/class="avatar"[^>]*>A</) // the letter
		for (const name of ['p-note', 'p-job-title', 'p-pronouns', 'p-locality', 'u-photo', 'rel="me']) expect(body).not.toContain(name)
	}
})

test('a link that is no web address is not shown', () => {
	const { body } = page({ ...full, links: [{ url: 'javascript:alert(1)', verified: true }, { url: 'nonsense', verified: false }] })
	expect(body).not.toContain('javascript:')
	expect(body).not.toContain('rel="me')
})

test('Follow, Following, or no button', () => {
	expect(page(full, { following: false }).body).toContain('action="?/follow"')
	expect(page(full, { following: true }).body).toContain('action="?/unfollow"')
	expect(page(full).body).not.toMatch(/action="\?\/(un)?follow"/)
})

test('your own picture stands in for the public one', () => {
	const { body } = page(empty, { isOwner: true, picture: 'data:image/jpeg;base64,AA==' })
	expect(body).toContain('src="data:image/jpeg;base64,AA=="')
})

test("RSC's own import reads the page back", () => {
	expect(readProfile(html(full), ADDRESS)).toEqual({
		relMe: ['https://ann.example/', 'https://xn--bcher-kva.example/ann?a=1'],
		card: {
			name: 'Ann Example', photo: `${ADDRESS}/avatar.jpg?v=v1`, bio: 'Bakes bread. Writes <b>about</b> it & more.', role: 'Baker', pronouns: 'she/her',
			place: 'Ghent, Belgium', links: [ADDRESS, 'https://ann.example/', 'https://xn--bcher-kva.example/ann?a=1']
		}
	})
	expect(readProfile(html(empty), ADDRESS)).toEqual({ relMe: [], card: { name: 'Ann Example', photo: null, bio: null, role: null, pronouns: null, place: null, links: [ADDRESS] } })
})

test('a feed reader finds the posts, their dates and what they answer', () => {
	const timeline = [
		post({ content: 'Fresh **bread**', title: 'Monday' }),
		post({ id: 'p2', content: 'I agree', threadRootId: 'r', inReplyToPostId: 'x', inReplyToRef: 'tag:far.example,1', replyAddress: 'https://far.example/1' }),
		post({ id: 'p3', content: 'Odd', threadRootId: 'q', inReplyToPostId: 'y', inReplyToRef: 'some-guid' })
	]
	const found = discoverFeed(html(full, { timeline }), ADDRESS)
	expect(found.feeds[0].url).toBe(`${ADDRESS}/feed.xml`)
	expect(found.hentries).toMatchObject([
		{ title: 'Monday', content: 'Fresh bread', url: 'https://rsc.test/post/p1', publishedAt: '2026-07-20T00:00:00.000Z', inReplyTo: null },
		{ title: null, content: 'I agree', url: 'https://rsc.test/post/p2', inReplyTo: 'https://far.example/1' },
		{ title: null, content: 'Odd', inReplyTo: null }
	])
	expect(discoverFeed(html(full, { timeline: [post()] }), ADDRESS).hentries).toHaveLength(1)
})

test('a post that answers a web page shows its card, which is its only in-reply-to', () => {
	const address = 'https://jane.example/moving'
	const card = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving day', summary: 'Boxes everywhere.', author: { name: 'Jane Doe', url: 'https://jane.example/' }, authorPhoto: true, picture: true }
	for (const pageCard of [card, null]) {
		const found = html(full, { timeline: [post({ content: 'I agree', replyAddress: address, pageCard })] })
		const entry = mf2(found, { baseUrl: ADDRESS }).items.find((i) => i.type?.includes('h-feed'))!.children![0]
		expect(entry.properties['in-reply-to']).toMatchObject([{ type: ['h-cite'], properties: { url: [address], ...(pageCard && { name: ['Moving day'], author: [{ properties: { name: ['Jane Doe'] } }] }) } }])
		expect(discoverFeed(found, ADDRESS).hentries).toMatchObject([{ content: 'I agree', inReplyTo: address }])
	}
})

test('another site finds a person at this address, with name and picture, and beside them the feed', () => {
	const { items } = mf2(html(full), { baseUrl: ADDRESS })
	expect(items.map((i) => i.type)).toEqual([['h-card'], ['h-feed']])
	// What XRay asks (events.indieweb.org, indieweb.org): more than one item, and a card whose first address is this page.
	expect(items[0].properties).toMatchObject({ name: ['Ann Example'], photo: [`${ADDRESS}/avatar.jpg?v=v1`] })
	expect(items[0].properties.url![0]).toBe(ADDRESS)
	expect(items[1].properties.author).toMatchObject([{ type: ['h-card'], properties: { name: ['Ann Example'], url: [ADDRESS] } }])
	expect(items[1].children).toHaveLength(1)
})
