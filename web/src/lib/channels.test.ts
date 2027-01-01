import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'

vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidate: async () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: { me: { isAnonymous: false } }, url: new URL('http://x/') } }))
const { default: Channels } = await import('./Channels.svelte')
const { default: Following } = await import('../routes/u/[handle]/following/+page.svelte')
const { default: Feeds } = await import('../routes/u/[handle]/feeds/+page.svelte')
const { default: ChannelsPage } = await import('../routes/u/[handle]/channels/+page.svelte')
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
const mia = { kind: 'local' as const, id: 'u2', handle: 'mia', displayName: 'Mia' }
const jo = { kind: 'source' as const, sourceId: 's2', url: 'https://rsc.example/users/jo/rss.xml', label: 'Jo', pending: true, commandId: 'k2' }
const far = { kind: 'source' as const, sourceId: 's1', url: 'https://www.far.example/feed.xml', label: 'Far', pending: false, commandId: 'k1' }
const byte = { ...far, sourceId: 's3', url: 'https://byte.example/feed', label: 'Byte' }
const sorted = { channels, all: 0, follows }
const topOf = (isOwner: boolean, more = {}) => ({ handle: 'ann', displayName: 'Ann', isOwner, isMember: true, picture: null, following: isOwner ? null : false, stats: { posts: 1, following: 2, feeds: 7, followers: 3, kind: 'local' as const, ...more } })
const show = (Page: unknown, data: object, form: object | null = null, isOwner = true) => render(Page as typeof Feeds, { props: { data: { handle: 'ann', top: topOf(isOwner), me: { user: { handle: isOwner ? 'ann' : 'bob' }, isAnonymous: false }, sorted: isOwner ? sorted : undefined, ...data }, form } } as never)
const tags = ['roses', '日本', '中国'].map((tag) => ({ tag, author: null, publisher: null }))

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

test('Following has people, whether they come from here or from a feed, and for its owner the tags', () => {
	const { body } = show(Following, { people: [mia, jo], tags })
	expect(words(body)).toMatch(/Posts 1 Following 2 Feeds 7 Channels .*@mia .*Jo on rsc\.example · awaiting review/)
	expect(words(body)).toContain('3 followers')
	expect(body).toContain('aria-label="Channels of Mia: People, &lt;b>News&lt;/b>"')
	expect(body).not.toContain('<b>News</b>')
	const ids = [...body.matchAll(/ id="([^"]+)" popover/g)].map(([, id]) => id)
	expect([ids.length, new Set(ids).size]).toEqual([5, 5]) // each button opens its own
	// Others: no tags, no channels, and what they follow already.
	const other = show(Following, { people: [mia, jo], follows: { handles: ['mia'], feeds: [] } }, null, false).body
	expect(words(other)).not.toMatch(/Channels|#roses|News/)
	expect(other).toMatch(/action="\?\/unfollow"[^>]*><input type="hidden" name="target" value="mia"/)
	expect(other).toMatch(/action="\?\/join"[^>]*><input type="hidden" name="url" value="https:\/\/rsc\.example\/users\/jo\/rss\.xml"/)
	expect(words(show(Following, { people: [mia], me: null, follows: { handles: [], feeds: [] } }, null, false).body)).toContain('Follow Mia')
})

test('the feeds of a channel, and the form that takes many', () => {
	const all = show(Feeds, { feeds: [far, byte], shared: [], chosen: null, select: null }).body
	expect(words(all)).toMatch(/All 2 Reading 1 &lt;b>News&lt;\/b> 1 .*Far far\.example/)
	expect(all).toContain('href="/u/ann/feeds?select=some"')
	expect(all).not.toContain('type="checkbox" name="feed"')
	const one = show(Feeds, { feeds: [far, byte], shared: [], chosen: 'c1', select: 'some' }).body
	expect(one).toContain('action="?channel=c1&amp;/many"')
	expect([...one.matchAll(/name="feed" value="([^"]+)"/g)].map((m) => m[1])).toEqual(['s1'])
	expect(one).not.toContain('checked')
	expect(/<form method="POST" action="\?channel=c1&amp;\/many"[\s\S]*?<button([^>]*)>/.exec(one)![1]).toMatch(/^ hidden/) // what Enter presses: it has no name
	// Every form of a row keeps the channel.
	const rows = show(Feeds, { feeds: [{ ...far, problem: { reason: 'refused', status: 403, lastReadAt: null } }], shared: [], chosen: 'c1', select: null }).body
	for (const a of ['place', 'unsubscribe', 'find', 'import']) expect(rows).toContain(`action="?channel=c1&amp;/${a}"`)
	expect([...one.matchAll(/<button name="(add|remove|unsubscribe)" value="([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(['add feeds', 'add c1', 'remove feeds', 'remove c1', 'unsubscribe 1'])
	expect(words(one)).toContain('Unsubscribe from the ticked feeds') // without JavaScript nobody counts
	expect(show(Feeds, { feeds: [far, byte], shared: [], chosen: null, select: 'all' }).body.match(/ checked/g)).toHaveLength(2)
})

test('others see the channels on the profile with their OPML feed, then the rest, and no name of another channel', () => {
	const { body, head } = show(Feeds, { feeds: [far, byte], shared: [{ name: '<i>Tech</i>', opml: 'KEY', holds: ['s1', 'u2'] }, { name: 'Only people', opml: 'K2', holds: ['u2'] }], top: topOf(false, { channels: [{ name: 'Tech', opml: 'KEY' }] }) }, null, false)
	expect(words(body)).toMatch(/&lt;i>Tech&lt;\/i> OPML feed of .* Far .*Other feeds .*Byte/)
	expect(words(body)).toContain('Only people: they are in the OPML feed.')
	expect(words(body)).not.toMatch(/Reading|Select|Channels/)
	expect(body).toContain('href="/u/ann/opml/KEY.opml"')
	expect(head).toContain('<link rel="blogroll" type="text/xml" title="Tech" href="/u/ann/opml/KEY.opml"/>')
	expect(words(show(Feeds, { feeds: [far], shared: [] }, null, false).body)).not.toContain('Other feeds')
})

test('People cannot be renamed, moved, deleted or shown; the first channel cannot be deleted; an address shows only once there is one', () => {
	const mine = channels.map((c) => (c.id === 'c1' ? { ...c, opml: 'KEY', isPublic: true as const } : c)), html = show(ChannelsPage, { sorted: { ...sorted, channels: mine }, origin: 'https://rsc.test' }).body
	expect(words(html)).toMatch(/People 2 people .*Reading 1 feed, 3 tags .*on your profile 1 feed, 1 person/)
	expect(html.match(/Confirm delete<\/button>/g)).toHaveLength(1)
	expect(words(html)).toContain('What is only in here moves to Reading.')
	expect(html).toMatch(/value="up" disabled[^>]*aria-label="Move Reading up"/)
	expect(html).toMatch(/value="down" disabled[^>]*aria-label="Move &lt;b>News&lt;\/b> down"/)
	expect([html.match(/Show on my profile/g)?.length, html.match(/Make an address/g)?.length, html.match(/New address/g)?.length]).toEqual([2, 2, 1])
	expect(html).toContain('<code class="svelte')
	expect(html).toContain('https://rsc.test/u/ann/opml/KEY.opml')
	expect(html).not.toContain('<b>News</b>')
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
