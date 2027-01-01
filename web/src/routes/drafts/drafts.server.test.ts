import { describe, expect, test, vi } from 'vitest'
import { handle } from '../../hooks.server.ts'
import { POST } from './+server.ts'

const N = '11111111-1111-4111-8111-111111111111', OLD = '22222222-2222-4222-8222-222222222222'
const member = { user: { id: 'u1' }, isAnonymous: false }, guest = { user: { id: 'g1' }, isAnonymous: true }
const answer = (body: unknown, status = 200, headers?: HeadersInit) => () => new Response(JSON.stringify(body), { status, headers })

// Core, by path. A list: one answer for each call, the last for all after it. Anything else: 404.
function core(over: Record<string, (() => Response) | (() => Response)[]> = {}) {
	const paths: Record<string, (() => Response) | (() => Response)[]> = { '/me': answer(member), '/posts': answer({ post: { id: 'p1' } }, 201), ...over }
	const calls: { path: string; body: any }[] = []
	const fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
		const path = new URL(String(input)).pathname
		calls.push({ path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body })
		const a = paths[path]
		return Array.isArray(a) ? (a.length > 1 ? a.shift()! : a[0])() : (a?.() ?? new Response('{}', { status: 404 }))
	})
	return { fetch, calls, paths: () => calls.map((c) => c.path), sent: (path: string) => calls.filter((c) => c.path === path).map((c) => c.body) }
}

function form(over: Record<string, string | string[] | File> = {}) {
	const f = new FormData()
	for (const [k, v] of Object.entries({ id: N, member: 'u1', type: 'note', content: 'Hello', ...over })) for (const x of [v].flat()) f.append(k, x)
	return f
}

async function send(c: ReturnType<typeof core>, body: FormData, session = true) {
	const set = vi.fn()
	const res = await POST({
		fetch: c.fetch, url: new URL('http://web.test/drafts'), getClientAddress: () => '1.2.3.4',
		cookies: { getAll: () => (session ? [{ name: 'rsc.session_token', value: 's' }] : []), set, delete: vi.fn() },
		request: new Request('http://web.test/drafts', { method: 'POST', body })
	} as never)
	return { status: res.status, set, ...((await res.json()) as Record<string, any>) } as Record<string, any>
}

const refusedBy = (error: string, status: number, code?: string, id?: string) => answer({ error, code, id }, status)

describe('whose draft', () => {
	test('a member\'s without a session waits for the login', async () => {
		const c = core()
		expect(await send(c, form(), false)).toMatchObject({ status: 401, code: 'login' })
		expect(c.fetch).not.toHaveBeenCalled()
	})

	test('a guest\'s session comes in an answer of its own', async () => {
		const c = core({ '/api/auth/sign-in/anonymous': answer({}, 200, [['set-cookie', 'rsc.session_token=g; Path=/']]) })
		const said = await send(c, form({ member: '' }), false)
		expect(said).toMatchObject({ status: 200, code: 'session' })
		expect(said.set).toHaveBeenCalledWith('rsc.session_token', 'g', expect.anything())
		expect(c.paths()).toEqual(['/api/auth/sign-in/anonymous'])
	})

	test('another account', async () => {
		const c = core({ '/me': answer({ user: { id: 'u2' }, isAnonymous: false }) })
		expect(await send(c, form())).toMatchObject({ status: 409, code: 'other' })
		expect(c.paths()).toEqual(['/me'])
	})

	test.each([{}, { type: 'reply', post: 'p0' }] as Record<string, string>[])('a session that ends in between: it waits, and no guest publishes it: %j', async (over) => {
		const c = core({ '/me': [answer(member), answer({}, 401)], '/posts': answer({}, 401), '/api/auth/sign-in/anonymous': answer({}, 200, [['set-cookie', 'rsc.session_token=g; Path=/']]) })
		expect(await send(c, form(over))).toMatchObject({ status: 401, code: 'login' })
		expect(c.paths()).toEqual(['/me', '/posts'])
	})

	test('a guest\'s own', async () => {
		expect(await send(core({ '/me': answer(guest) }), form({ member: '' }))).toMatchObject({ status: 200, ok: true, id: 'p1' })
	})

	test('core did not say who', async () => {
		expect(await send(core({ '/me': answer({}, 500) }), form())).toMatchObject({ status: 503 })
	})

	test('a number that is none', async () => {
		const c = core()
		expect(await send(c, form({ id: '1' }))).toMatchObject({ status: 400 })
		expect(c.fetch).not.toHaveBeenCalled()
	})
})

describe('sent before', () => {
	const known = answer({ known: true, id: 'p1' }), gone = answer({ known: true, id: null })
	const photo = { type: 'bookmark', content: '', url: 'https://jane.example/a', pictures: '1', 'p0.file': new File(['x'], 'x.png') }

	test('tried and arrived: nothing is uploaded or read', async () => {
		const c = core({ [`/me/posted/${N}`]: known })
		expect(await send(c, form({ ...photo, tried: '1' }))).toMatchObject({ status: 200, ok: true, id: 'p1', location: '/post/p1' })
		expect(c.paths()).toEqual(['/me', `/me/posted/${N}`])
	})

	test('tried and went to review: no claim that it still waits', async () => {
		expect(await send(core({ [`/me/posted/${N}`]: gone }), form({ tried: '1' }))).toMatchObject({ ok: true, id: null, held: false, location: '/' })
	})

	test('the same when only the post itself tells', async () => {
		const c = core({ '/posts': answer({ before: true, post: null, held: true }) })
		expect(await send(c, form({ shared: '1' }))).toMatchObject({ status: 200, ok: true, id: null, held: false, location: '/' })
	})

	test('changed after it went out', async () => {
		const c = core({ [`/me/posted/${OLD}`]: known })
		expect(await send(c, form({ was: [OLD] }))).toMatchObject({ status: 409, code: 'changed', link: '/post/p1' })
		expect(c.paths()).toEqual(['/me', `/me/posted/${OLD}`])
	})

	test('changed after it went to review: no link', async () => {
		const said = await send(core({ [`/me/posted/${OLD}`]: gone }), form({ was: [OLD] }))
		expect(said).toMatchObject({ status: 409, code: 'changed' })
		expect(said.link).toBeUndefined()
	})
})

describe('going out', () => {
	test('a note, with its number', async () => {
		const c = core()
		expect(await send(c, form())).toMatchObject({ status: 200, ok: true, id: 'p1', held: false, location: '/post/p1' })
		expect(c.sent('/posts')).toEqual([{ content: 'Hello', once: N }])
	})

	test('held for review', async () => {
		expect(await send(core({ '/posts': answer({ held: true }, 202) }), form())).toMatchObject({ ok: true, held: true, location: '/?held=1' })
	})

	test('a copy that was missed', async () => {
		const said = await send(core({ '/posts': answer({ post: { id: 'p1' }, missed: ['mastodon'] }, 201) }), form())
		expect(said.location).toMatch(/missed=mastodon$/)
	})

	test('a reply to a post, by a guest', async () => {
		const c = core({ '/me': answer(guest) })
		expect(await send(c, form({ member: '', type: 'reply', post: 'p0' }))).toMatchObject({ ok: true })
		expect(c.sent('/posts')).toEqual([{ content: 'Hello', inReplyTo: 'p0', once: N }])
	})

	const card = { kind: 'card', card: { id: 'c2', url: 'https://jane.example/a' } }
	const like = { type: 'bookmark', content: '', url: 'https://jane.example/a' }

	test('an address is read first', async () => {
		const c = core({ '/me/page-cards': answer(card), '/acts': answer({ id: 'a1' }, 201) })
		expect(await send(c, form(like))).toMatchObject({ status: 200, ok: true, id: 'a1' })
		expect(c.sent('/acts')).toEqual([{ does: 'bookmark', card: 'c2' }])
	})

	test('a card core no longer has is read again, once', async () => {
		const c = core({ '/me/page-cards': answer(card), '/acts': [refusedBy('that page has to be read again', 409), answer({ id: 'a1' }, 201)] })
		expect(await send(c, form({ ...like, card: 'c1' }))).toMatchObject({ status: 200, ok: true, id: 'a1' })
		expect(c.sent('/acts').map((b) => b.card)).toEqual(['c1', 'c2'])
	})

	test('an address RSC does not take', async () => {
		const c = core({ '/me/page-cards': answer({ kind: 'refused', why: 'That is not a web address.' }) })
		expect(await send(c, form(like))).toMatchObject({ status: 422, error: 'That is not a web address.' })
	})

	test('an address of a post here', async () => {
		const c = core({ '/me/page-cards': answer({ kind: 'post', id: 'p0' }), '/acts': answer({ id: 'a1' }, 201) })
		expect(await send(c, form(like))).toMatchObject({ ok: true })
		expect(c.sent('/acts')).toEqual([{ does: 'bookmark', post: 'p0' }])
	})
})

describe('refused', () => {
	const reply = { type: 'reply', post: 'p0' }

	test('the response it answers is no longer shown', async () => {
		const c = core({ '/posts': refusedBy('unknown response', 404, 'response') })
		expect(await send(c, form({ ...reply, answers: 'w1' }))).toMatchObject({ status: 409, code: 'response', error: 'That interaction is no longer shown. Send again to reply to the post.' })
		expect(c.sent('/posts')[0]).toMatchObject({ answers: 'w1' })
	})

	test('words that are there already', async () => {
		const c = core({ '/posts': refusedBy('done before', 409, 'had', 'p7') })
		expect(await send(c, form({ type: 'quote', post: 'p0' }))).toMatchObject({ status: 409, code: 'had', link: '/post/p7' })
	})

	test('a full waiting list', async () => {
		const c = core({ '/posts': refusedBy('You already have 10 posts waiting for review.', 409, 'full') })
		expect(await send(c, form())).toMatchObject({ status: 409, code: 'full', error: 'You already have 10 posts waiting for review.' })
	})

	test('too much at once', async () => {
		expect(await send(core({ '/posts': refusedBy('rate limited', 429) }), form())).toMatchObject({ status: 429 })
	})

	test('in the words of New', async () => {
		expect(await send(core({ '/posts': refusedBy('content invalid', 400) }), form())).toMatchObject({ status: 400, error: 'That is too long. A post can have at most 100,000 characters.' })
	})
})

describe('too large without a session', () => {
	const large = (path: string) => handle({
		event: { url: new URL(`http://web.test${path}`), locals: {}, cookies: { getAll: () => [] }, request: { method: 'POST', headers: new Headers({ 'content-length': '2000000', 'content-type': 'multipart/form-data; boundary=x' }) } },
		resolve: vi.fn()
	} as never)

	test('a draft with pictures waits for the login', async () => {
		const res = await large('/drafts')
		expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([401, 'login'])
	})

	test('anything else is too large', async () => {
		expect((await large('/new')).status).toBe(413)
	})
})

test('no room for its pictures: it waits', async () => {
	const c = core({ '/me/pictures': refusedBy('there is no more room for your pictures; delete some first', 409) })
	const f = form({ type: 'photo', pictures: '1' })
	f.append('p0.file', new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
	expect(await send(c, f)).toMatchObject({ status: 409, code: 'full', error: expect.stringContaining('no more room') })
})
