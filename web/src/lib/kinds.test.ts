import { beforeEach, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { mf2 } from 'microformats-parser'
import type { Act, LinkCardInfo, TimelineEntry } from './types.ts'
import { applyLiveEvent } from './logical-live.ts'
import { isQuiet } from './lens.ts'
import { VIEWS } from './views.ts'

const at = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown>, url: new URL('http://x/') } }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => at)
const { default: Post } = await import('./Post.svelte')

const card: LinkCardInfo = { kind: 'link', url: 'https://fern.example/uncurl', site: 'fern.example', title: 'How ferns uncurl', summary: 'Slowly.', picture: 'https://fern.example/og.jpg' }
const act = (over: Partial<Act> = {}): Act => ({ does: 'like', url: 'https://fern.example/uncurl', words: false, gone: false, item: null, ...over })
const item = { id: 'p9', author: 'Mia', person: true, title: null, text: 'Moved the ferns', picture: null }
const far = { id: 'f', handle: '', displayName: 'Ric', kind: 'remote' as const, person: { name: 'Ric', handle: null, site: 'ric.example', picture: null, profile: 'https://ric.example/' } }
const post = (over: object = {}) => ({ id: 'p1', title: null, content: '', contentHtml: '', url: 'https://ric.example/1', publishedAt: '2026-12-30T00:00:00.000Z', source: 'remote', author: far, publisherId: 'pub', postKind: 'like', act: act(), linkCard: card, ...over }) as TimelineEntry
const html = (p: TimelineEntry, props: object = {}) => render(Post as never, { props: { post: p, mf: 'entry', ...props } } as never).body.replace(/<!--.*?-->/gs, '')
const words = (h: string) => h.replace(/<(\w+)[^>]* hidden(="")?[^>]*>.*?<\/\1>/gs, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
const entry = (h: string) => mf2(`<div class="h-feed">${h}</div>`, { baseUrl: 'https://rsc.test/' }).items[0].children![0].properties

beforeEach(() => { at.page.data = { me: null } })

test('every view says who did what with which page', () => {
	for (const view of VIEWS) {
		const said = words(html(post(), { view }))
		expect(said, view).toContain('Ric')
		expect(said, view).toContain('liked')
		expect(said, view).toContain('How ferns uncurl')
	}
	for (const [does, did] of [['repost', 'reposted'], ['bookmark', 'bookmarked'], ['quote', 'quoted'], ['reply', 'replied']] as const) expect(words(html(post({ postKind: does, act: act({ does }) })))).toContain(did)
	for (const [postKind, did] of [['photo', 'posted a photo'], ['video', 'posted a video'], ['recording', 'new recording']]) expect(words(html(post({ postKind, act: null })))).toContain(did)
	for (const postKind of ['note', 'article', undefined]) expect(html(post({ postKind, act: null, contentHtml: '<p>x</p>' }))).not.toContain('class="did')
})

test('other sites read what kind it is, the same in every view', () => {
	for (const [does, name] of [['like', 'like-of'], ['repost', 'repost-of'], ['bookmark', 'bookmark-of'], ['quote', 'quotation-of'], ['reply', 'in-reply-to']] as const) for (const view of VIEWS) {
		const said = entry(html(post({ postKind: does, act: act({ does }) }), { view }))
		expect(said[name], `${does} ${view}`).toMatchObject([{ type: ['h-cite'], properties: { url: ['https://fern.example/uncurl'], name: ['How ferns uncurl'] } }])
	}
	expect(html(post(), { mf: null })).not.toMatch(/u-like-of|h-cite/)
})

test('a post that is here is shown as core gives it, and leads there', () => {
	const h = html(post({ act: act({ item }), linkCard: null }))
	expect(h).toContain('href="/post/p9"')
	expect(words(h)).toMatch(/Mia Moved the ferns/)
	expect(words(html(post({ act: act({ item: { ...item, text: '<img src=x>' } }) })))).toContain('&lt;img src=x>')
	expect(html(post({ act: act({ item: { ...item, picture: 'javascript:x' } }), linkCard: null }))).not.toContain('javascript:')
})

test('one that may not be shown says only that', () => {
	for (const view of VIEWS) {
		const h = words(html(post({ act: act({ gone: true, url: null }), linkCard: null }), { view }))
		expect(h).toContain('a post that is no longer here')
		expect(h).not.toContain('fern')
	}
})

test('without a card, or for who wants none, the address stands there', () => {
	expect(words(html(post({ linkCard: null })))).toContain('fern.example/uncurl')
	at.page.data = { me: { linkCards: false } }
	const h = html(post())
	expect(words(h)).toContain('fern.example/uncurl')
	expect(h).not.toContain('<img')
	expect(html(post({ act: act({ url: 'javascript:alert(1)' }), linkCard: null }))).not.toContain('javascript:')
})

test('nobody answers a like without words; with words it is a post like any other', () => {
	for (const does of ['like', 'repost', 'bookmark'] as const) expect(html(post({ act: act({ does }) }), { reply: true })).not.toContain('>Reply<')
	const h = html(post({ act: act({ words: true }), contentHtml: '<p>So good</p>' }))
	expect(h).toContain('Reply')
	expect(words(h)).toMatch(/So good/)
})

test('a photo stands above its words, other pictures below', () => {
	const p = { act: null, linkCard: null, contentHtml: '<p>the words</p>', enclosures: [{ url: 'https://ric.example/a.jpg', mimeType: 'image/jpeg', title: null, sizeBytes: 1, durationSeconds: null }] }
	const order = (postKind: string) => { const h = html(post({ ...p, postKind })); return h.indexOf('a.jpg') < h.indexOf('the words') }
	expect([order('photo'), order('note')]).toEqual([true, false])
})

test('likes and bookmarks without words stay out of all tabs but Following, also when a post becomes one', () => {
	expect((['local', 'federated', 'public', 'personal'] as const).map((tab) => isQuiet(post(), tab))).toEqual([true, true, true, false])
	expect(isQuiet(post({ act: act({ does: 'rsvp', answer: 'yes' }) }), 'public')).toBe(true)
	expect(isQuiet(post({ act: act({ does: 'repost' }) }), 'public')).toBe(false)
	expect(isQuiet(post({ act: act({ words: true }) }), 'public')).toBe(false)
	expect(isQuiet(post({ act: null }), 'public')).toBe(false)
	const state = applyLiveEvent({ live: [], edited: {}, removed: new Set() }, { kind: 'remove', id: 'p1' }, { posts: [post()], pageIds: new Set(['p1']), keep: true })
	expect(state.removed.has('p1')).toBe(true)
})

test('what was liked stays small in Rich cards, a repost has the large picture', () => {
	const large = (does: Act['does']) => /<img class="picture[^>]*og\.jpg/.test(html(post({ postKind: does, act: act({ does }) }), { view: 'rich' }))
	expect([large('like'), large('bookmark'), large('repost')]).toEqual([false, false, true])
})

test('its own page says what kind a post is, the start of another conversation does not', () => {
	expect(words(html(post(), { at: 'page', here: true }))).toContain('liked')
	expect(html(post(), { at: 'page', here: false })).not.toContain('class="did')
})

test('in a list the kind is said in words too, once', () => {
	const row = (p: object, props: object = {}) => words(html(post(p), { view: 'list', ...props }).split('</summary>')[0])
	expect(row({}).match(/liked/g)).toHaveLength(1)
	expect(row({ act: act({ words: true }), contentHtml: '<p>So good</p>' })).toMatch(/liked: So good/)
	expect(row({ postKind: 'reply', act: null, contentHtml: '' }, { why: { text: 'Replied to you', isNew: false } })).toContain('Replied to you')
})
