import { test, expect, vi } from 'vitest'
import { GET } from './card.json/+server.ts'

const profile = { bio: 'Bakes bread.', role: '', pronouns: '', place: 'Ghent', avatar: 'v1', links: [{ url: 'https://a.example/', verified: false }, { url: 'https://b.example/ann', verified: true }] }
const member = { user: { id: 'u2', handle: 'tom', displayName: 'Tom', kind: 'local' }, isAnonymous: false }
const json = (body: unknown, status = 200) => Response.json(body, { status })

async function card({ answers = {}, session = true, handle = 'ann', site }: { answers?: Record<string, () => Response>; session?: boolean; handle?: string; site?: string }) {
	const all: Record<string, () => Response> = {
		'/users/ann/profile': () => json({ handle: 'ann', displayName: 'Ann Example', profile }),
		'/me': () => json(member),
		'/me/following': () => json({ localFollows: [{ handle: 'ann' }], sourceSubscriptions: [] }),
		...answers
	}
	const fetch = vi.fn(async (url: string, _init?: RequestInit) => all[new URL(url).pathname]?.() ?? json({}, 404))
	const cookies = { getAll: () => (session ? [{ name: 'rsc.session_token', value: 's' }] : []) }
	const res = await GET({ fetch, cookies, params: { handle }, url: new URL(`http://x/u/${handle}/card.json${site === undefined ? '' : `?site=${encodeURIComponent(site)}`}`) } as never)
	expect(res.headers.get('cache-control')).toBe('private, no-store')
	return { status: res.status, body: await res.json(), fetch }
}

test('the card: the verified link first, and whether you follow', async () => {
	const { status, body } = await card({ handle: 'Ann' })
	expect(status).toBe(200)
	expect(body).toEqual({ handle: 'ann', displayName: 'Ann Example', avatar: 'v1', bio: 'Bakes bread.', link: 'https://b.example/ann', verified: true, place: 'Ghent', site: null, profile: 'http://x/u/ann', source: null, following: true })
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

const FEED = 'https://far.example/users/ann/feed.xml'
const person = { handle: 'ann', displayName: 'Ann Far', avatar: '0123456789abcdef', bio: 'Trains.', link: 'https://ann.example/', verified: true, place: '', origin: 'https://far.example', site: 'far.example' }
const there = { '/people/far.example/ann': () => json(person) }
const subscribed = (...rows: [url: string, state: string][]) => ({ '/me/following': () => json({ localFollows: [{ handle: 'ann' }], sourceSubscriptions: rows.map(([url, subscriptionState], i) => ({ sourceId: `s${i}`, url, subscriptionState })) }) })

test('someone on a connected site', async () => {
	const { status, body, fetch } = await card({ handle: 'Ann', site: 'Far.example', answers: { ...there, ...subscribed() } })
	expect(status).toBe(200)
	expect(body).toEqual({ handle: 'ann', displayName: 'Ann Far', avatar: '0123456789abcdef', bio: 'Trains.', link: 'https://ann.example/', verified: true, place: '', site: 'far.example', profile: 'https://far.example/u/ann', source: { feedUrl: FEED, sourceId: null, pending: false }, following: false })
	const init = fetch.mock.calls.find(([u]) => u.includes('/people/'))![1]
	expect(new Headers(init?.headers).get('cookie')).toBeNull()
})

test('following someone there comes from the subscriptions, not from the names followed here', async () => {
	const of = async (...rows: [string, string][]) => {
		const { following, source } = (await card({ site: 'far.example', answers: { ...there, ...subscribed(...rows) } })).body
		return [following, source.sourceId, source.pending]
	}
	expect(await of(['https://other.example/users/ann/feed.xml', 'active'])).toEqual([false, null, false])
	expect(await of(['https://other.example/', 'active'], [FEED, 'active'])).toEqual([true, 's1', false])
	expect(await of([FEED, 'pending'])).toEqual([true, 's0', true])
	expect(await of([FEED, 'pending_review'])).toEqual([true, 's0', true])
})

test('there: your own name can be followed; visitors, guests and a silent core give no button', async () => {
	const following = async (o: Parameters<typeof card>[0]) => (await card({ site: 'far.example', ...o, answers: { ...there, ...o.answers } })).body.following
	expect(await following({ answers: { '/me': () => json({ ...member, user: { handle: 'ann' } }) } })).toBe(false)
	expect(await following({ session: false })).toBeNull()
	expect(await following({ answers: { '/me': () => json({ ...member, isAnonymous: true }) } })).toBeNull()
	expect(await following({ answers: { '/me/following': () => json({}, 500) } })).toBeNull()
})

test('there: unknown is a 404, core down a 503, and no link that is not a web address', async () => {
	expect((await card({ handle: 'bo', site: 'far.example', answers: there })).status).toBe(404)
	expect((await card({ site: 'far.example', answers: { '/people/far.example/ann': () => json({}, 500) } })).status).toBe(503)
	const odd = { '/people/far.example/ann': () => json({ ...person, link: 'javascript:alert(1)' }) }
	expect((await card({ site: 'far.example', answers: odd })).body).toMatchObject({ link: null, verified: false })
})

test.each(['', '..', '.', '../me', 'a/b', 'far.example/', 'user@far.example', 'https://far.example', 'far.example:', 'a'.repeat(300), 'far example', '%2e%2e'])('a site %j asks core nothing: 404', async (site) => {
	const { status, fetch } = await card({ site, session: false })
	expect(status).toBe(404)
	expect(fetch).not.toHaveBeenCalled()
})

test('a handle cannot leave the path either', async () => {
	const { status, fetch } = await card({ site: 'far.example', handle: '..', session: false })
	expect(status).toBe(404)
	expect(fetch).not.toHaveBeenCalled()
})

test('a name somebody gave up shows the person, and never a button for yourself', async () => {
	// core forwards /users/anna/profile to the present name
	const old = { '/users/ann/profile': () => json({ handle: 'annie', displayName: 'Annie', profile }) }
	expect((await card({ answers: { ...old, '/me/following': () => json({ localFollows: [{ handle: 'annie' }], sourceSubscriptions: [] }) } })).body).toMatchObject({ handle: 'annie', following: true })
	expect((await card({ answers: { ...old, '/me': () => json({ ...member, user: { handle: 'annie' } }) } })).body.following).toBeNull()
})
