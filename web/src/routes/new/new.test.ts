import { describe, expect, test, vi } from 'vitest'
import { isRedirect } from '@sveltejs/kit'
import { actions, load } from './+page.server.ts'
import { GET as oldPage } from '../reply/+server.ts'

const session = { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
const card = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving', summary: null, author: { name: 'Jane', url: null }, authorPhoto: false, picture: false }
const core = (body: unknown, status = 200) => vi.fn(async (..._: unknown[]) => new Response(JSON.stringify(body), { status }))
const down = () => vi.fn(async (..._: unknown[]): Promise<Response> => { throw new TypeError('fetch failed') })
const location = (p: unknown) => Promise.resolve(p).then(() => null, (e) => (isRedirect(e) ? [e.status, e.location] : Promise.reject(e)))

const open = (fetch: unknown, query = '', o: { me?: object | null; cookies?: unknown; isDataRequest?: boolean; method?: string; dest?: string } = {}) =>
	load({
		fetch, cookies: o.cookies ?? session, url: new URL(`http://web.test/new${query || '?type=reply'}`), isDataRequest: o.isDataRequest ?? false, request: { method: o.method ?? 'GET', headers: new Headers(o.dest ? { 'sec-fetch-dest': o.dest } : {}) },
		parent: async () => ({ me: o.me === undefined ? { isAnonymous: false } : o.me })
	} as never)
const TO = '?type=reply&to=https%3A%2F%2Fjane.example%2Fmoving%3Fa%3D1%26b%3D2'

describe('opening the page', () => {
	test('core is asked nothing for visitors, guests, and without an address', async () => {
		const fetch = core({ kind: 'card', card })
		expect(await open(fetch, TO, { cookies: { getAll: () => [] } })).toMatchObject({ who: 'out', to: 'https://jane.example/moving?a=1&b=2', looked: null })
		expect(await open(fetch, TO, { me: { isAnonymous: true } })).toMatchObject({ who: 'guest', looked: null })
		expect(await open(fetch)).toMatchObject({ who: 'member', to: '', looked: null, origin: 'http://web.test' })
		expect(await open(fetch, '?type=reply&to=%20')).toMatchObject({ to: '', looked: null })
		expect(fetch).not.toHaveBeenCalled()
	})

	test('a session that has ended is told to log in; one that core could not look at is not', async () => {
		expect(await open(core({ error: 'authentication required' }, 401), TO, { me: null })).toMatchObject({ who: 'out', looked: null })
		expect(await open(core({ error: 'x' }, 500), TO, { me: null })).toMatchObject({ who: 'down', looked: null })
		expect(await open(down(), TO, { me: null })).toMatchObject({ who: 'down', to: 'https://jane.example/moving?a=1&b=2', looked: null })
	})

	test('after a refused reply nothing leads away: the text is only on this page', async () => {
		expect(await open(core({ kind: 'post', id: 'p1' }), TO, { method: 'POST' })).toMatchObject({ who: 'member', looked: { kind: 'post', id: 'p1' } })
	})

	test('pointing at a link to here only fills in the address', async () => {
		const fetch = core({ kind: 'card', card })
		expect(await open(fetch, TO, { isDataRequest: true })).toMatchObject({ who: 'member', to: 'https://jane.example/moving?a=1&b=2', looked: null })
		expect(fetch).not.toHaveBeenCalled()
	})

	test('a picture, frame or script in a post that leads here reads nothing; a page does', async () => {
		const fetch = core({ kind: 'card', card })
		for (const dest of ['image', 'iframe', 'video', 'script', 'empty']) expect(await open(fetch, TO, { dest }), dest).toMatchObject({ who: 'member', looked: null })
		expect(fetch).not.toHaveBeenCalled()
		expect(await open(fetch, TO, { dest: 'document' })).toMatchObject({ looked: { kind: 'card' } })
	})

	test('a member\'s address is looked up in their name', async () => {
		const fetch = core({ kind: 'card', card, authorPhoto: null, picture: null })
		expect(await open(fetch, TO)).toMatchObject({ who: 'member', looked: { kind: 'card', card } })
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
		expect([new URL(url).pathname, init.method, JSON.parse(String(init.body))]).toEqual(['/me/page-cards', 'POST', { url: 'https://jane.example/moving?a=1&b=2' }])
		expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s')
	})

	test('a post RSC has leads to its own reply form', async () => {
		expect(await location(open(core({ kind: 'post', id: 'a/b' }), TO))).toEqual([303, '/post/a%2Fb#reply'])
	})

	test.each([
		{ kind: 'bare', url: 'https://jane.example/moving', why: 'There is no page at that address.' },
		{ kind: 'refused', why: 'That is not a web address.' }
	])('$kind is handed on as it is', async (looked) => {
		expect(await open(core(looked), TO)).toMatchObject({ looked })
	})

	test('core unreachable: on with the address alone, and says so; an address that is none, and an answer that is one, are refused', async () => {
		const bare = { who: 'member', looked: { kind: 'bare', url: 'https://jane.example/moving?a=1&b=2', why: 'RSC reads the page when this goes out.' } }
		expect(await open(down(), TO)).toMatchObject(bare)
		for (const status of [502, 503, 504]) expect(await open(vi.fn(async () => Response.json({ error: 'x' }, { status })), TO)).toMatchObject(bare)
		const refused = { who: 'member', looked: { kind: 'refused', why: 'The server could not be reached. Try again in a moment.' } }
		expect(await open(down(), '?type=reply&to=hello')).toMatchObject(refused)
		expect(await open(vi.fn(async () => Response.json({ error: 'x' }, { status: 500 })), TO)).toMatchObject(refused)
	})
})

describe('publishing', () => {
	const publish = (fetch: unknown, fields: Record<string, string>) =>
		actions.publish({ fetch, cookies: session, url: new URL(`http://web.test/new${TO}&/publish`), request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams({ type: 'reply', ...fields }) }) } as never)
	const sent = (fetch: ReturnType<typeof core>) => JSON.parse(String((fetch.mock.calls[0][1] as RequestInit).body))

	test('a full list of posts that wait says so, in core\'s words', async () => {
		const said = 'You already have 10 posts waiting for review.'
		expect(await publish(core({ error: said, code: 'full' }, 409), { content: 'Yes', card: 'c1' })).toMatchObject({ status: 400, data: { error: said, content: 'Yes' } })
	})

	test('sends the text and the card\'s id, never what the card says, and goes to the post', async () => {
		const fetch = core({ post: { id: 'p1' } }, 201)
		expect(await location(publish(fetch, { content: ' Yes ', card: 'c1', url: 'https://other.example/', title: 'Forged' }))).toEqual([303, '/post/p1?replied=1'])
		expect(sent(fetch)).toEqual({ content: 'Yes', replyPage: { card: 'c1' } })
	})

	test('without a card, the address alone', async () => {
		const fetch = core({ post: { id: 'p1' } }, 201)
		await location(publish(fetch, { content: 'Yes', url: 'https://jane.example/moving' }))
		expect(sent(fetch)).toEqual({ content: 'Yes', replyPage: { url: 'https://jane.example/moving' } })
	})

	test('a reply that waits for approval', async () => {
		expect(await location(publish(core({ held: true }, 202), { content: 'Yes', card: 'c1' }))).toEqual([303, '/?held=1&replied=1'])
	})

	test('an empty text is not sent', async () => {
		const fetch = core({})
		expect(await publish(fetch, { content: '  ', card: 'c1' })).toMatchObject({ status: 400, data: { error: 'Write something first.' } })
		expect(fetch).not.toHaveBeenCalled()
	})

	test.each([
		[409, 'that page has to be read again', 409, 'That page has to be read again.'],
		[409, 'You already have 10 posts waiting for review.', 400, 'You already have 10 posts waiting for review.'],
		[400, 'replyPage invalid', 400, 'RSC cannot use that address. Use another one.'],
		[400, 'content invalid', 400, 'That is too long. A post can have at most 100,000 characters.'],
		[401, 'authentication required', 400, 'You are no longer logged in. Log in in another tab, then publish again.'],
		[403, 'registration required', 400, 'Register to answer pages on other sites.'],
		[500, 'internal error', 500, 'Something went wrong on the server. Try again in a moment.']
	])('core answers %i "%s": the text is kept', async (status, error, shown, says) => {
		expect(await publish(core({ error }, status), { content: 'Yes', card: 'c1' })).toMatchObject({ status: shown, data: { error: says, content: 'Yes' } })
	})

	test('a text too large for core to read says so', async () => {
		const fetch = vi.fn(async () => new Response('payload too large', { status: 413 }))
		expect(await publish(fetch, { content: 'Yes', card: 'c1' })).toMatchObject({ status: 400, data: { error: 'That is too long. A post can have at most 100,000 characters.', content: 'Yes' } })
	})

	test('core unreachable: the text is kept', async () => {
		expect(await publish(down(), { content: 'Yes', card: 'c1' })).toMatchObject({ status: 500, data: { error: 'The server could not be reached. Try again in a moment.', content: 'Yes' } })
	})
})

describe('reading a page from the "New post" window', () => {
	const look = async (fetch: unknown, to: string, cookies: unknown = session) =>
		actions.look({ fetch, cookies, url: new URL('http://web.test/new?/look'), request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams({ to }) }) } as never)

	test('gives what core found, in the member\'s name', async () => {
		const fetch = core({ kind: 'card', card, authorPhoto: null, picture: null })
		expect(await look(fetch, ' https://jane.example/moving ')).toEqual({ looked: { kind: 'card', card, authorPhoto: null, picture: null } })
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
		expect([new URL(url).pathname, init.method, JSON.parse(String(init.body))]).toEqual(['/me/page-cards', 'POST', { url: 'https://jane.example/moving' }])
		expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s')
	})

	test('says what is wrong in words, and asks nothing without an address or a session', async () => {
		const fetch = core({ error: 'x' })
		expect(await look(fetch, ' ')).toMatchObject({ status: 400, data: { error: 'Enter the address of the page.' } })
		expect(await look(fetch, 'https://jane.example/', { getAll: () => [] })).toMatchObject({ status: 401, data: { error: expect.stringContaining('no longer logged in') } })
		expect(fetch).not.toHaveBeenCalled()
		expect(await look(core({ error: 'authentication required' }, 401), 'https://jane.example/')).toMatchObject({ status: 401, data: { error: expect.stringContaining('no longer logged in') } })
		expect(await look(core({ error: 'registration required' }, 403), 'https://jane.example/')).toMatchObject({ status: 403, data: { error: 'Register to answer pages on other sites.' } })
		expect(await look(down(), 'https://jane.example/')).toMatchObject({ status: 503, data: { error: 'The server could not be reached. Try again in a moment.' } })
	})
})

describe('the other types', () => {
	const publish = (fetch: unknown, fields: Record<string, string>, cookies: unknown = session) =>
		actions.publish({ fetch, cookies, url: new URL('http://web.test/new?/publish'), getClientAddress: () => '203.0.113.1', request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams(fields) }) } as never)
	const sent = (fetch: ReturnType<typeof core>) => fetch.mock.calls.map(([u, i]) => [new URL(String(u)).pathname, (i as RequestInit)?.body ? JSON.parse(String((i as RequestInit).body)) : null]).filter(([p]) => p !== '/me')

	test.each([
		[{ type: 'article', title: ' Maps ', content: 'x' }, '/posts', { title: 'Maps', content: 'x' }],
		[{ type: 'note', title: 'not sent', content: 'x' }, '/posts', { content: 'x' }],
		[{ type: 'like', card: 'c1' }, '/acts', { does: 'like', card: 'c1' }],
		[{ type: 'bookmark', post: 'p9' }, '/acts', { does: 'bookmark', post: 'p9' }],
		[{ type: 'bookmark', url: 'https://a.example/', content: 'For May', copies: 'f', copy: 'mastodon' }, '/posts', { content: 'For May', act: { does: 'bookmark', url: 'https://a.example/' }, copies: { to: ['mastodon'], form: 'f', member: '' } }],
		[{ type: 'quote', post: 'p9', content: 'Look' }, '/posts', { content: 'Look', act: { does: 'quote', post: 'p9' } }],
		[{ type: 'reply', post: 'p9', content: 'Yes' }, '/posts', { content: 'Yes', inReplyTo: 'p9' }]
	])('%o', async (fields, path, body) => {
		const fetch = core({ post: { id: 'n1' }, id: 'n1' }, 201)
		expect(await location(publish(fetch, fields as never))).toEqual([303, '/post/n1?replied=1'])
		expect(sent(fetch)).toEqual([[path, body]])
	})

	test('what is missing is said, and nothing is sent', async () => {
		const fetch = core({})
		for (const [fields, error] of [[{ type: 'article', content: 'x' }, 'Give your article a title.'], [{ type: 'like' }, 'Enter the address of the page.'], [{ type: 'quote', card: 'c' }, 'Write something first.'], [{ type: 'nothing' }, 'Write something first.']] as const) {
			expect(await publish(fetch, fields)).toMatchObject({ status: 400, data: { error } })
		}
		expect(fetch).not.toHaveBeenCalled()
		expect(await publish(core({}), { type: 'photo' })).toMatchObject({ status: 400, data: { error: 'Add a picture first.' } })
	})

	test('done before: says so, leads there, and keeps the words', async () => {
		expect(await publish(core({ error: 'done before', code: 'had', id: 'old' }, 409), { type: 'bookmark', card: 'c1', content: 'mine' })).toMatchObject({ status: 409, data: { had: 'old', content: 'mine', error: expect.stringContaining('already') } })
		expect(await publish(core({ error: 'x', code: 'waiting' }, 403), { type: 'like', card: 'c1' })).toMatchObject({ data: { error: 'This comes with your approval.' } })
	})

	test('only one\'s own words begin the session of a guest', async () => {
		const none = { getAll: () => [], set: vi.fn(), delete: vi.fn() }
		const like = core({ error: 'authentication required' }, 401)
		await publish(like, { type: 'like', card: 'c1' }, none)
		expect(like.mock.calls.some(([u]) => String(u).includes('anonymous'))).toBe(false)
		expect(await open(core({}), '?type=article', { cookies: { getAll: () => [] } })).toMatchObject({ type: 'article', who: 'member', looked: null })
	})

	test('a page that is a post here can be quoted or liked from here', async () => {
		expect(await open(core({ kind: 'post', id: 'p1' }), TO.replace('reply', 'like'))).toMatchObject({ type: 'like', looked: { kind: 'post', id: 'p1' } })
	})

	test('the old address of the bookmark', async () => {
		const at = (q: string) => location(Promise.resolve().then(() => oldPage({ url: new URL(`http://web.test/reply${q}`) } as never)))
		expect(await at('?to=https%3A%2F%2Fa.example%2F%3Fb%3D1%26c')).toEqual([303, '/new?type=reply&to=https%3A%2F%2Fa.example%2F%3Fb%3D1%26c'])
		expect(await at('')).toEqual([303, '/new?type=reply'])
	})
})

test('a reply to an event with an answer is an RSVP, with words or without; without either nothing is sent', async () => {
	const sent: unknown[] = []
	const fetch = vi.fn(async (u: unknown, init?: RequestInit) => { sent.push([new URL(String(u)).pathname, JSON.parse(String(init?.body))]); return Response.json({ id: 'r1', post: { id: 'r1' } }, { status: 201 }) })
	const publish = (fields: Record<string, string>) =>
		Promise.resolve(actions.publish({ fetch, cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }, url: new URL('http://web.test/new?/publish'), getClientAddress: () => '203.0.113.1', request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams({ type: 'reply', card: 'c1', event: '1', ...fields }) }) } as never)).catch((e: unknown) => e)
	expect(await publish({ answer: 'yes' })).toMatchObject({ status: 303, location: '/post/r1?replied=1' })
	await publish({ answer: 'no', content: 'Next time' })
	expect(await publish({})).toMatchObject({ status: 400, data: { error: 'Choose an answer or write something.' } })
	await publish({ content: 'Only words' })
	expect(await publish({ type: 'rsvp' })).toMatchObject({ status: 400, data: { error: 'Choose an answer.' } })
	expect(await publish({ type: 'rsvp', answer: 'maybe' })).toMatchObject({ status: 303 })
	expect(sent.pop()).toMatchObject(['/acts', { does: 'rsvp', answer: 'maybe', card: 'c1' }])
	const pictured = new FormData()
	for (const [k, v] of Object.entries({ type: 'reply', card: 'c1', event: '1', answer: 'yes', pictures: '1' })) pictured.set(k, v)
	pictured.set('p0.file', new File(['x'], 'a.jpg'))
	expect(await actions.publish({ fetch, cookies: { getAll: () => [] }, url: new URL('http://web.test/new?/publish'), request: new Request('http://web.test/', { method: 'POST', body: pictured }) } as never)).toMatchObject({ status: 400, data: { error: expect.stringContaining('no pictures') } })
	expect(sent).toMatchObject([['/acts', { does: 'rsvp', answer: 'yes', card: 'c1' }], ['/posts', { content: 'Next time', act: { does: 'rsvp', answer: 'no', card: 'c1' } }], ['/posts', { content: 'Only words', replyPage: { card: 'c1' } }]])
})

test('an event: name and start, with the zone the device said; what is missing or wrong is said, and nothing is lost', async () => {
	const publish = async (fields: Record<string, string>, fetch: ReturnType<typeof core>) => {
		const body = new URLSearchParams({ type: 'event', content: '', ...fields })
		return actions.publish({ request: new Request('http://web.test/new?type=event', { method: 'POST', body }), url: new URL('http://web.test/new?type=event'), cookies: session, fetch } as never)
	}
	const walk = { title: 'Walk', day: '2099-01-23', time: '10:00', zone: '+01:00', endTime: '12:30', endZone: '+01:00', place: 'Quay' }
	const ok = core({ post: { id: 'p1' } })
	expect(await location(publish(walk, ok))).toEqual([303, '/post/p1?replied=1'])
	expect(JSON.parse((ok.mock.calls.at(-1)![1] as RequestInit).body as string)).toMatchObject({ title: 'Walk', content: '', event: { start: '2099-01-23T10:00+01:00', end: '2099-01-23T12:30+01:00', place: 'Quay' } })
	const no = core({ error: 'end invalid', code: 'end' }, 400)
	expect(await publish(walk, no)).toMatchObject({ status: 400, data: { error: 'It ends before it starts.', title: 'Walk', when: { day: '2099-01-23', time: '10:00', endTime: '12:30', place: 'Quay' } } })
	expect(await publish({ ...walk, title: '' }, no)).toMatchObject({ data: { error: 'Give your event a name.' } })
	expect(await publish({ ...walk, day: '' }, no)).toMatchObject({ data: { error: 'Say on which day it starts.' } })
	expect(no).toHaveBeenCalledTimes(1)
})
