import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { isRedirect } from '@sveltejs/kit'

let arrived: (() => void) | undefined // what the page does once it is shown
const invalidate = vi.fn()
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, afterNavigate: (f: () => void) => void (arrived = f), invalidate }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))

const { load, actions } = await import('./+page.server.ts')
const { default: Page } = await import('./+page.svelte')

const T = (minute: number) => `2026-12-29T10:${String(minute).padStart(2, '0')}:00.000Z`
const item = (id: string, over = {}) => ({
	kind: 'logical_item', id, origin: 'local', parentResolutionState: 'none', parentLogicalItemId: null, threadRootId: null,
	selectedAuthor: { kind: 'local', id: 'u2', handle: 'mira', displayName: 'Mira Okafor' },
	title: null, content: null, contentMarkdown: 'hello **there** <script>x</script>', permalink: null, sourceLink: null, replyContext: null, enclosures: [],
	publishedAt: T(0), updatedAt: null, updatedAtProvenance: null, directReplyCount: 0, conversationReplyCount: 0,
	classification: { personal: false, federated: false }, ...over
})
const mention = { why: 'mention', arrivedAt: T(9), item: item('m1'), yours: null }
const reply = { why: 'reply', arrivedAt: T(5), item: item('r1', { parentResolutionState: 'resolved', parentLogicalItemId: 'p1', threadRootId: 'p1' }), yours: { id: 'p1', text: 'How my post starts' } }
const answer = (over = {}) => ({ entries: [mention, reply], nextCursor: 'c~1', asOf: T(9), seenAt: T(7), ...over })

const core = (body: unknown, status = 200) => vi.fn(async (..._: unknown[]) => new Response(status === 204 ? null : JSON.stringify(body), { status }))
const session = { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
const event = (fetch: unknown, query = '', cookies: unknown = session) => ({ fetch, cookies, locals: {}, url: new URL(`http://web.test/for-you${query}`), parent: () => { throw new Error('the marks would vanish') } }) as never
type Data = Awaited<ReturnType<typeof load>> & { entries: { why: string; post: { id: string; contentHtml: string } }[]; asOf: string | null }
const loaded = async (body: unknown, query = '') => (await load(event(core(body), query))) as Data
const site = { name: 'RSC', description: '', imageUrl: null }
const html = (data: unknown, form: unknown = null) => render(Page, { props: { data: { site, ...(data as object) }, form } } as never).body
const marks = (body: string) => body.match(/>new</g)?.length ?? 0

test('a mention in a reply to somebody else says whom that answers', async () => {
	const answers = { name: 'Jane', from: 'web', handle: null, site: 'jane.example', picture: null, person: true, text: 'Moving day', url: 'https://jane.example/1', address: 'https://jane.example/1', gone: false, start: null }
	const body = html(await loaded(answer({ entries: [{ ...mention, item: item('m1', { answers }) }, reply] })))
	expect(body).toMatch(/Jane<\/strong>[\s\S]*on jane\.example[\s\S]*Moving day/)
})

test('a mention in a post that answers a web page shows the card, unmarked', () => {
	const pageCard = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving day', summary: null, author: null, authorPhoto: false, picture: false }
	const post = { id: 'a1', title: null, content: 'hi', contentHtml: '<p>I agree</p>', url: null, publishedAt: T(0), source: 'local', author: { id: 'u2', handle: 'mira', displayName: 'Mira', kind: 'local' }, replyAddress: pageCard.url, pageCard }
	const body = html({ entries: [{ why: 'mention', arrivedAt: T(9), post, yours: null }], nextCursor: null, asOf: T(9), since: T(7), me: null })
	expect(body.indexOf('Moving day')).toBeGreaterThan(-1)
	expect(body.indexOf('Moving day')).toBeLessThan(body.indexOf('I agree'))
	expect(body).not.toContain('u-in-reply-to')
})

test('what another website sent: who, from where, to which post; only a reply can be answered', async () => {
	const response = { id: 'w1', postId: 'p1', page: 'https://micro.test/greg/1', site: 'micro.test', authorName: 'Greg', authorUrl: 'https://micro.test/greg', content: '<p>maybe <b>later</b></p><script>x</script>', publishedAt: T(8), answers: [] }
	const entry = (why: string, over = {}) => ({ why, arrivedAt: T(9), item: null, response: { ...response, ...over }, yours: { id: 'p1', text: 'How my post starts' } })
	const show = async (e: unknown) => html(await loaded(answer({ entries: [e, reply] })))
	const replied = await show(entry('reply'))
	for (const words of ['Replied to you', 'Greg', 'on micro.test', '<p>maybe <b>later</b></p>', 'You', 'href="/post/p1?to=w1#reply"', 'href="https://micro.test/greg/1"']) expect(replied).toContain(words)
	expect(replied).not.toContain('<script>x')
	expect(marks(replied)).toBe(1)
	const mentioned = await show(entry('mention', { content: '' }))
	expect(mentioned).toContain('Mentioned your post')
	expect(mentioned).not.toContain('?to=w1')
	expect(await loaded(answer({ entries: [entry('reply', { site: 5 })] }))).toMatchObject({ coreDown: true })
})

describe('load', () => {
	test('reads the page with the session, and never posts', async () => {
		const fetch = core(answer())
		const data = (await load(event(fetch, '?before=a~b%26'))) as Data
		// Once more for the numbers below the posts, which are asked for in a body and change nothing.
		expect(fetch.mock.calls.map(([u]) => new URL(String(u)).pathname)).toEqual(['/me/for-you', '/numbers'])
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
		expect(String(url)).toMatch(/\/me\/for-you\?before=a~b%26$/)
		expect(init.method ?? 'GET').toBe('GET')
		expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s')
		expect(data.entries.map((e) => [e.why, e.post.id])).toEqual([['mention', 'm1'], ['reply', 'r1']])
		expect(data.entries[0].post.contentHtml).toContain('<strong>there</strong>')
		expect(data.entries[0].post.contentHtml).not.toContain('<script')
	})

	test.each([
		['an item that is none', answer({ entries: [{ ...mention, item: { id: 'x' } }] })],
		['an unknown reason', answer({ entries: [{ ...mention, why: 'like' }] })],
		['half of the member\'s post', answer({ entries: [{ ...reply, yours: { id: 'p1' } }] })],
		['no times', answer({ asOf: 5 })],
		['no list', {}]
	])('%s: the page says it cannot be loaded', async (_, body) => {
		const data = await loaded(body)
		expect(data).toMatchObject({ coreDown: true, entries: [] })
		const page = html(data)
		expect(page).toContain("Can't load this page right now")
		expect(page).not.toContain('Nothing here yet')
	})

	test('the same when core fails', async () => {
		expect(await load(event(core({ error: 'x' }, 500)))).toMatchObject({ coreDown: true })
	})

	test('visitors and guests log in first; core is not asked for a visitor', async () => {
		const fetch = core({ error: 'x' }, 403)
		const to = (cookies: unknown) => Promise.resolve(load(event(fetch, '', cookies))).then(() => null, (e) => isRedirect(e) && e.location)
		expect(await to({ getAll: () => [] })).toBe('/login')
		expect(fetch).not.toHaveBeenCalled()
		expect(await to(session)).toBe('/login')
	})
})

describe('the page', () => {
	test('says why each post is here, and shows the start of the post that was answered', async () => {
		const page = html(await loaded(answer()))
		expect(page).toContain('Mentioned you')
		expect(page).toContain('Replied to you')
		expect(page).toMatch(/<a[^>]* href="\/post\/p1"[^>]*>How my post starts<\/a>/)
		expect(page.match(/aria-label="Reply(, \d+ repl(y|ies))?"/g)).toHaveLength(2) // also under a reply
	})

	test('a post without words still has a link that can be read', async () => {
		const page = html(await loaded(answer({ entries: [{ ...reply, yours: { id: 'p1', text: '' } }] })))
		expect(page).toMatch(/<a[^>]* href="\/post\/p1"[^>]*>a post without text<\/a>/)
	})

	test('marks what arrived after the last visit', async () => {
		expect(marks(html(await loaded(answer())))).toBe(1)
		expect(marks(html(await loaded(answer({ seenAt: T(9) }))))).toBe(0)
		expect(marks(html(await loaded(answer({ seenAt: null }))))).toBe(2)
	})

	test('older pages keep the old time and the first page\'s newest arrival', async () => {
		const first = html(await loaded(answer()))
		const older = /class="older" href="([^"]+)"/.exec(first)![1].replaceAll('&amp;', '&')
		expect(older).toBe(`/for-you?before=${encodeURIComponent('c~1')}&since=${encodeURIComponent(T(7))}&asOf=${encodeURIComponent(T(9))}`)
		// The first page has been marked as seen by now.
		const second = await loaded(answer({ entries: [reply], asOf: T(5), seenAt: T(9) }), `?before=c~1&since=${T(4)}&asOf=${T(9)}`)
		expect(marks(html(second))).toBe(1)
		expect(second.asOf).toBe(T(9))
		// Somebody who had seen nothing.
		expect(marks(html(await loaded(answer({ entries: [reply], asOf: T(5), seenAt: T(9) }), `?before=c~1&since=&asOf=${T(9)}`)))).toBe(1)
	})

	test('without JavaScript a button marks all as seen, if there is something new', async () => {
		const button = /<noscript>[\s\S]*action="\?\/seen"[\s\S]*name="asOf" value="2026-12-29T10:09:00.000Z"[\s\S]*Mark all as seen[\s\S]*<\/noscript>/
		expect(html(await loaded(answer()))).toMatch(button)
		expect(html(await loaded(answer({ entries: [reply], asOf: T(5) }), `?before=c~1&since=${T(7)}&asOf=${T(9)}`))).toMatch(button)
		expect(html(await loaded(answer({ seenAt: T(9) })))).not.toContain('Mark all as seen')
	})

	test('an empty page explains itself', async () => {
		const page = html(await loaded({ entries: [], nextCursor: null, asOf: null, seenAt: null }))
		expect(page).toContain('Nothing here yet')
		expect(page).not.toContain('Older')
	})
})

describe('seen', () => {
	const post = (asOf: string, fetch: unknown) =>
		actions.seen({ fetch, cookies: session, url: new URL('http://web.test/for-you'), request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams({ asOf }) }) } as never)

	test('sends the time on and shows the page again', async () => {
		const fetch = core(null, 204)
		const gone = await Promise.resolve(post(T(9), fetch)).catch((e) => e)
		expect(isRedirect(gone) && gone.location).toBe('/for-you')
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
		expect([String(url).endsWith('/me/for-you/seen'), init.method, init.body]).toEqual([true, 'POST', JSON.stringify({ asOf: T(9) })])
	})

	test('says so when core refuses', async () => {
		expect(await post('x', core({ error: 'asOf invalid' }, 400))).toMatchObject({ status: 400, data: { error: 'asOf invalid' } })
	})

	describe('in a browser', () => {
		const sent = vi.fn(async (..._: unknown[]) => new Response('{}'))
		const tab = Object.assign(new EventTarget(), { visibilityState: 'visible' })
		beforeEach(() => {
			tab.visibilityState = 'visible'
			vi.stubGlobal('fetch', sent)
			vi.stubGlobal('document', tab)
		})
		afterEach(() => {
			vi.unstubAllGlobals()
			sent.mockReset()
			invalidate.mockReset()
		})
		const shown = async (body: unknown, query = '') => {
			html(await loaded(body, query))
			await arrived!()
		}

		test('the first page is marked as seen once shown, and the menu asked again', async () => {
			sent.mockResolvedValue(new Response('{}'))
			await shown(answer())
			const [url, init] = sent.mock.calls[0] as [string, { method: string; body: FormData }]
			expect([url, init.method, init.body.get('asOf')]).toEqual(['/for-you?/seen', 'POST', T(9)])
			expect(invalidate).toHaveBeenCalledExactlyOnceWith('app:me')
		})

		test('in a background tab only when somebody looks at it', async () => {
			sent.mockResolvedValue(new Response('{}'))
			tab.visibilityState = 'hidden'
			const marking = shown(answer())
			await new Promise((r) => setTimeout(r, 20))
			expect(sent).not.toHaveBeenCalled()
			tab.dispatchEvent(new Event('visibilitychange'))
			await marking
			expect(sent).toHaveBeenCalledOnce()
		})

		test('not an older page, nor one with nothing new', async () => {
			await shown(answer(), `?before=c~1&since=${T(7)}&asOf=${T(9)}`)
			await shown(answer({ seenAt: T(9) }))
			await shown({ entries: [], nextCursor: null, asOf: null, seenAt: null })
			expect(sent).not.toHaveBeenCalled()
		})

		test('no connection: the number stays, nothing breaks', async () => {
			sent.mockRejectedValue(new TypeError('offline'))
			await shown(answer())
			expect(invalidate).not.toHaveBeenCalled()
		})
	})
})
