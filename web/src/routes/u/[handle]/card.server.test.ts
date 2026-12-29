import { test, expect, vi } from 'vitest'
import { GET } from './card.json/+server.ts'

const profile = { bio: 'Bakes bread.', role: '', pronouns: '', place: 'Ghent', avatar: 'v1', links: [{ url: 'https://a.example/', verified: false }, { url: 'https://b.example/ann', verified: true }] }
const member = { user: { id: 'u2', handle: 'tom', displayName: 'Tom', kind: 'local' }, isAnonymous: false }
const json = (body: unknown, status = 200) => Response.json(body, { status })

async function card({ answers = {}, session = true, handle = 'ann' }: { answers?: Record<string, () => Response>; session?: boolean; handle?: string }) {
	const all: Record<string, () => Response> = {
		'/users/ann/profile': () => json({ handle: 'ann', displayName: 'Ann Example', profile }),
		'/me': () => json(member),
		'/me/following': () => json({ localFollows: [{ handle: 'ann' }], sourceSubscriptions: [] }),
		...answers
	}
	const fetch = vi.fn(async (url: string, _init?: RequestInit) => all[new URL(url).pathname]?.() ?? json({}, 404))
	const cookies = { getAll: () => (session ? [{ name: 'rsc.session_token', value: 's' }] : []) }
	const res = await GET({ fetch, cookies, params: { handle }, url: new URL(`http://x/u/${handle}/card.json`) } as never)
	expect(res.headers.get('cache-control')).toBe('private, no-store')
	return { status: res.status, body: await res.json(), fetch }
}

test('the card: the verified link first, and whether you follow', async () => {
	const { status, body } = await card({ handle: 'Ann' })
	expect(status).toBe(200)
	expect(body).toEqual({ handle: 'ann', displayName: 'Ann Example', avatar: 'v1', bio: 'Bakes bread.', link: 'https://b.example/ann', verified: true, place: 'Ghent', following: true })
	expect((await card({ answers: { '/me/following': () => json({ localFollows: [], sourceSubscriptions: [] }) } })).body.following).toBe(false)
})

test('no button for yourself, a guest, a visitor, or when core cannot say', async () => {
	expect((await card({ answers: { '/me': () => json({ ...member, user: { handle: 'ann' } }) } })).body.following).toBeNull()
	expect((await card({ answers: { '/me': () => json({ ...member, isAnonymous: true }) } })).body.following).toBeNull()
	expect((await card({ answers: { '/me': () => json({}, 401) } })).body.following).toBeNull()
	expect((await card({ answers: { '/me': () => json({}, 500) } })).body.following).toBeNull()
	expect((await card({ answers: { '/me/following': () => json({}, 500) } })).body.following).toBeNull()
	const visitor = await card({ session: false })
	expect(visitor.body.following).toBeNull()
	expect(visitor.fetch).toHaveBeenCalledTimes(1)
})

test('the profile is read as anybody: no cookies go with it', async () => {
	const { fetch } = await card({})
	const init = fetch.mock.calls.find(([u]) => u.endsWith('/profile'))![1]
	expect(new Headers(init?.headers).get('cookie')).toBeNull()
})

test('a long bio is cut at 150 characters', async () => {
	const bio = 'Bread and butter, 🍞. '.repeat(20)
	const { body } = await card({ answers: { '/users/ann/profile': () => json({ handle: 'ann', displayName: 'Ann', profile: { ...profile, bio } }) } })
	expect([...body.bio].length).toBeLessThanOrEqual(150)
	expect(body.bio).toMatch(/^Bread and butter.*…$/)
})

test('without a verified link the first web address, without any null', async () => {
	const links = (...urls: string[]) => ({ '/users/ann/profile': () => json({ handle: 'ann', displayName: 'Ann', profile: { ...profile, links: urls.map((url) => ({ url, verified: false })) } }) })
	expect((await card({ answers: links('javascript:alert(1)', 'https://c.example/') })).body).toMatchObject({ link: 'https://c.example/', verified: false })
	expect((await card({ answers: links() })).body).toMatchObject({ link: null, verified: false, place: 'Ghent' })
})

test('someone who is not public is a 404, core down a 503', async () => {
	expect((await card({ answers: { '/users/ann/profile': () => json({}, 404) } })).status).toBe(404)
	expect((await card({ answers: { '/users/ann/profile': () => json({}, 500) } })).status).toBe(503)
	expect((await card({ answers: { '/users/ann/profile': () => { throw new TypeError('refused') } } })).status).toBe(503)
})
