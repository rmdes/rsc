import { beforeEach, expect, test, vi } from 'vitest'
import { createKeeper } from './keeper.ts'

const origin = 'https://rsc.test'
// Caches as Maps, in the order of entry. `room` is how many more fit.
let stores: Map<string, Map<string, Response>>, room: number, served: Record<string, () => Response | Promise<Response>>, asked: string[]
const hrefOf = (k: RequestInfo | URL) => (typeof k === 'string' ? new URL(k, origin).href : k instanceof URL ? k.href : k.url)
const caches = {
	open: async (name: string) => {
		const m = stores.get(name) ?? new Map<string, Response>()
		stores.set(name, m)
		return {
			match: async (k: RequestInfo) => m.get(hrefOf(k))?.clone(),
			put: async (k: RequestInfo, res: Response) => {
				if (room <= 0) throw new DOMException('full', 'QuotaExceededError')
				room--
				const body = await res.arrayBuffer()
				m.delete(hrefOf(k)) // as the standard says: a new one is the last
				m.set(hrefOf(k), res.status ? new Response(body, { status: res.status, headers: res.headers }) : opaque())
			},
			keys: async () => [...m.keys()].map((u) => new Request(u)),
			delete: async (k: RequestInfo) => m.delete(hrefOf(k)) && !!++room
		}
	},
	delete: async (name: string) => stores.delete(name)
} as unknown as CacheStorage
const fetched = vi.fn(async (k: RequestInfo | URL, _init?: RequestInit) => {
	const path = hrefOf(k).slice(origin.length)
	asked.push(path)
	return (await served[path]?.()) ?? new Response('', { status: 404 })
})
const make = () => createKeeper({ caches, fetch: fetched as unknown as typeof fetch, origin })
const page = (who: string, html = '<html><title>A page</title>', status = 200) => new Response(html, { status, headers: { 'content-type': 'text/html', 'x-rsc-page': who, 'set-cookie': 'a=b' } })
const at = (p: string) => new URL(p, origin)
const names = (cache: string) => [...(stores.get(cache)?.keys() ?? [])].map((u) => u.replace(origin, ''))
const redirected = (res: Response) => Object.defineProperty(res, 'redirected', { value: true })
const opaque = () => Object.defineProperties(new Response('x'), { status: { value: 0 }, type: { value: 'opaque' }, clone: { value: opaque } }) as Response

let keeper: ReturnType<typeof make>
beforeEach(() => {
	stores = new Map()
	room = Infinity
	asked = []
	served = { '/offline': () => page('u1', '<html>offline') }
	keeper = make()
})

test('a page is kept with its time and title, and without its other headers', async () => {
	await keeper.page(at('/post/a?held=1#x'), page('u1', '<html><title>Caf\u00e9 &amp; me</title>'), Date.UTC(2027, 0, 1))
	expect(names('rsc-pages')).toEqual(['/post/a'])
	const kept = (await keeper.saved(at('/post/a')))!
	expect([kept.headers.get('x-rsc-at'), decodeURIComponent(kept.headers.get('x-rsc-title')!), kept.headers.get('set-cookie')]).toEqual(['2027-01-01T00:00:00.000Z', 'Café & me', null])
	expect(await keeper.member()).toBe('u1')
})
test('what is no whole page of somebody is neither kept nor a change of member', async () => {
	await keeper.page(at('/post/a'), page('u1'), 1)
	for (const status of [404, 410, 500, 503]) await keeper.page(at('/post/b'), page('u2', '<html>', status), 2)
	await keeper.page(at('/post/b'), page('down'), 2)
	await keeper.page(at('/post/b'), redirected(page('u2')), 2)
	await keeper.page(at('/post/b'), new Response('<html>'), 2)
	await keeper.page(at('/settings'), page('u1'), 2)
	expect([names('rsc-pages'), await keeper.member()]).toEqual([['/post/a'], 'u1'])
})
const all = async () => {
	await keeper.page(at('/post/a'), page('u1'), 1)
	await keeper.picture(new Request(`${origin}/pictures/1`), new Response('p'), true, 2)
	await keeper.picture(new Request('https://other.test/1'), opaque(), false, 2)
	expect([names('rsc-pages'), names('rsc-pictures'), names('rsc-elsewhere').length, names('rsc-about')]).toEqual([['/post/a'], ['/pictures/1'], 1, ['/member', '/offline']])
}
test.each([['u2', 'u2'], ['-', '']])('another member (%s) deletes everything of the one before first', async (who, member) => {
	await all()
	served['/offline'] = () => page(who, `<html>offline of ${who}`)
	await keeper.page(at('/login'), page(who), 10) // also on a page that is not kept
	expect([names('rsc-pages'), names('rsc-pictures'), names('rsc-elsewhere'), await keeper.member()]).toEqual([[], [], [], member])
	expect(await (await keeper.saved(at('/offline?from=/x')))!.text()).toBe(`<html>offline of ${who}`)
})
test('no connection after a change: nothing of the one before is left', async () => {
	await all()
	served['/offline'] = () => Promise.reject(new TypeError('no connection'))
	const broken = new Response(new ReadableStream({ start: (c) => c.error(new Error('broke off')) }), { headers: { 'x-rsc-page': 'u2' } })
	await keeper.page(at('/'), broken, 10).catch(() => {})
	expect([names('rsc-pages'), names('rsc-pictures'), await keeper.saved(at('/offline')), await keeper.member()]).toEqual([[], [], undefined, 'u2'])
})
test('an answer from before the change is not kept and changes nothing back', async () => {
	await keeper.page(at('/post/a'), page('u1'), 1)
	served['/offline'] = () => page('u2')
	await Promise.all([keeper.page(at('/post/b'), page('u2'), 10), keeper.page(at('/post/c'), page('u1'), 9)])
	await keeper.picture(new Request(`${origin}/held-pictures/1.jpg`), new Response('p'), true, 9)
	expect([names('rsc-pages'), names('rsc-pictures'), await keeper.member()]).toEqual([['/post/b'], [], 'u2'])
})
test('leaving: everything goes, and what was asked for before it is not kept any more', async () => {
	await all()
	await keeper.leave(10)
	expect([names('rsc-pages'), names('rsc-pictures'), names('rsc-elsewhere'), names('rsc-about'), await keeper.member()]).toEqual([[], [], [], ['/member'], ''])
	await keeper.page(at('/post/b'), page('u1'), 9)
	await keeper.picture(new Request(`${origin}/pictures/2`), new Response('p'), true, 9)
	expect([names('rsc-pages'), names('rsc-pictures'), names('rsc-about')]).toEqual([[], [], ['/member']])
	served['/offline'] = () => page('-')
	await keeper.page(at('/'), page('-'), 11)
	expect([names('rsc-pages'), names('rsc-about')]).toEqual([['/'], ['/member', '/offline']])
	await keeper.leave(10) // one that comes late
	expect(names('rsc-pages')).toEqual(['/'])
})
test('leaving while a page is being written: it does not land afterwards', async () => {
	await keeper.page(at('/post/0'), page('u1'), 1)
	await Promise.all([keeper.page(at('/post/a'), page('u1'), 2), keeper.leave(10)])
	expect([names('rsc-pages'), await keeper.member()]).toEqual([[], ''])
})
test('at most 50 pages: the oldest goes, and a page that is opened again is the newest', async () => {
	for (let n = 0; n < 50; n++) await keeper.page(at(`/post/${n}`), page('u1'), 1)
	await keeper.page(at('/post/0'), page('u1'), 1)
	await keeper.page(at('/post/50'), page('u1'), 1)
	const kept = names('rsc-pages')
	expect([kept.length, kept[0], kept.slice(-2)]).toEqual([50, '/post/2', ['/post/0', '/post/50']])
})
test('files of a page are fetched once, and go when nothing names them', async () => {
	const html = (f: string) => `<html><link href="./_app/immutable/${f}"><link href="./_app/immutable/both.js">`
	for (const f of ['a.js', 'b.js', 'both.js', 'off.js', 'now.js', 'old.js']) served[`/_app/immutable/${f}`] = () => new Response(f)
	served['/offline'] = () => page('u1', html('off.js'))
	await keeper.page(at('/post/a'), page('u1', html('a.js') + '<link href="/_app/immutable/gone.js">'), 1)
	await keeper.page(at('/post/b'), page('u1', html('b.js')), 1)
	expect(asked.filter((f) => f.endsWith('both.js')).length).toBe(1)
	expect(names('rsc-files').sort()).toEqual(['a.js', 'b.js', 'both.js', 'off.js'].map((f) => `/_app/immutable/${f}`))
	for (const f of ['now.js', 'old.js']) {
		const later: Promise<unknown>[] = []
		expect(await (await keeper.file(new Request(`${origin}/_app/immutable/${f}`), (p) => later.push(p))).text()).toBe(f)
		await Promise.all(later)
	}
	const before = asked.length
	expect(await (await keeper.file(new Request(`${origin}/_app/immutable/now.js`), () => {})).text()).toBe('now.js')
	expect(asked.length).toBe(before)
	await keeper.tidy(['/_app/immutable/now.js'])
	expect(names('rsc-files').sort()).toEqual(['a.js', 'b.js', 'both.js', 'now.js', 'off.js'].map((f) => `/_app/immutable/${f}`))
})
test('pictures: of this site replaced, 200; of others kept once, 50', async () => {
	const own = (n: number) => new Request(`${origin}/pictures/${n}`), other = (n: number) => new Request(`https://other.test/${n}`)
	for (let n = 0; n <= 200; n++) await keeper.picture(own(n), new Response(`${n}`), true, 1)
	await keeper.picture(own(1), new Response('new'), true, 1)
	await keeper.picture(own(300), new Response('no', { status: 404 }), true, 1)
	expect([names('rsc-pictures').length, names('rsc-pictures')[0], await (await keeper.savedPicture(own(1)))!.text()]).toEqual([200, '/pictures/2', 'new'])
	for (let n = 0; n <= 50; n++) await keeper.picture(other(n), opaque(), false, 1)
	const first = await (await caches.open('rsc-elsewhere')).keys()
	await keeper.picture(other(1), opaque(), false, 1)
	await keeper.picture(other(60), new Response('no', { status: 500 }), false, 1)
	expect([first.length, first[0].url, (await (await caches.open('rsc-elsewhere')).keys()).map((r) => r.url)]).toEqual([50, 'https://other.test/1', first.map((r) => r.url)])
})
test('no room: half of the pictures go and it is tried once more, then left', async () => {
	await keeper.page(at('/post/a'), page('u1'), 1)
	for (let n = 0; n < 4; n++) await keeper.picture(new Request(`${origin}/pictures/${n}`), new Response('p'), true, 1)
	room = 0
	await keeper.page(at('/post/b'), page('u1'), 1)
	expect([names('rsc-pages'), names('rsc-pictures')]).toEqual([['/post/a', '/post/b'], ['/pictures/2', '/pictures/3']])
	room = -10
	await keeper.page(at('/post/c'), page('u1'), 1)
	expect([names('rsc-pages'), names('rsc-pictures')]).toEqual([['/post/a', '/post/b'], ['/pictures/3']])
})
test('quietly: only what may be kept, without the marks, and nothing that leads elsewhere', async () => {
	served['/post/a'] = () => page('u1')
	served['/post/b'] = () => redirected(page('u1'))
	for (const p of ['/post/a?missed=site', '/post/b', '/settings', 'https://other.test/post/a', '//other.test/post/a']) await keeper.quietly(p)
	expect([asked.filter((p) => p !== '/offline'), names('rsc-pages')]).toEqual([['/post/a', '/post/b'], ['/post/a']])
	expect(new Headers((fetched.mock.calls.find(([k]) => hrefOf(k).endsWith('/post/a')))![1]!.headers).get('accept')).toBe('text/html')
})
test('a page that is gone goes here too, unless it was asked for before the change of member', async () => {
	await keeper.page(at('/post/a'), page('u1'), 5)
	await keeper.page(at('/post/b'), page('u1'), 5)
	await keeper.page(at('/post/a'), page('u1', '', 404), 4)
	await keeper.page(at('/post/a'), new Response('', { status: 404 }), 6) // from something in front of RSC
	await keeper.page(at('/settings'), page('u1', '', 404), 6)
	expect(names('rsc-pages')).toEqual(['/post/a', '/post/b'])
	await keeper.page(at('/post/a?held=1'), page('u1', '', 404), 6)
	await keeper.page(at('/post/b'), page('u1', '', 410), 6)
	expect(names('rsc-pages')).toEqual([])
})
test('a clock that was set back does not keep the member of before', async () => {
	await keeper.page(at('/post/a'), page('u1'), Date.now() + 86_400_000)
	served['/offline'] = () => page('u2')
	await keeper.page(at('/post/b'), page('u2'), Date.now())
	expect([names('rsc-pages'), await keeper.member()]).toEqual([['/post/b'], 'u2'])
})
test('a full device does not lose the page that is opened again', async () => {
	await keeper.page(at('/post/a'), page('u1'), 1)
	room = -1 // also without the one from before
	await keeper.page(at('/post/a'), page('u1'), 2)
	expect(names('rsc-pages')).toEqual(['/post/a'])
})
test('a store that throws or hangs does not hold up a file', async () => {
	served['/_app/immutable/a.js'] = () => new Response('a')
	const ask = async (open: CacheStorage['open']) => {
		const later: Promise<unknown>[] = [], bad = createKeeper({ caches: { ...caches, open } as CacheStorage, fetch: fetched as unknown as typeof fetch, origin })
		const words = await (await bad.file(new Request(`${origin}/_app/immutable/a.js`), (p) => later.push(p))).text()
		return [words, later.length]
	}
	expect(await ask(async () => { throw new Error('broken') })).toEqual(['a', 1])
	vi.useFakeTimers()
	const hung = ask(() => new Promise(() => {}))
	await vi.advanceTimersByTimeAsync(1000)
	vi.useRealTimers()
	expect(await hung).toEqual(['a', 1])
	// Slow, and no connection: then it is waited for.
	served['/_app/immutable/a.js'] = () => Promise.reject(new TypeError('no connection'))
	vi.useFakeTimers()
	const late = ask(async () => { await new Promise((r) => setTimeout(r, 3000)); return { match: async () => new Response('kept') } as unknown as Cache })
	await vi.advanceTimersByTimeAsync(3000)
	vi.useRealTimers()
	expect((await late)[0]).toBe('kept')
})
test('a store that hung once does not stop what comes later', async () => {
	let hang = true
	const open = (name: string) => (hang ? new Promise<Cache>(() => {}) : caches.open(name))
	const k = createKeeper({ caches: { ...caches, open } as CacheStorage, fetch: fetched as unknown as typeof fetch, origin, limit: 20 })
	void k.page(at('/post/a'), page('u1'), 1)
	await new Promise((r) => setTimeout(r, 5))
	hang = false
	await k.page(at('/post/b'), page('u1'), 1)
	expect(names('rsc-pages')).toEqual(['/post/b'])
})
test('what it fetches on its own it gives up after a while, and only a few at a time', async () => {
	let on = 0, most = 0
	const hangs = vi.fn((_: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_done, fail) => {
		most = Math.max(most, ++on)
		init?.signal?.addEventListener('abort', () => (on--, fail(init.signal!.reason)))
	}))
	const slow = createKeeper({ caches, fetch: hangs as unknown as typeof fetch, origin, limit: 20 })
	await slow.offline()
	await slow.page(at('/post/a'), page('u1', Array.from({ length: 12 }, (_, n) => `<link href="/_app/immutable/${n}.js">`).join('')), 1)
	expect([hangs.mock.calls.length, on, most <= 7]).toEqual([14, 0, true]) // twice the offline page, 12 files: six at a time
})
test('a copy that is not read is let go', async () => {
	const cancelled = vi.fn(), body = () => new ReadableStream({ cancel: cancelled })
	await keeper.page(at('/post/a'), new Response(body(), { status: 500, headers: { 'x-rsc-page': 'u1' } }), 1)
	await keeper.picture(new Request(`${origin}/pictures/1`), new Response(body(), { status: 404 }), true, 1)
	expect(cancelled).toHaveBeenCalledTimes(2)
})
// A keeper whose store hangs at one call, and goes on when told.
function stuck(at: (call: string, name: string, path: string) => boolean) {
	let go!: () => void, hung = false
	const free = new Promise<void>((r) => (go = r))
	const wait = async (call: string, name: string, k?: RequestInfo) => {
		if (hung || !at(call, name, k ? hrefOf(k).replace(origin, '') : '')) return
		hung = true
		await free
	}
	const open = async (name: string) => {
		await wait('open', name)
		const c = await caches.open(name)
		return { ...c,
			match: async (k: RequestInfo) => { const got = await c.match(k); await wait('match', name, k); return got },
			put: async (k: RequestInfo, res: Response) => { await wait('put', name, k); return c.put(k, res) }
		} as Cache
	}
	return { go: () => go(), hung: () => hung, keeper: createKeeper({ caches: { open, delete: async (name: string) => { await wait('delete', name); return caches.delete(name) } } as unknown as CacheStorage, fetch: fetched as unknown as typeof fetch, origin, limit: 20 }) }
}
const u2 = { pages: ['/post/b'], member: 'u2', offline: 'offline of u2' }
async function afterAll(k: ReturnType<typeof stuck>, first: () => Promise<unknown>) {
	const late = first()
	await new Promise((r) => setTimeout(r, 5))
	served['/offline'] = () => page('u2', 'offline of u2')
	await k.keeper.page(at('/post/b'), page('u2'), 20)
	k.go()
	await late
	expect(k.hung()).toBe(true)
	return { pages: names('rsc-pages'), member: await keeper.member(), offline: await (await keeper.saved(at('/offline')))?.text() }
}
test.each(['open rsc-pages', 'match rsc-about /member', 'put rsc-pages /post/a'])('a page that hangs (%s) never lands with the next member', async (where) => {
	await keeper.page(at('/post/0'), page('u1'), 1)
	let n = 0 // the second look at the member is the one before writing
	const k = stuck((...c) => c.join(' ').trim() === where && (!where.includes('member') || ++n === 2))
	expect(await afterAll(k, () => k.keeper.page(at('/post/a'), page('u1'), 10))).toEqual(u2)
})
test.each(['open rsc-about', 'match rsc-about /member', 'put rsc-about /offline'])('nor does the offline page (%s)', async (where) => {
	await keeper.page(at('/post/0'), page('u1'), 1)
	let n = 0
	const k = stuck((...c) => c.join(' ').trim() === where && (where.startsWith('put') || ++n === 2))
	expect(await afterAll(k, () => k.keeper.offline())).toEqual(u2)
})
test.each(['match rsc-about /member', 'delete rsc-about', 'open rsc-about', 'put rsc-about /member'])('nor a change of member (%s)', async (where) => {
	served['/offline'] = () => page('u0')
	await keeper.page(at('/post/0'), page('u0'), 1)
	let n = 0 // open: to look at the member, then to write the new one
	const k = stuck((...c) => c.join(' ').trim() === where && (!where.startsWith('open') || ++n === 2))
	const got = await afterAll(k, () => k.keeper.page(at('/post/a'), page('u1'), 10))
	if (where.startsWith('match')) return expect(got).toEqual(u2)
	expect(got.member).not.toBe('u1')
	expect([[], ['/post/b']]).toContainEqual(got.pages) // going on late it may delete too much, but leaves nothing of its own
})
test('an offline page without all of its files is asked for again', async () => {
	served['/offline'] = () => page('u1', '<link href="/_app/immutable/o.js">')
	await keeper.page(at('/post/a'), page('u1'), 1)
	expect(await keeper.saved(at('/offline'))).toBeUndefined()
	served['/_app/immutable/o.js'] = () => new Response('o')
	await keeper.page(at('/post/b'), page('u1'), 1)
	expect([!!(await keeper.saved(at('/offline'))), names('rsc-files')]).toEqual([true, ['/_app/immutable/o.js']])
})
test('after one that hung, turns still go one after the other', async () => {
	served['/offline'] = () => page('u1')
	await keeper.page(at('/post/0'), page('u1'), 1)
	let n = 0, on = 0, most = 0
	const slow = async (name: string) => {
		if (name !== 'rsc-pages') return caches.open(name)
		if (++n === 1) return new Promise<Cache>(() => {})
		most = Math.max(most, ++on)
		await new Promise((r) => setTimeout(r, 10))
		on--
		return caches.open(name)
	}
	const k = createKeeper({ caches: { ...caches, open: slow } as CacheStorage, fetch: fetched as unknown as typeof fetch, origin, limit: 30 })
	void k.page(at('/post/a'), page('u1'), 1)
	await new Promise((r) => setTimeout(r, 5))
	await Promise.all(['0', 'c', 'd'].map((p) => k.page(at(`/post/${p}`), page('u1', '', 410), 1))) // one turn each, queued at once
	expect([n, most, names('rsc-pages')]).toEqual([4, 1, []])
})
