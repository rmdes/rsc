import { expect, test, vi } from 'vitest'
import { GET } from './+server.ts'

const paul = { handle: 'paul', displayName: 'Paul Lindqvist', avatar: null, site: 'far.example', insert: '@paul ' }

async function ask(search: string, core: () => Response, session = true) {
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) => core())
	const url = new URL(`http://x/people.json${search}`)
	const cookies = { getAll: () => (session ? [{ name: 'rsc.session_token', value: 's1' }] : []) }
	const res = (await GET({ url, fetch, cookies } as never)) as Response
	expect(res.headers.get('cache-control')).toBe('private, no-store')
	return { status: res.status, body: await res.json(), fetch }
}

test('answers what core found, asked with the session', async () => {
	const { status, body, fetch } = await ask('?q=pa%26x', () => Response.json({ people: [paul] }))
	expect([status, body]).toEqual([200, [paul]])
	const [url, init] = fetch.mock.calls[0]
	expect(String(url)).toMatch(/\/me\/people\?q=pa%26x$/) // no empty `post`: core answers 404 to that
	expect(new Headers(init!.headers).get('cookie')).toBe('rsc.session_token=s1')
})

test('names the post that is edited', async () => {
	const { fetch } = await ask('?q=pa&post=p1', () => Response.json({ people: [] }))
	expect(String(fetch.mock.calls[0][0])).toMatch(/\/me\/people\?q=pa&post=p1$/)
})

test('nobody for visitors, without asking core', async () => {
	const { status, body, fetch } = await ask('?q=pa', () => Response.json({ people: [paul] }), false)
	expect([status, body]).toEqual([200, []])
	expect(fetch).not.toHaveBeenCalled()
})

test.each([400, 401, 403, 404])('nobody when core answers %i', async (code) => {
	const { status, body } = await ask('?q=pa', () => Response.json({ error: 'no' }, { status: code }))
	expect([status, body]).toEqual([200, []])
})

test('503 when core fails', async () => {
	const { status } = await ask('?q=pa', () => new Response('oops', { status: 500 }))
	expect(status).toBe(503)
})
