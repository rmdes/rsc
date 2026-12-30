import { describe, expect, test, vi } from 'vitest'
import { isRedirect } from '@sveltejs/kit'
import { actions, load } from './+page.server.ts'

const session = { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
const card = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving', summary: null, author: { name: 'Jane', url: null }, authorPhoto: false, picture: false }
const core = (body: unknown, status = 200) => vi.fn(async (..._: unknown[]) => new Response(JSON.stringify(body), { status }))
const down = () => vi.fn(async (..._: unknown[]): Promise<Response> => { throw new TypeError('fetch failed') })
const location = (p: unknown) => Promise.resolve(p).then(() => null, (e) => (isRedirect(e) ? [e.status, e.location] : Promise.reject(e)))

const open = (fetch: unknown, query = '', o: { me?: object | null; cookies?: unknown; isDataRequest?: boolean; method?: string; dest?: string } = {}) =>
	load({
		fetch, cookies: o.cookies ?? session, url: new URL(`http://web.test/reply${query}`), isDataRequest: o.isDataRequest ?? false, request: { method: o.method ?? 'GET', headers: new Headers(o.dest ? { 'sec-fetch-dest': o.dest } : {}) },
		parent: async () => ({ me: o.me === undefined ? { isAnonymous: false } : o.me })
	} as never)
const TO = '?to=https%3A%2F%2Fjane.example%2Fmoving%3Fa%3D1%26b%3D2'

describe('opening the page', () => {
	test('core is asked nothing for visitors, guests, and without an address', async () => {
		const fetch = core({ kind: 'card', card })
		expect(await open(fetch, TO, { cookies: { getAll: () => [] } })).toMatchObject({ who: 'out', to: 'https://jane.example/moving?a=1&b=2', looked: null })
		expect(await open(fetch, TO, { me: { isAnonymous: true } })).toMatchObject({ who: 'guest', looked: null })
		expect(await open(fetch)).toMatchObject({ who: 'member', to: '', looked: null, origin: 'http://web.test' })
		expect(await open(fetch, '?to=%20')).toMatchObject({ to: '', looked: null })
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

	test('core unreachable: says so', async () => {
		expect(await open(down(), TO)).toMatchObject({ who: 'member', looked: { kind: 'refused', why: 'The server could not be reached. Try again in a moment.' } })
	})
})

describe('publishing', () => {
	const publish = (fetch: unknown, fields: Record<string, string>) =>
		actions.publish({ fetch, cookies: session, url: new URL(`http://web.test/reply${TO}&/publish`), request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams(fields) }) } as never)
	const sent = (fetch: ReturnType<typeof core>) => JSON.parse(String((fetch.mock.calls[0][1] as RequestInit).body))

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
		[400, 'replyPage invalid', 400, 'RSC cannot reply to that address. Use another one.'],
		[400, 'content invalid', 400, 'That is too long. A reply can have at most 100,000 characters.'],
		[401, 'authentication required', 400, 'You are no longer logged in. Log in in another tab, then publish again.'],
		[403, 'registration required', 400, 'Register to reply to pages on other sites.'],
		[500, 'internal error', 500, 'Something went wrong on the server. Try again in a moment.']
	])('core answers %i "%s": the text is kept', async (status, error, shown, says) => {
		expect(await publish(core({ error }, status), { content: 'Yes', card: 'c1' })).toMatchObject({ status: shown, data: { error: says, content: 'Yes' } })
	})

	test('a text too large for core to read says so', async () => {
		const fetch = vi.fn(async () => new Response('payload too large', { status: 413 }))
		expect(await publish(fetch, { content: 'Yes', card: 'c1' })).toMatchObject({ status: 400, data: { error: 'That is too long. A reply can have at most 100,000 characters.', content: 'Yes' } })
	})

	test('core unreachable: the text is kept', async () => {
		expect(await publish(down(), { content: 'Yes', card: 'c1' })).toMatchObject({ status: 500, data: { error: 'The server could not be reached. Try again in a moment.', content: 'Yes' } })
	})
})

describe('reading a page from the "New post" window', () => {
	const look = async (fetch: unknown, to: string, cookies: unknown = session) =>
		actions.look({ fetch, cookies, url: new URL('http://web.test/reply?/look'), request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams({ to }) }) } as never)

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
		expect(await look(core({ error: 'registration required' }, 403), 'https://jane.example/')).toMatchObject({ status: 403, data: { error: 'Register to reply to pages on other sites.' } })
		expect(await look(down(), 'https://jane.example/')).toMatchObject({ status: 503, data: { error: 'The server could not be reached. Try again in a moment.' } })
	})
})
