import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { isRedirect } from '@sveltejs/kit'
import { VIEWS } from '#lib/views.ts'

let arrived: (() => void) | undefined // what the page does once it is shown
const invalidate = vi.fn()
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, afterNavigate: (f: () => void) => void (arrived = f), invalidate }))
const at = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown>, url: new URL('http://x/') } }))
vi.mock('$app/state', () => at)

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

// What waits is asked for beside the page: `waits` has the answers by their paths, and the others fail.
const core = (body: unknown, status = 200, waits: Record<string, unknown> = {}) => vi.fn(async (...[url]: unknown[]) => {
	const { pathname, searchParams } = new URL(String(url))
	if (/^\/me\/(webmentions|networks)/.test(pathname)) return pathname in waits ? Response.json(pathname === '/me/webmentions' ? { nextCursor: null, items: (waits[pathname] as { items: object[] }).items.slice(0, Number(searchParams.get('limit') ?? 50)) } : waits[pathname]) : Response.json({ error: 'no' }, { status: 500 })
	return new Response(status === 204 ? null : JSON.stringify(body), { status })
})
const session = { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
const event = (fetch: unknown, query = '', cookies: unknown = session) => ({ fetch, cookies, locals: {}, url: new URL(`http://web.test/for-you${query}`), parent: () => { throw new Error('the marks would vanish') } }) as never
type Data = Awaited<ReturnType<typeof load>> & { entries: { why: string; post: { id: string; contentHtml: string } }[]; asOf: string | null; waits: { web: object[]; there: object[]; count: number; reach: string } | null }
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

const somebody = (name: string, over = {}) => ({ name, from: 'web', handle: null, site: `${name.toLowerCase()}.example`, url: `https://${name.toLowerCase()}.example/`, picture: null, ...over })
const ann = { user: { id: 'u1', handle: 'ann', displayName: 'Ann' } }
const line = (acts = {}, over = {}) => ({ why: 'acts', arrivedAt: T(9), item: null, response: null, there: null, yours: { id: 'p1', text: 'How my post starts', start: null }, acts: { does: 'like', newest: 'Jane', count: 1, people: [somebody('Jane')], ...acts }, ...over })
const words = (s: string) => s.replace(/<!--.*?-->/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
const shown = async (e: unknown) => html({ me: ann, ...(await loaded(answer({ entries: [e] }))) })
const inView = async (e: unknown, view: string) => {
	at.page.data = { views: { 'for-you': view } }
	try { return await shown(e) } finally { at.page.data = {} }
}

describe('a line: who did the same with one post', () => {
	test.each([['like', 'liked'], ['repost', 'reposted'], ['bookmark', 'bookmarked'], ['rsvp', 'answered']])('%s: the one who came last, and how many more', async (does, did) => {
		const said = does === 'rsvp' ? { said: { yes: 0, maybe: 0, no: 0 } } : {}
		for (const [count, sentence] of [[1, `Jane ${did}`], [2, `Jane and 1 other ${did}`], [5, `Jane and 4 others ${did}`]] as const) {
			const body = await shown(line({ does, count, ...said }))
			expect(words(body)).toContain(` ${sentence} `)
			expect(body).toMatch(/<strong[^>]*>Jane<\/strong>/)
		}
	})

	test('an event: how many go, perhaps or not', async () => {
		const say = async (yes: number, maybe: number, no: number) => words(await shown(line({ does: 'rsvp', count: 3, said: { yes, maybe, no } })))
		expect(await say(2, 1, 0)).toMatch(/Jane and 2 others answered 2 go, 1 perhaps /)
		expect(await say(1, 0, 2)).toContain(' 1 goes, 2 do not go ')
		expect(await say(0, 0, 1)).toContain(' answered 1 does not go ')
	})

	test.each(VIEWS)('%s: the people with their links, the own post, and whether it is new', async (view) => {
		const people = [somebody('Bo', { from: null, handle: '@bo', site: null, url: '/u/bo', picture: '/u/bo/avatar.jpg?v=1' }), somebody('Mia', { from: 'mastodon', handle: '@mia@m.test', site: null, url: 'https://m.test/@mia' }), somebody('Jane')]
		const body = await inView(line({ count: 30, people }), view)
		expect(body).toMatch(/<li class="post acts/)
		expect(body).toMatch(/<a href="\/u\/bo"[^>]*aria-label="Bo, @bo"/)
		expect(body).toMatch(/<a href="https:\/\/m\.test\/@mia" rel="nofollow noopener"[^>]*aria-label="Mia, @mia@m\.test on Mastodon"/)
		expect(words(body)).toContain('and 27 more')
		expect(body.match(/How my post starts/g)).toHaveLength(view === 'list' ? 2 : 1) // in the row, and where it unfolds
		expect(body).toMatch(/<a[^>]* href="\/post\/p1"[^>]*>How my post starts<\/a>/)
		expect(words(body)).toMatch(/Jane and 29 others liked .*27 more .*Your post: You How my post starts/)
		expect(body).not.toContain('In reply to')
		expect(body).toContain(`datetime="${T(9)}"`)
		expect(marks(body)).toBe(1)
		expect(body).not.toMatch(/class="[^"]*\bh-|<h2/)
		expect(marks(await inView(line({}, { arrivedAt: T(7) }), view))).toBe(0)
	})

	test('in the list it is one row, which unfolds without JavaScript', async () => {
		const body = await inView(line({ does: 'rsvp', count: 3, said: { yes: 2, maybe: 1, no: 0 } }), 'list')
		const [, row, rest] = /<li class="post acts[^>]*>(?:<!--.*?-->)*<details[^>]*>\s*<summary class="row[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/.exec(body)!
		expect(words(row)).toMatch(/Jane and 2 others answered .*new .*How my post starts/)
		expect(row).toContain('<time')
		expect(row).not.toContain('<a ')
		expect(words(rest)).toMatch(/2 go, 1 perhaps .*Your post: You How my post starts/)
		expect(rest).toContain('href="https://jane.example/"')
		expect(words(body).match(/others answered/g)).toHaveLength(1)
		expect(words(await inView(line({}, { yours: { id: 'p1', text: '', start: null } }), 'list'))).toContain('a post without text')
	})

	test('a name is text, and an address that is none no link', async () => {
		const evil = '<b>x</b>'
		const body = await shown(line({ newest: evil, people: [somebody('x', { name: evil, site: evil, url: 'javascript:alert(1)' })] }))
		expect(body).not.toMatch(/<b>x|javascript:/)
		expect(body).toContain('&lt;b>x&lt;/b>')
	})

	test('two kinds of one post are two lines', async () => {
		const body = html(await loaded(answer({ entries: [line(), line({ does: 'repost' })] })))
		expect(body.match(/class="post acts/g)).toHaveLength(2)
	})
})

describe('what somebody wrote with a like, quote or answer', () => {
	const about = { id: 'p1', author: 'Ann', person: true, title: null, text: 'How my post starts', picture: null }
	const entry = (does: string, item_ = {}) => ({ why: 'act', arrivedAt: T(9), yours: null, response: null, there: null, act: { does }, item: item('q1', { contentMarkdown: 'my **own** words', postKind: does, act: { does, answer: does === 'rsvp' ? 'yes' : null, url: 'https://rsc.test/post/p1', words: true, gone: false, item: { ...about, ...item_ } } }) })

	test.each([['quote', 'Quoted your post'], ['rsvp', 'Answered your event'], ['like', 'Liked your post'], ['repost', 'Reposted your post'], ['bookmark', 'Bookmarked your post']])('%s: the post itself, and the own post once', async (does, why) => {
		for (const view of VIEWS) {
			const body = await inView(entry(does), view)
			expect(words(body), view).toContain(why)
			expect(body, view).toContain('my <strong>own</strong> words')
			expect(body.match(/How my post starts/g), view).toHaveLength(1)
			expect(words(body), view).toMatch(/Your post: You How my post starts/)
			expect(body, view).not.toContain('In reply to')
			expect(marks(body), view).toBe(view === 'list' ? 2 : 1) // in the row, and where it unfolds
		}
	})

	test('an event of one\'s own is said the same, with the answer', async () => {
		const body = words(await shown(entry('rsvp', { title: 'Fern walk', event: { start: '2099-01-23', end: null, place: null, zone: null, cancelled: false } })))
		expect(body).toContain('is going')
		expect(body).toMatch(/Your post: .*Fern walk/)
	})

	test('a mention that does it too says both, and whose post it is', async () => {
		const body = words(await shown({ ...entry('quote'), why: 'mention' }))
		expect(body).toMatch(/Mentioned you .*quoted .*Your post: You How my post starts/)
		expect(body).not.toContain('Quoted your post')
	})

	test('the sentence above is not said again below the name', async () => {
		expect(words(await shown(entry('quote')))).not.toContain(' quoted ')
	})

	test('elsewhere the small card names the author', async () => {
		const body = words(await shown({ ...entry('quote'), why: 'mention', act: undefined }))
		expect(body).toMatch(/Ann How my post starts/)
		expect(body).not.toContain('Your post')
	})
})

describe('what waits for the member\'s OK', () => {
	const WEB = '/me/webmentions', SET = '/me/webmentions/settings', NET = '/me/networks/answers'
	const fromWeb = (n: number, over = {}) => ({ id: `w${n}`, postId: 'p1', page: `https://s${n}.example/1`, site: `s${n}.example`, kind: 'reply', authorName: `Greg ${n}`, authorUrl: `https://s${n}.example/`, content: `<p>words ${n} <img src="https://s${n}.example/x.png"></p>`, publishedAt: T(1), changedAt: T(1), picture: 'https://pic.example/1.png', network: null, decidedByAdmin: false, postText: 'How my post starts', start: null, ownerHandle: 'ann', ...over })
	const fromNet = (n: number, over = {}) => ({ key: `k${n}`, network: 'mastodon', kind: 'answer', name: `Mia ${n}`, handle: 'mia@m.test', profile: 'https://m.test/@mia', picture: 'https://pic.example/2.png', text: `toot ${n}`, url: 'https://m.test/1', publishedAt: T(1), postId: 'p1', postText: 'How my post starts', start: null, byAdmin: false, ...over })
	const upTo = <A>(n: number, make: (i: number) => A) => Array.from({ length: n }, (_, i) => make(i + 1))
	const all = (web: number, net: number, o: { mode?: string; there?: string; siteOn?: boolean; count?: number } = {}) => ({
		[WEB]: { items: upTo(Math.min(web, 50), fromWeb), nextCursor: null },
		[SET]: { mode: o.mode ?? 'accept', siteOn: o.siteOn ?? true, rules: [], waiting: web },
		[NET]: { mode: o.there ?? 'hold', count: o.count ?? net, waiting: upTo(net, fromNet), shown: [], removed: [], blocked: [] }
	})
	const open = async (waits: Record<string, unknown>, query = '') => (await load(event(core(answer(), 200, waits), query))) as Data
	const waitsOf = async (waits: Record<string, unknown>, query = '') => { const w = (await open(waits, query)).waits; return w && [w.web.length, w.there.length, w.count, w.reach] }
	const part = (page: string) => /<section class="waits[\s\S]*?<\/section>/.exec(page)?.[0] ?? ''

	test('the newest five of each, and how many in all', async () => {
		expect(await waitsOf(all(12, 7))).toEqual([5, 5, 19, 'later'])
		expect(await waitsOf(all(1, 0))).toEqual([1, 0, 1, 'later'])
		expect(await waitsOf(all(0, 2, { mode: 'hold' }))).toEqual([0, 2, 2, 'one'])
		expect(await waitsOf(all(1, 0, { siteOn: false }))).toEqual([1, 0, 1, 'now'])
	})

	test('the whole number is what core counts, also beyond what it lists, and never less than what stands here', async () => {
		expect(await waitsOf(all(1, 100, { count: 250 }))).toEqual([1, 5, 251, 'later'])
		expect(await waitsOf(all(1, 3, { count: 1 }))).toEqual([1, 3, 4, 'later'])
	})

	test('of the websites it asks for no more than it shows', async () => {
		const fetch = core(answer(), 200, all(12, 0))
		await load(event(fetch))
		expect(fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('state='))).toEqual([expect.stringMatching(/\/me\/webmentions\?state=waiting&limit=5$/)])
	})

	test('what belongs to one interaction is folded, and its name says all there is', async () => {
		const links = (n: number) => upTo(n, (i) => `<a href="https://l${i}.example/">x</a>`).join(' ')
		const at = async (over: object) => part(html(await open({ ...all(1, 0), [WEB]: { items: [fromWeb(1, over)], nextCursor: null } })))
		const waits = (await at({ content: `<p>${links(2)}<img src="https://s1.example/x.png"></p>` })).replace(/<!--.*?-->/g, '')
		const [, label, summary, inside] = /<details class="whole[^"]*"><summary aria-label="([^"]*)"[^>]*>([^<]*)<\/summary>([\s\S]*?)<\/details>/.exec(waits)!
		expect([label, summary]).toEqual(['2 links, 1 picture, addresses from Greg 1, s1.example', '2 links, 1 picture, addresses'])
		for (const address of ['https://l1.example/', 'https://l2.example/', 'https://s1.example/x.png', 'Page: https://s1.example/1', 'Author: https://s1.example/']) expect(words(inside), address).toContain(address)
		expect(words(waits.replace(inside, ''))).not.toMatch(/Links to|Pictures|Page:|Author:/)
		expect(await at({ content: '' })).toMatch(/<summary[^>]*>Addresses</)
		expect(await at({ content: `<p>${links(12)}</p>` })).toMatch(/<summary[^>]*>12 links, addresses</)
	})

	test('one\'s own post has one name and one picture in both lists', async () => {
		const me = { user: { id: 'u1', handle: 'ann', displayName: 'Ann Miller', avatar: 'v1' }, isAnonymous: false }
		at.page.data = { me }
		try {
			const own = part(html({ ...(await open(all(1, 1))), me })).match(/<img[^>]*>/g)
			expect(own).toHaveLength(2)
			for (const img of own!) expect(img).toContain('src="/u/ann/avatar.jpg?v=v1"')
			at.page.data = { me: { user: { ...me.user, avatar: null } } }
			expect(new Set(part(html({ ...(await open(all(1, 1))), me })).match(/--hue:\d+(?=[^>]*>A<)/g)).size).toBe(1)
		} finally { at.page.data = {} }
	})

	test('nothing that waits, an older page, and networks that are off', async () => {
		expect(await waitsOf(all(0, 0))).toBeNull()
		expect(await waitsOf(all(3, 3), '?before=a')).toBeNull()
		expect(await waitsOf(all(0, 3, { there: 'off' }))).toBeNull()
		expect(await waitsOf(all(1, 3, { there: 'off' }))).toEqual([1, 0, 1, 'later'])
	})

	test('one of the two does not come: the other does, and the rest of the page', async () => {
		const without = (...paths: string[]) => Object.fromEntries(Object.entries(all(3, 2)).filter(([p]) => !paths.includes(p)))
		expect(await waitsOf(without(WEB))).toEqual([0, 2, 2, 'later'])
		expect((await waitsOf(without(SET)))?.slice(0, 3)).toEqual([0, 2, 2]) // or nobody could say what Approve does
		expect(await waitsOf(without(NET))).toEqual([3, 0, 3, 'later'])
		const none = await open({})
		expect(none).toMatchObject({ waits: null, entries: [{ why: 'mention' }, { why: 'reply' }] })
		expect(none).not.toHaveProperty('coreDown')
	})

	test('above the entries: a heading with the number, the same buttons, and nothing that tells the sender', async () => {
		const page = html(await open(all(2, 1))), waits = part(page)
		expect(waits).toMatch(/aria-labelledby="(\w+)"[^>]*>[\s\S]*<h2 id="\1"[^>]*>Waiting for your OK \(3\)<\/h2>/)
		expect(page.indexOf('<section class="waits')).toBeLessThan(page.indexOf('class="timeline'))
		for (const label of ['Approve Greg 1, s1.example', 'Hide Greg 1, s1.example', 'Block person Greg 1, s1.example', 'Block site s2.example', 'Approve Mia 1', 'Hide Mia 1', 'Block Mia 1']) expect(waits).toContain(`aria-label="${label}"`)
		expect(waits).toContain('Approve shows an interaction and everything else from that sender, now and later.')
		expect(waits).not.toContain('<img')
		expect(waits).not.toMatch(/href="https:\/\/s\d/)
		expect(waits).toContain('href="https://m.test/@mia"')
		expect(waits).not.toMatch(/<nav|All 3 that wait/)
		expect([...waits.matchAll(/<form[^>]* action="([^"]*)"/g)].map((m) => m[1])).toEqual(['?/act#said', '?/act#said', '?/answer#said'])
	})

	test('only from the networks: no list for websites that says it is empty', async () => {
		const waits = part(html(await open(all(0, 1))))
		expect(waits).toContain('toot 1')
		expect(waits).not.toMatch(/Nothing is waiting|<h3/)
		expect(waits).toContain('Approve shows only this one. Others from that person wait too, until you choose another setting under Settings, Moderation.')
		expect(part(html(await open(all(0, 1, { there: 'show' }))))).toContain('Approve shows only this one. New ones are shown at once.')
	})

	test('both kinds: each under its heading, with what Approve does there; only websites: no heading', async () => {
		const waits = words(part(html(await open(all(1, 1)))))
		const order = ['From websites', 'Approve shows an interaction and everything else', 'Greg 1', 'From Mastodon and Bluesky', 'Approve shows only this one.', 'Mia 1'].map((w) => waits.indexOf(w))
		expect(order).not.toContain(-1)
		expect(order).toEqual([...order].sort((a, b) => a - b))
		expect(part(html(await open(all(1, 0))))).not.toMatch(/<h3|Approve shows only/)
	})

	test('more than stand here: the way to all', async () => {
		expect(part(html(await open(all(12, 0))))).toMatch(/<a [^>]*href="\/settings\/moderation\?state=waiting"[^>]*>All 12 that wait<\/a>/)
	})

	test('what was done is said once, also when nothing waits any more', async () => {
		for (const waits of [all(1, 1), all(0, 0)]) for (const form of [{ at: 'list', id: 'w9', done: 'Shown.' }, { there: { at: 'list', done: 'Shown.' } }, { at: 'list', id: 'w9', error: 'Shown.' }]) {
			const page = html(await open(waits), form)
			expect(page.match(/id="said"/g)).toHaveLength(1)
			expect(page.match(/>Shown\.</g)).toHaveLength(1)
			expect(part(page)).not.toContain('id="said"')
		}
		expect(html(await open(all(1, 1)))).not.toContain('id="said"')
		expect(html(await open({}), { error: 'asOf invalid' })).toMatch(/role="alert"[^>]*>asOf invalid</)
	})

	test('the buttons do here what they do in the settings', async () => {
		const post = async (action: 'act' | 'answer', fields: Record<string, string>) => {
			const fetch = vi.fn(async (..._: unknown[]) => Response.json({ ok: true }))
			const said = await actions[action]({ fetch, cookies: session, url: new URL(`http://web.test/for-you?/${action}`), request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams(fields) }) } as never)
			return [said, ...fetch.mock.calls.map(([u, init]) => `${new URL(String(u)).pathname} ${(init as RequestInit).body}`)]
		}
		const response = JSON.stringify({ id: 'w1', changedAt: T(1), name: 'Greg', site: 's1.example', named: true, reach: 'later' })
		expect(await post('act', { verb: 'approve', response })).toEqual([{ at: 'list', done: 'Shown. Later interactions from Greg on s1.example appear directly.' }, `/me/webmentions/w1 {"action":"approve","changedAt":"${T(1)}"}`])
		expect(await post('answer', { do: 'show', key: 'k1', name: 'Mia', network: 'mastodon' })).toEqual([{ there: { at: 'list', done: 'Shown: the interaction from Mia on Mastodon.' } }, '/me/networks/answers/k1 {"do":"show"}'])
	})
})

describe('load', () => {
	test('reads the page with the session, and never posts', async () => {
		const fetch = core(answer())
		const data = (await load(event(fetch, '?before=a~b%26'))) as Data
		// Once more for the numbers below the posts, which are asked for in a body and change nothing.
		expect(fetch.mock.calls.map(([u]) => new URL(String(u)).pathname)).toEqual(['/me/for-you', '/numbers']) // nothing of what waits: an older page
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
		['a line without people', answer({ entries: [line({ people: undefined })] })],
		['a line with somebody without a name', answer({ entries: [line({ people: [{ url: '/u/x' }] })] })],
		['a line of a kind that is none', answer({ entries: [line({ does: 'quote' })] })],
		['a line whose number is none', answer({ entries: [line({ count: '5' })] })],
		['a line about no post', answer({ entries: [line({}, { yours: null })] })],
		['a line of an event without its numbers', answer({ entries: [line({ does: 'rsvp' })] })],
		['a mention with an unknown act', answer({ entries: [{ ...mention, act: { does: 'constructor' } }] })],
		['an unknown act', answer({ entries: [{ ...mention, why: 'act', act: { does: 'constructor' } }] })],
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
		expect(page).toContain('Nothing here yet. When somebody mentions you, or answers or likes one of your posts, you find it here.')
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
