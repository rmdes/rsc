import { addressOf, filesIn, PATIENT, savable, titleIn, within } from './rules.ts'

// What is kept on the device, for one member (spec 2027-01-01-offline §1).
const PAGES = 'rsc-pages', PICTURES = 'rsc-pictures', ELSEWHERE = 'rsc-elsewhere', FILES = 'rsc-files'
const ABOUT = 'rsc-about' // whose pages they are, and the offline page
const MOST = { [PAGES]: 50, [PICTURES]: 200, [ELSEWHERE]: 50 }

// A copy that is not read would stay in memory.
const unread = (res: Response) => void res.body?.cancel().catch(() => {})

export function createKeeper({ caches, fetch, origin, limit = 20_000 }: { caches: CacheStorage; fetch: typeof globalThis.fetch; origin: string; limit?: number }) {
	const full = (path: string) => new URL(path, origin).href
	// On its own, so nobody would notice one that hangs.
	const get = (path: string, headers?: HeadersInit) => fetch(full(path), { headers, signal: AbortSignal.timeout(limit) })
	const find = async (cache: string, url: string) => (await caches.open(cache)).match(url, { ignoreVary: true })

	// Deciding whose a page is, and writing it, one after the other.
	let last: Promise<unknown> = Promise.resolve()
	function inTurn<T>(work: () => Promise<T>): Promise<T> {
		const now = last.then(work)
		last = within(now, limit) // one that hangs does not stop the next
		return now
	}

	async function drop(cache: Cache, count: number) {
		for (const k of (await cache.keys()).slice(0, Math.max(0, count))) await cache.delete(k, { ignoreVary: true })
	}
	async function put(cache: Cache, url: string, res: Response): Promise<void> {
		const again = res.clone()
		try {
			await cache.put(url, res)
		} catch (err) {
			if ((err as Error).name !== 'QuotaExceededError') throw err
			for (const name of [PICTURES, ELSEWHERE]) {
				const c = await caches.open(name)
				await drop(c, Math.ceil((await c.keys()).length / 2))
			}
			await cache.put(url, again).catch(() => {})
		} finally {
			unread(again)
		}
	}
	async function putNewest(name: keyof typeof MOST, cache: Cache, url: string, res: Response) {
		await put(cache, url, res) // in place of the one from before, and by the standard at the end
		await drop(cache, (await cache.keys()).length - MOST[name])
	}

	// since: when the first page of this member was asked for. What was asked for before that may be of the one before.
	async function known(): Promise<{ who: string; since: number }> {
		const { who, since } = (await (await find(ABOUT, full('/member')))?.json()) ?? { who: '', since: 0 }
		return { who, since: since > Date.now() ? 0 : since } // the clock was set back
	}
	async function forget() {
		for (const name of [PAGES, PICTURES, ELSEWHERE]) await caches.delete(name)
		await (await caches.open(ABOUT)).delete(full('/offline'))
	}

	async function keep(url: URL, res: Response, began: number, offline = false): Promise<void> {
		const who = res.headers.get('x-rsc-page'), wanted = offline || savable(url)
		if (res.redirected || !who || who === 'down') return unread(res)
		if (res.status === 404 || res.status === 410) {
			unread(res)
			return void (wanted && !offline && (await inTurn(async () => {
				if (began >= (await known()).since) await (await caches.open(PAGES)).delete(full(addressOf(url)))
			})))
		}
		if (res.status !== 200) return unread(res)
		// Before the page has come in full, which may break off.
		await inTurn(async () => {
			const m = await known()
			if (m.who === who || began < m.since) return
			await forget()
			await put(await caches.open(ABOUT), full('/member'), Response.json({ who, since: began }))
		})
		await Promise.all([
			offline || find(ABOUT, full('/offline')).then(async (there) => void (there ?? (await offlinePage()))),
			wanted ? write(url, res, who, began, offline) : unread(res)
		])
	}
	async function write(url: URL, res: Response, who: string, began: number, offline: boolean) {
		const html = await res.text()
		const written = await inTurn(async () => {
			const m = await known()
			if (m.who !== who || began < m.since) return false
			const copy = new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-rsc-at': new Date(began).toISOString(), 'x-rsc-title': encodeURIComponent(titleIn(html)) } })
			if (offline) await put(await caches.open(ABOUT), full('/offline'), copy)
			else await putNewest(PAGES, await caches.open(PAGES), full(addressOf(url)), copy)
			return true
		})
		if (!written) return
		const files = filesIn(html)
		// A few at a time: the page itself is loading.
		await Promise.all(Array.from({ length: 6 }, async () => {
			for (let f; (f = files.shift()); ) await fileOf(full(f)).catch(() => {})
		}))
	}
	async function ask(path: string, offline = false) {
		const began = Date.now()
		await keep(new URL(path, origin), await get(path, { accept: 'text/html' }), began, offline)
	}
	const offlinePage = () => ask('/offline', true).catch(() => {})

	async function fileOf(url: string) {
		if (await find(FILES, url)) return
		const res = await get(url)
		if (res.status === 200) await put(await caches.open(FILES), url, res)
		else unread(res)
	}
	// For a page that waits for it, so the store gets a second and no more. `later` is for the writing.
	async function file(request: Request, later: (writing: Promise<unknown>) => void): Promise<Response> {
		const there = find(FILES, request.url), kept = await within(there)
		if (kept) return kept
		const res = await fetch(request).catch(async (err) => {
			const late = await within(there, PATIENT)
			if (late) return late
			throw err
		})
		if (res.status === 200) {
			const copy = res.clone()
			later(caches.open(FILES).then((c) => put(c, request.url, copy)).catch(() => unread(copy)))
		}
		return res
	}

	return {
		member: async () => (await known()).who.replace(/^-$/, ''), // '' for a visitor or guest, as in a draft
		page: (url: URL, res: Response, began: number) => keep(url, res, began),
		saved: (url: URL) => (url.pathname === '/offline' ? find(ABOUT, full('/offline')) : find(PAGES, full(addressOf(url)))),
		async picture({ url }: Request, res: Response, own: boolean, began: number): Promise<void> {
			try {
				// An opaque answer does not say whether it is an error.
				if (res.status !== 200 && (own || res.type !== 'opaque')) return
				const name = own ? PICTURES : ELSEWHERE
				if (!own && (await find(name, url))) return
				const cache = await caches.open(name) // if it is deleted from here on, this goes with it
				if (began >= (await known()).since) await putNewest(name, cache, url, res)
			} finally {
				unread(res)
			}
		},
		savedPicture: ({ url }: Request) => find(new URL(url).origin === origin ? PICTURES : ELSEWHERE, url),
		file,
		async quietly(href: string): Promise<void> {
			const url = new URL(href, origin)
			if (url.origin === origin && savable(url)) await ask(addressOf(url))
		},
		offline: offlinePage,
		// Files that neither a kept page nor this version (current) names.
		// In turn, so that a page which comes meanwhile is written after it, and then looks for its files.
		tidy: (current: string[]): Promise<void> => inTurn(async () => {
			const named = new Set(current), files = await caches.open(FILES)
			for (const name of [PAGES, ABOUT]) {
				const cache = await caches.open(name)
				for (const k of await cache.keys()) for (const f of filesIn((await (await cache.match(k))?.text()) ?? '')) named.add(f)
			}
			for (const k of await files.keys()) if (!named.has(new URL(k.url).pathname)) await files.delete(k, { ignoreVary: true })
		}),
		forget
	}
}
