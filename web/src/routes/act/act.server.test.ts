import { expect, test, vi } from 'vitest'
import { POST } from './+server.ts'

const core = (status = 201, body: object = { id: 'l1' }) => vi.fn(async (_u: unknown, _i?: RequestInit) => Response.json(body, { status }))
async function press(fields: Record<string, string>, { fetch = core(), json = false, session = true } = {}) {
	const form = new FormData()
	for (const [k, v] of Object.entries(fields)) form.set(k, v)
	const request = new Request('https://rsc.test/act', { method: 'POST', body: form, headers: json ? { accept: 'application/json' } : {} })
	const cookies = { getAll: () => (session ? [{ name: 'rsc.session_token', value: 's' }] : []) }
	const answer = await Promise.resolve(POST({ request, url: new URL('https://rsc.test/act'), cookies, fetch } as never)).then(async (r) => ({ status: r.status, ...(await r.json()) }), (e) => ({ status: e.status, location: e.location, error: e.body?.message }))
	return { answer, calls: fetch.mock.calls.map(([u, i]) => [i?.method, new URL(String(u)).pathname, i?.body ? JSON.parse(String(i.body)) : undefined]) }
}

test('a form is answered with the page it stands on, a script with the id', async () => {
	const { answer, calls } = await press({ does: 'like', post: 'p1', to: '/?tab=local' })
	expect(answer).toMatchObject({ status: 303, location: '/?tab=local' })
	expect(calls).toEqual([['POST', '/acts', { does: 'like', post: 'p1' }]])
	expect((await press({ does: 'repost', post: 'p1' }, { json: true })).answer).toEqual({ status: 200, id: 'l1', ask: null })
})

test('taking back deletes that post; one that is gone already is taken back', async () => {
	expect((await press({ undo: 'l1', post: 'p1', to: '/' }, { fetch: core(200, { left: [] }) })).calls).toEqual([['DELETE', '/posts/l1', undefined]])
	expect((await press({ undo: 'l1', post: 'p1' }, { fetch: core(404, { error: 'unknown post' }), json: true })).answer).toEqual({ status: 200, id: null, ask: null })
})

test('the way back never leaves this site', async () => {
	for (const to of ['//evil.example', 'https://evil.example/', '/\\evil.example', '/.//evil.example', 'javascript:alert(1)', '']) expect((await press({ does: 'like', post: 'p1', to })).answer.location, to).toBe('/')
})

test('who may not is led on, and never becomes a guest by pressing', async () => {
	const out = await press({ does: 'like', post: 'p1' }, { session: false })
	expect(out.answer).toMatchObject({ status: 303, location: '/login' })
	expect(out.calls).toEqual([])
	const code = (c: string) => core(403, { error: 'x', code: c })
	expect((await press({ does: 'like', post: 'p1' }, { fetch: code('guest') })).answer.location).toBe('/register')
	expect((await press({ does: 'like', post: 'p1' }, { fetch: code('waiting') })).answer).toMatchObject({ status: 403, error: 'This comes with your approval.' })
	expect((await press({ does: 'like', post: 'p1' }, { fetch: code('waiting'), json: true })).answer).toEqual({ status: 403, error: 'This comes with your approval.', code: 'waiting' })
})

test('nothing but the three goes to core', async () => {
	for (const fields of [{ does: 'quote', post: 'p1' }, { does: 'like', post: '' }, { post: 'p1' }] as Record<string, string>[]) {
		const { answer, calls } = await press(fields, { json: true })
		expect(answer.status).toBe(400)
		expect(calls).toEqual([])
	}
})

test('too many at once, and a server that is away, are said in words', async () => {
	expect((await press({ does: 'like', post: 'p1' }, { fetch: core(429, { error: 'x' }), json: true })).answer.error).toMatch(/a lot at once/)
	expect((await press({ does: 'like', post: 'p1' }, { fetch: vi.fn(async () => { throw new TypeError('fetch failed') }) as never, json: true })).answer).toMatchObject({ status: 503, error: 'That did not work. Try again in a moment.' })
})

test('the first press may be asked about, and the answer goes to core with that post', async () => {
	expect((await press({ does: 'like', post: 'p1' }, { fetch: core(201, { id: 'l1', ask: 'ann.example' }), json: true })).answer).toEqual({ status: 200, id: 'l1', ask: 'ann.example' })
	expect((await press({ site: 'yes', about: 'l1' }, { fetch: core(200, { ok: true }), json: true })).calls).toEqual([['PUT', '/me/networks/acts', { on: true, post: 'l1' }]])
	expect((await press({ site: 'no', about: 'l1' }, { fetch: core(200, { ok: true }), json: true })).calls).toEqual([['PUT', '/me/networks/acts', { on: false, post: 'l1' }]])
})

test('whether one goes: with one of the four answers only', async () => {
	expect((await press({ does: 'rsvp', answer: 'interested', post: 'p1' })).calls).toEqual([['POST', '/acts', { does: 'rsvp', answer: 'interested', post: 'p1' }]])
	for (const answer of ['perhaps', '']) expect((await press({ does: 'rsvp', answer, post: 'p1' })).calls).toEqual([])
})
