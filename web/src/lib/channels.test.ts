import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidate: async () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: { me: { isAnonymous: false } }, url: new URL('http://x/') } }))
const { default: Channels } = await import('./Channels.svelte')
const { default: WhatYouFollow } = await import('./WhatYouFollow.svelte')
const { channelHref, shownCount } = await import('./channels.ts')
const { feedSite } = await import('./link.ts')
const { isRead, markRead } = await import('./read.svelte.ts')

const channels = [
	{ id: 'people', name: 'People', kind: 'people' as const, unread: 0 },
	{ id: 'feeds', name: 'Reading', kind: 'feeds' as const, unread: 1200 },
	{ id: 'c1', name: '<b>News</b>', kind: 'own' as const, unread: 3 }
]
const words = (html: string) => html.replace(/<!--.*?-->|<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const since = '2027-01-01T00:00:00.000Z'
const follows = [
	{ kind: 'person' as const, ref: 'u2', since, isPerson: true, waiting: false, channels: ['people', 'c1'] },
	{ kind: 'feed' as const, ref: 's1', since, isPerson: false, waiting: false, channels: ['feeds', 'c1'] },
	{ kind: 'feed' as const, ref: 's2', since, isPerson: true, waiting: false, channels: ['people'] },
	...['roses', '日本', '中国'].map((t) => ({ kind: 'tag' as const, ref: `${t}  `, since, isPerson: false, waiting: false, channels: ['feeds'] }))
]
const rows = [
	{ kind: 'local' as const, id: 'u2', handle: 'mia', displayName: 'Mia' },
	{ kind: 'source' as const, sourceId: 's1', url: 'https://www.far.example/feed.xml', label: 'Far', pending: false, commandId: 'k1' },
	{ kind: 'source' as const, sourceId: 's2', url: 'https://rsc.example/users/jo/rss.xml', label: 'Jo', pending: true, commandId: 'k2' }
]
const mine = () => render(WhatYouFollow, { props: { channels, follows, rows, tags: ['roses', '日本', '中国'].map((tag) => ({ tag, author: null, publisher: null })), commandIds: { subscribe: 'a', import: 'b' }, form: null } }).body

test('the row: each channel with its number, the chosen one marked, and one form that marks what is shown there as read', () => {
	const row = (chosen: string | null, asOf: string | null = since) => render(Channels, { props: { channels, all: 1203, chosen, asOf, manage: '/u/ann/following' } }).body
	expect(words(row(null))).toContain('All 999+ unread People Reading 999+ unread')
	expect(row('c1')).toMatch(/href="\/\?tab=personal&amp;channel=c1" aria-current="page"/)
	expect(row('c1')).toContain('name="channel" value="c1"')
	expect(words(row('c1'))).toContain('3 unread Mark all as read')
	expect(row('c1')).not.toContain('<b>News</b>')
	expect(row('people')).not.toContain('Mark all') // nothing unread there
	expect(row(null, null)).not.toContain('Mark all')
	expect([shownCount(999), shownCount(1000), channelHref(), channelHref('a&b')]).toEqual(['999', '999+', '/?tab=personal', '/?tab=personal&channel=a%26b'])
})

test('people and feeds stand apart, whether they come from here or from a feed, each with its channels', () => {
	const html = mine(), [, sorted, people, feeds, tags] = html.split(/<h2[^>]*>/)
	expect(words(sorted)).toMatch(/People 2 people .*Reading 1 feed, 3 tags .*1 feed, 1 person/)
	expect(words(people)).toContain('@mia')
	expect(words(people)).toMatch(/Jo on rsc\.example · awaiting review/)
	expect(words(feeds)).toMatch(/Far far\.example/)
	expect(words(feeds)).not.toContain('Jo')
	expect(words(tags)).toContain('#roses')
	const ids = [...html.matchAll(/ id="([^"]+)" popover/g)].map(([, id]) => id)
	expect([ids.length, new Set(ids).size]).toEqual([8, 8]) // each button opens its own
	expect(html).toContain('aria-label="Channels of Far: Reading, &lt;b>News&lt;/b>"')
	expect(html).not.toContain('<b>News</b>')
})

test('People is no choice, the first channel can be renamed and not deleted, and the ends of the list do not move', () => {
	const html = mine(), sorted = html.split(/<h2[^>]*>/)[1]
	expect(sorted).not.toContain('Rename or delete People')
	expect(sorted.match(/Confirm delete<\/button>/g)).toHaveLength(1)
	expect(words(sorted)).toContain('What is only in here moves to Reading.')
	expect(sorted).toMatch(/value="up" disabled[^>]*aria-label="Move Reading up"/)
	expect(sorted).toMatch(/value="down" disabled[^>]*aria-label="Move &lt;b>News&lt;\/b> down"/)
	expect(html).not.toMatch(/name="channel" value="people"/)
})

test('a feed is known by the site of its address', () => {
	expect(['https://www.a.example/f', 'https://feeds.b.example/x', 'https://blog.c.example/feed'].map(feedSite)).toEqual(['a.example', 'b.example', 'blog.c.example'])
})

test('a post is said to be read once, and stays unread when nothing answers', async () => {
	const fetch = vi.fn(async (): Promise<Response> => { throw new Error('offline') })
	vi.stubGlobal('fetch', fetch)
	await markRead('p1')
	expect(isRead('p1')).toBe(false)
	fetch.mockImplementation(async () => new Response('{}'))
	await markRead('p1')
	await markRead('p1')
	expect([isRead('p1'), isRead('p2'), fetch.mock.calls.length]).toEqual([true, false, 2])
	vi.unstubAllGlobals()
})
