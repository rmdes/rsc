import { test, expect, vi } from 'vitest'
import { actions, load } from './+page.server.ts'
import { load as loadFeeds } from '../feeds/+page.server.ts'
import { load as loadChannels } from '../channels/+page.server.ts'

function formRequest(action: string, fields: Record<string, string>): Request {
	const body = new URLSearchParams(fields)
	return new Request(`http://x/?/${action}`, { method: 'POST', body })
}

function importRequest(opml: string): Request {
	const body = new FormData()
	body.set('opml', new File([opml], 'feed.opml'))
	return new Request('http://x/?/import', { method: 'POST', body })
}

// A session cookie already present → no mint path runs; ensureSessionFetch
// checks it with GET /me, then wraps `fetch` with the Cookie/Origin headers.
function sessionedEvent(request: Request, fetch: ReturnType<typeof vi.fn>) {
	return {
		request,
		fetch,
		url: new URL('http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
	}
}

function anonymousEvent(request: Request, fetch: ReturnType<typeof vi.fn>) {
	return {
		request,
		fetch,
		url: new URL('http://x/'),
		cookies: { getAll: () => [], set: vi.fn(), delete: vi.fn() },
		getClientAddress: () => '203.0.113.5'
	}
}

test('follow posts to core (session already present, no mint)', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 201 }))
	const event = sessionedEvent(formRequest('follow', { target: 'alice' }), fetch)
	const res = await actions.follow(event as never)
	expect(res).toEqual({ ok: true })
	expect(fetch).toHaveBeenCalledTimes(2) // the /me check, then the follow; no mint call
	expect(String(fetch.mock.calls[0][0])).toMatch(/\/me$/)
	const [url, init] = fetch.mock.calls[1] as [string, RequestInit]
	expect(url).toContain('/me/follows')
	expect(String((init as { method?: string }).method)).toBe('POST')
	const headers = new Headers(init.headers)
	expect(headers.get('cookie')).toBe('rsc.session_token=s1')
	expect(headers.get('origin')).toBe('http://x')
	expect(JSON.parse(String(init.body))).toEqual({ handle: 'alice' })
})

test('follow mints an anonymous session first when there is none yet, then relays it', async () => {
	const mintRes = new Response(null, {
		headers: { 'set-cookie': 'rsc.session_token=minted; Path=/; HttpOnly; Max-Age=600' }
	})
	const fetch = vi.fn(async (url: string | URL | Request, ..._rest: unknown[]) =>
		String(url).includes('/sign-in/anonymous') ? mintRes : new Response(null, { status: 201 })
	)
	const event = anonymousEvent(formRequest('follow', { target: 'alice' }), fetch)
	const res = await actions.follow(event as never)
	expect(res).toEqual({ ok: true })
	expect(fetch).toHaveBeenCalledTimes(2) // mint, then the sessioned addFollow call
	expect(String(fetch.mock.calls[0][0])).toContain('/sign-in/anonymous')
	const followInit = fetch.mock.calls[1][1] as RequestInit
	expect(new Headers(followInit.headers).get('cookie')).toBe('rsc.session_token=minted')
	expect(event.cookies.set).toHaveBeenCalledWith('rsc.session_token', 'minted', expect.objectContaining({ path: '/' }))
})

test('unfollow deletes the target via the core with the session cookie', async () => {
	const fetch = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 204 }))
	const event = sessionedEvent(formRequest('unfollow', { target: 'bob' }), fetch)
	const res = await actions.unfollow(event as never)
	expect(res).toEqual({ ok: true })
	const [url, init] = fetch.mock.calls[1] as [string, RequestInit]
	expect(url).toContain('/me/follows/bob')
	expect(String((init as { method?: string }).method)).toBe('DELETE')
	expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s1')
})

test('import NEVER mints a session — registered-only, core 403s anonymous', async () => {
	const fetch = vi.fn(async (..._rest: unknown[]) => new Response(JSON.stringify({ error: 'not authenticated' }), { status: 401 }))
	const event = anonymousEvent(importRequest('<opml/>'), fetch)
	const res = await actions.import(event as never)
	expect(fetch.mock.calls.some((c) => String(c[0]).includes('/sign-in/anonymous'))).toBe(false) // no mint call ever
	const importCall = fetch.mock.calls.find((c) => String(c[0]).includes('/me/follows/opml')) as [string, RequestInit]
	expect(importCall).toBeDefined()
	const headers = new Headers(importCall[1].headers)
	expect(headers.get('cookie')).toBeNull() // no session to forward
	expect(headers.get('origin')).toBe('http://x')
	expect(res).toMatchObject({ status: 400 })
	expect((res as { data: { error: string } }).data.error).toBe('not authenticated')
})

// --- v2 source registry -----------------------------------------------------

const me = { user: { id: 'me1', handle: 'alice', displayName: 'Alice', kind: 'local' as const }, isAnonymous: false }
const STATS = { posts: 1, followers: 2, following: 2, feeds: 1, kind: 'local', displayName: 'Alice' }
const MINE_TOO = { localFollows: [{ kind: 'local', id: 'f1', handle: 'bob', displayName: 'Bob' }], sourceSubscriptions: [
	{ sourceId: 's1', url: 'https://ex.com/f.xml', name: 'Ex', attributionMode: 'single_publisher', subscriptionState: 'active', availability: 'available' },
	{ sourceId: 's2', url: 'https://peer.example/users/jo/rss.xml', attributionMode: 'aggregate', isPerson: true, subscriptionState: 'pending', availability: 'awaiting_review' }
] }
const SORTED = { channels: [], all: 0, follows: [{ kind: 'feed', ref: 's2', isPerson: true, channels: ['people'] }, { kind: 'feed', ref: 's1', isPerson: false, channels: ['feeds'] }] }
const PUBLIC = { channels: [{ name: 'Tech', opml: 'K', holds: ['s1'] }], following: [{ kind: 'local', id: 'f1', handle: 'bob', displayName: 'Bob' }, { kind: 'source', sourceId: 's1', url: 'https://ex.com/f.xml', displayName: 'Ex Blog' }, { kind: 'source', sourceId: 's2', url: 'https://peer.example/users/jo/rss.xml', displayName: 'Jo', isPerson: true }] }
const core = (over: Record<string, () => Response> = {}) => vi.fn(async (u: unknown, _init?: RequestInit) => {
	const path = new URL(String(u)).pathname, answers: Record<string, () => Response> = { '/me/following': () => Response.json(MINE_TOO), '/me/channels': () => Response.json(SORTED), '/me/tags': () => Response.json({ tags: [] }), ...over }
	return answers[path]?.() ?? (path.endsWith('/stats') ? Response.json(STATS) : path.endsWith('/follows') ? Response.json(PUBLIC) : new Response('{}', { status: 404 }))
})
const sessionedLoad = (fetch: ReturnType<typeof core>, handle: string, who: object | null = me) => ({
	fetch, params: { handle }, locals: {} as { down?: boolean }, url: new URL(`http://x/u/${handle}/following`), parent: async () => ({ me: who }),
	cookies: { getAll: () => (who ? [{ name: 'rsc.session_token', value: 's1' }] : []) }
})
type Row = { kind: 'local'; handle: string } | { kind: 'source'; sourceId: string; label: string; pending: boolean }
const names = (rows: Row[]) => rows.map((r) => (r.kind === 'local' ? r.handle : `${r.label}${r.pending ? ' waits' : ''}`))
const paths = (f: ReturnType<typeof core>) => f.mock.calls.map(([u]) => new URL(String(u)).pathname)

test('the owner has people and feeds apart, asked with the session, whatever the case of the address', async () => {
	const fetch = core(), people = (await load(sessionedLoad(fetch, 'Alice') as never)) as { people: Row[]; top: { isOwner: boolean; stats: { following: number; feeds: number } } }, feeds = (await loadFeeds(sessionedLoad(fetch, 'alice') as never)) as { feeds: Row[]; commandIds: Record<string, string> }
	expect([people.top.isOwner, names(people.people), names(feeds.feeds)]).toEqual([true, ['bob', 'https://peer.example/users/jo/rss.xml waits'], ['Ex']])
	expect(people.top.stats).toMatchObject({ following: 2, feeds: 1 }) // with what waits
	// Neither governance nor anything else of an admin.
	expect(JSON.stringify([people, feeds])).not.toMatch(/governance|operation|provenance|adminRetained|attributionMode|availability|subscriptionState/)
	for (const [u, init] of fetch.mock.calls.filter(([u]) => String(u).includes('/me/'))) expect(new Headers(init?.headers).get('cookie'), String(u)).toBe('rsc.session_token=s1')
	expect(feeds.commandIds.import).not.toBe(feeds.commandIds.subscribe)
	// A guest has neither channels nor feeds.
	const guest = core(), asGuest = (await load(sessionedLoad(guest, 'alice', { ...me, isAnonymous: true }) as never)) as { people: Row[] }
	expect([names(asGuest.people).includes('bob'), paths(guest).includes('/me/channels')]).toEqual([true, false])
})

test('others get the public list only, without tags or the names of channels that are not on the profile', async () => {
	for (const who of [me, null]) {
		const fetch = core(), people = (await load(sessionedLoad(fetch, 'bob', who) as never)) as { people: Row[]; tags?: unknown; sorted?: unknown; follows: object }, feeds = (await loadFeeds(sessionedLoad(fetch, 'bob', who) as never)) as { feeds: Row[]; shared: unknown; sorted?: unknown }
		expect([names(people.people), names(feeds.feeds), feeds.shared]).toEqual([['bob', 'Jo'], ['Ex Blog'], PUBLIC.channels])
		expect([people.tags, people.sorted, feeds.sorted]).toEqual([undefined, undefined, undefined])
		expect(paths(fetch).filter((p) => /channels|tags/.test(p))).toEqual([])
		expect(people.follows).toEqual(who ? { handles: ['bob'], feeds: ['s1', 's2'] } : { handles: [], feeds: [] })
	}
	// The page with channels is for its owner only.
	for (const [handle, who] of [['bob', me], ['alice', null], ['alice', { ...me, isAnonymous: true }]] as const) await expect(loadChannels(sessionedLoad(core(), handle, who) as never)).rejects.toMatchObject({ status: 303, location: `/u/${handle}` })
	expect(await loadChannels(sessionedLoad(core(), 'alice') as never)).toMatchObject({ sorted: SORTED, origin: 'http://x' })
})

test('nobody by that name is a 404; a core that does not answer marks the page as down', async () => {
	for (const l of [load, loadFeeds]) {
		await expect(l(sessionedLoad(core({ '/users/bob/stats': () => new Response('{}', { status: 404 }) }), 'bob') as never)).rejects.toMatchObject({ status: 404 })
		const event = sessionedLoad(core({ '/me/channels': () => new Response('{}', { status: 503 }) }), 'alice')
		expect([await l(event as never), event.locals.down]).toEqual([expect.objectContaining({ coreDown: true }), true])
	}
})

test('unsubscribe removes by stable source id and carries the form command id', async () => {
	const fetch = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ ok: true }), { status: 200 }))
	const event = sessionedEvent(formRequest('unsubscribe', { sourceId: 's1', commandId: 'cmd-9' }), fetch)
	expect(await actions.unsubscribe(event as never)).toEqual({ ok: true })
	expect(fetch).toHaveBeenCalledTimes(1) // no capability probe: the rendered form already answered it
	const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
	expect(url).toContain('/me/subscriptions/s1')
	expect(init.method).toBe('DELETE')
	expect(JSON.parse(String(init.body))).toEqual({ commandId: 'cmd-9' })
	expect(new Headers(init.headers).get('cookie')).toBe('rsc.session_token=s1')
})

// W5: the load's coreDown catch can drop `commandIds` from the rendered form
// (a core blip mid-load) — the action mints its own when the form carries none.
test('import with NO commandId still mints one (post-blip load)', async () => {
	const counts = { localFollowed: 1, active: 1, pending: 0, unavailable: 0, notSubscribable: 0, capSkipped: 0 }
	const fetch = vi.fn(async (..._rest: unknown[]) => new Response(JSON.stringify(counts), { status: 200 }))
	const body = new FormData()
	body.set('opml', new File(['<opml/>'], 'feed.opml'))
	// no commandId field at all
	const event = sessionedEvent(new Request('http://x/?/import', { method: 'POST', body }), fetch)
	const res = await actions.import(event as never)
	expect(res).toEqual({ ok: true, result: counts })
	const importCall = fetch.mock.calls.find((c) => String(c[0]).includes('/me/follows/opml')) as [string, RequestInit]
	expect(importCall).toBeDefined()
	// v2 path used (header-borne command id), never the legacy body-only POST
	const commandId = new Headers(importCall[1].headers).get('x-rsc-command-id')
	expect(commandId).toMatch(/^[0-9a-f]{8}-/) // minted in the action, mirrors unsubscribe's `|| crypto.randomUUID()`
})

test('import carries the form command id as a header and returns the v2 counts', async () => {
	const counts = { localFollowed: 1, active: 2, pending: 1, unavailable: 0, notSubscribable: 0, capSkipped: 0 }
	const fetch = vi.fn(async (..._rest: unknown[]) => new Response(JSON.stringify(counts), { status: 200 }))
	const body = new FormData()
	body.set('opml', new File(['<opml/>'], 'feed.opml'))
	body.set('commandId', 'cmd-7')
	const event = sessionedEvent(new Request('http://x/?/import', { method: 'POST', body }), fetch)
	expect(await actions.import(event as never)).toEqual({ ok: true, result: counts })
	const importCall = fetch.mock.calls.find((c) => String(c[0]).includes('/me/follows/opml')) as [string, RequestInit]
	expect(importCall).toBeDefined()
	// the form's own commandId is honored, not overwritten by a freshly minted one
	expect(new Headers(importCall[1].headers).get('x-rsc-command-id')).toBe('cmd-7')
})

const NONE = { reason: 'not_found', status: 404, canForce: false, choices: [], more: false }

test('find says that the feed works again, or what its site offers', async () => {
	const works = vi.fn(async (..._a: unknown[]) => Response.json({ works: true }))
	expect(await actions.find(sessionedEvent(formRequest('find', { sourceId: 's/1' }), works) as never)).toEqual({ sourceId: 's/1', works: true })
	expect(String(works.mock.calls[0][0])).toContain('/me/subscriptions/s%2F1/find')
	const gone = vi.fn(async () => Response.json(NONE, { status: 422 }))
	expect(await actions.find(sessionedEvent(formRequest('find', { sourceId: 's1' }), gone) as never)).toMatchObject({ status: 422, data: { sourceId: 's1', answer: NONE } })
	const busy = vi.fn(async () => Response.json({ error: 'too many addresses checked' }, { status: 429 }))
	expect(await actions.find(sessionedEvent(formRequest('find', { sourceId: 's1' }), busy) as never)).toMatchObject({ status: 400, data: { error: 'too many addresses checked' } })
})

const replace = async (urls: string[], answer: () => Response) => {
	const calls: string[] = [], into: unknown[] = []
	const fetch = vi.fn(async (u: unknown, init: RequestInit) => {
		if (String(u).endsWith('/me/channels')) return Response.json({ channels: [], all: 0, follows: [{ kind: 'feed', ref: 's1', channels: ['people', 'feeds', 'c1'] }] })
		if (init.method === 'POST') into.push(JSON.parse(String(init.body)).channels)
		calls.push(init.method === 'DELETE' ? 'unsubscribe' : 'subscribe')
		return init.method === 'DELETE' ? Response.json({ ok: true }) : answer()
	})
	const request = new Request('http://x/?/replace', { method: 'POST', body: new URLSearchParams([['sourceId', 's1'], ['typed', 'https://a.test/old'], ['commandId', 'c'], ...urls.map((u) => ['url', u])]) })
	return { res: await actions.replace(sessionedEvent(request, fetch) as never), calls, into }
}

test('replace follows the new feed first, then lets the old one go', async () => {
	const { res, calls, into } = await replace(['https://a.test/new'], () => Response.json({ subscription: {} }, { status: 201 }))
	expect(into).toEqual([['feeds', 'c1']]) // where the old one was
	expect(calls).toEqual(['subscribe', 'unsubscribe'])
	expect(res).toMatchObject({ outcomes: [{ url: 'https://a.test/new', error: null }] })
})

test('replace keeps the old feed if the new one failed or waits for review, or the old one was ticked too', async () => {
	expect((await replace(['https://a.test/new'], () => Response.json(NONE, { status: 422 }))).calls).toEqual(['subscribe'])
	expect((await replace(['https://a.test/new'], () => Response.json({ subscription: 'pending' }, { status: 202 }))).calls).toEqual(['subscribe'])
	expect((await replace(['https://a.test/new', 'https://a.test/old'], () => Response.json({ subscription: {} }, { status: 201 }))).calls).toEqual(['subscribe', 'subscribe'])
})

test('replace keeps the feed when the new address turns out to be the same feed', async () => {
	expect((await replace(['https://a.test/new'], () => Response.json({ subscription: { sourceId: 's1' } }))).calls).toEqual(['subscribe'])
})

// --- channels ---------------------------------------------------------------
const MINE = { all: 3, channels: [{ id: 'people', name: 'People', kind: 'people', unread: 1 }, { id: 'feeds', name: 'Feeds', kind: 'feeds', unread: 2 }, { id: 'c1', name: 'News', kind: 'own', unread: 0 }], follows: [] }
const change = async (action: 'channel' | 'rename' | 'drop' | 'move' | 'place' | 'many' | 'address' | 'share' | 'join', fields: [string, string][], answer = () => Response.json({ ok: true })) => {
	const fetch = vi.fn(async (_u: unknown, init?: RequestInit) => (!init?.method || init.method === 'GET' ? Response.json(MINE) : answer()))
	const res = await actions[action](sessionedEvent(new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }), fetch) as never)
	return { res, sent: fetch.mock.calls.filter(([, i]) => i?.method && i.method !== 'GET').map(([u, i]) => [i!.method, new URL(String(u)).pathname, i!.body ? JSON.parse(String(i!.body)) : null]) }
}

test('channels are added, renamed, deleted and moved one place; People stays first', async () => {
	expect((await change('channel', [['name', 'Music']])).sent).toEqual([['POST', '/me/channels', { name: 'Music' }]])
	expect((await change('rename', [['id', 'c1'], ['name', 'Press']])).sent).toEqual([['PATCH', '/me/channels/c1', { name: 'Press' }]])
	expect((await change('drop', [['id', 'c1']])).sent).toEqual([['DELETE', '/me/channels/c1', null]])
	expect((await change('move', [['id', 'c1'], ['to', 'up']])).sent).toEqual([['PUT', '/me/channels/order', { channels: ['c1', 'feeds'] }]])
	for (const fields of [[['id', 'feeds'], ['to', 'up']], [['id', 'c1'], ['to', 'down']], [['id', 'people'], ['to', 'down']], [['id', 'gone'], ['to', 'up']]] as [string, string][][]) expect((await change('move', fields)).sent).toEqual([])
})

test('what somebody follows goes into every ticked channel; the words of core show when it says no', async () => {
	expect((await change('place', [['kind', 'feed'], ['ref', 's1'], ['channel', 'feeds'], ['channel', 'c1']])).sent).toEqual([['PUT', '/me/channels/links', { kind: 'feed', ref: 's1', channels: ['feeds', 'c1'] }]])
	expect((await change('channel', [['name', 'News']], () => Response.json({ error: 'There is a channel with this name already.' }, { status: 409 }))).res).toMatchObject({ status: 409, data: { error: 'There is a channel with this name already.' } })
})

test('the ticked feeds are sorted or left at once, 200 in a request, and the answer says how many moved', async () => {
	const moved = (n: number) => () => Response.json({ moved: n })
	expect(await change('many', [['feed', 's1'], ['feed', 's2'], ['feed', 's1'], ['add', 'c1']], moved(2))).toEqual({ res: { ok: true, done: 'Added 2 feeds to News.' }, sent: [['POST', '/me/channels/c1/feeds', { add: ['s1', 's2'] }]] })
	expect(await change('many', [['feed', 's1'], ['remove', 'c1']], moved(1))).toEqual({ res: { ok: true, done: 'Removed 1 feed from News.' }, sent: [['POST', '/me/channels/c1/feeds', { remove: ['s1'] }]] })
	for (const [field, id, words] of [['add', 'c1', 'What you ticked is in News already.'], ['remove', 'c1', 'Nothing changed. What you ticked is not in News.'], ['remove', 'feeds', 'Nothing changed. What is in no other channel stays in Feeds.']]) expect((await change('many', [['feed', 's1'], [field, id]], moved(0))).res).toEqual({ ok: true, done: words })
	const many = await change('many', [...Array.from({ length: 450 }, (_, i): [string, string] => ['feed', `f${i}`]), ['unsubscribe', '1']], () => Response.json({ removed: 150 }))
	expect([many.sent.map(([, path, body]) => [path, body.sourceIds.length]), many.res]).toEqual([[200, 200, 50].map((n) => ['/me/subscriptions/remove', n]), { ok: true, done: 'Unsubscribed from 450 feeds.' }])
	for (const fields of [[['unsubscribe', '1']], [['feed', 's1']]] as [string, string][][]) expect(await change('many', fields)).toMatchObject({ res: { status: 400 }, sent: [] })
	expect((await change('many', [['feed', 's1'], ['add', 'gone']], () => Response.json({ error: 'unknown channel' }, { status: 404 }))).res).toMatchObject({ status: 404 })
})

test('an OPML address is made, and a channel shown or not; somebody elsewhere is followed by their feed', async () => {
	expect((await change('address', [['id', 'c1']])).sent).toEqual([['POST', '/me/channels/c1/opml', null]])
	expect((await change('share', [['id', 'c1'], ['on', '1']])).sent).toEqual([['PUT', '/me/channels/c1/opml', { isPublic: true }]])
	expect((await change('share', [['id', 'c1']])).sent).toEqual([['PUT', '/me/channels/c1/opml', { isPublic: false }]])
	expect((await change('join', [['url', 'https://peer.example/users/jo/rss.xml']], () => Response.json({ subscription: { sourceId: 's2', subscriptionState: 'active' } }, { status: 201 }))).sent).toEqual([['POST', '/me/subscriptions', { url: 'https://peer.example/users/jo/rss.xml', commandId: expect.any(String) }]])
})
