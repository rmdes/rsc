import { self } from '$app/service-worker'
import { dev } from '$app/env'
import { immutable } from '$app/manifest'
import { idb } from '#lib/drafts.ts'
import { byFetch, flush, held } from '#lib/outbox.ts'
import { createKeeper } from './keeper.ts'
import { isSilent, opensPage, savable, withMark } from './rules.ts'

// Asks the server first; what it keeps is for when there is no answer. Everything it does not name here it leaves alone.
const keeper = createKeeper({ caches: self.caches, fetch: (...a) => self.fetch(...a), origin: self.location.origin })
const LONG = 10_000

self.addEventListener('install', () => void self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(Promise.all([
	self.clients.claim(),
	dev ? null : keeper.tidy(immutable.map(({ path }) => new URL(path, `${self.location.origin}/`).pathname)).then(() => keeper.offline())
])))

self.addEventListener('fetch', (e) => {
	const { request } = e, url = new URL(request.url)
	if (dev || request.method !== 'GET' || !url.protocol.startsWith('http')) return
	if (request.destination === 'image') return e.respondWith(picture(e, url))
	if (url.origin !== self.location.origin) return
	if (url.pathname.startsWith('/_app/immutable/')) return e.respondWith(keeper.file(request, (writing) => e.waitUntil(writing)))
	if (opensPage(request, url)) e.respondWith(page(e, url))
})

async function page(e: FetchEvent, url: URL): Promise<Response> {
	const began = Date.now(), asked = self.fetch(e.request)
	asked.catch(() => {}) // it may fail while the kept page is looked up
	// Before anything else reads the answer.
	e.waitUntil(asked.then((res) => keeper.page(url, res.clone(), began)).catch(() => {}))
	const kept = savable(url) ? await keeper.saved(url) : undefined
	let res: Response | null = null
	try {
		res = await (kept ? Promise.race([asked, new Promise<null>((slow) => setTimeout(() => slow(null), LONG))]) : asked)
	} catch {
		return kept ? marked(kept, self.navigator.onLine ? 'server' : 'offline') : away(url)
	}
	return kept && (!res || isSilent(res)) ? marked(kept, 'server') : res!
}
const marked = async (kept: Response, why: 'offline' | 'server') =>
	new Response(withMark(await kept.text(), kept.headers.get('x-rsc-at')!, why), { headers: { 'content-type': 'text/html; charset=utf-8' } })

// The offline page, by a redirect: SvelteKit takes the page from the address.
async function away(url: URL): Promise<Response> {
	const offline = await keeper.saved(new URL('/offline', url))
	if (!offline) return Response.error()
	if (url.pathname === '/offline') return offline // without a mark: it is not a page from before
	return Response.redirect(new URL(`/offline?from=${encodeURIComponent(url.pathname + url.search)}`, url).href, 302)
}

async function picture(e: FetchEvent, url: URL): Promise<Response> {
	const began = Date.now()
	try {
		const res = await self.fetch(e.request)
		e.waitUntil(keeper.picture(e.request, res.clone(), url.origin === self.location.origin, began).catch(() => {}))
		return res
	} catch (err) {
		const kept = await keeper.savedPicture(e.request)
		if (kept) return kept
		throw err
	}
}

self.addEventListener('message', (e) => {
	if (!dev && typeof e.data?.keep === 'string') e.waitUntil(keeper.quietly(e.data.keep).catch(() => {}))
})
// Chrome on Android, also with RSC closed. A refusal to settle makes it try again later.
self.addEventListener('sync', (e) => {
	if (dev || (e as unknown as { tag: string }).tag !== 'rsc-drafts') return
	;(e as ExtendableEvent).waitUntil((async () => {
		const { stopped } = await flush({ store: idb, lock: held, post: byFetch({ text: 60_000, pictures: 170_000 }) }, await keeper.member())
		const open = new BroadcastChannel('rsc:drafts') // open pages read the list anew
		open.postMessage('')
		open.close()
		if (stopped) throw new Error('no answer yet')
	})())
})
