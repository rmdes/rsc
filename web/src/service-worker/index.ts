import { self } from '$app/service-worker'
import { dev } from '$app/env'
import { immutable } from '$app/manifest'
import { idb } from '#lib/drafts.ts'
import { byFetch, flush, held } from '#lib/outbox.ts'
import { lostAt } from '#lib/share.ts'
import { smaller, type Draw } from '#lib/smaller.ts'
import { answer } from './answer.ts'
import { createKeeper } from './keeper.ts'
import { copyOf, offlineAt, opensPage, PATIENT, savable, within } from './rules.ts'
import { take } from './take.ts'

// Asks the server first; what it keeps is for when there is no answer. Everything it does not name here it leaves alone.
const keeper = createKeeper({ caches: self.caches, fetch: (...a) => self.fetch(...a), origin: self.location.origin })

// The next version waits for these, so none may hang.
const meanwhile = (e: ExtendableEvent, work: Promise<unknown>) => e.waitUntil(within(work, 60_000))

// The offline page while the worker of before still answers: what a page asks for waits for `activate`. Without it this one starts all the same.
self.addEventListener('install', (e) => e.waitUntil((async () => {
	if (!dev) await within(keeper.offline(), 30_000)
	await self.skipWaiting()
})()))
self.addEventListener('activate', (e) => {
	e.waitUntil(self.clients.claim())
	// Not waited for, for the same reason. What it does not get to goes with the next version.
	if (!dev) void keeper.tidy(immutable.map(({ path }) => new URL(path, `${self.location.origin}/`).pathname)).catch(() => {})
})

self.addEventListener('fetch', (e) => {
	const { request } = e, url = new URL(request.url)
	if (!dev && request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share' && opensPage(request, url)) return e.respondWith(shared(request))
	if (dev || request.method !== 'GET' || !url.protocol.startsWith('http')) return
	if (request.destination === 'image') return e.respondWith(picture(e, url))
	if (url.origin !== self.location.origin) return
	if (url.pathname.startsWith('/_app/immutable/')) return e.respondWith(keeper.file(request, (writing) => meanwhile(e, writing)))
	// No navigationPreload: it saves 2 ms here, and asks twice for what this leaves alone, also for a login link that works once.
	if (opensPage(request, url)) e.respondWith(page(e, url))
})

const draw: Draw = (width, height, paint) => {
	const canvas = new OffscreenCanvas(width, height)
	paint(canvas.getContext('2d')!)
	return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
}
// On by a GET, so that a reload shares nothing again.
async function shared(request: Request): Promise<Response> {
	const to = await request.formData().then((form) => take(form, { store: idb, smaller: (f) => smaller(f, draw) })).catch(() => lostAt())
	const open = new BroadcastChannel('rsc:drafts') // open pages read the list anew
	open.postMessage([])
	open.close()
	return Response.redirect(new URL(to, self.location.origin).href, 303)
}

function page(e: FetchEvent, url: URL): Promise<Response> {
	const began = Date.now(), asked = self.fetch(e.request)
	// Before anything else reads the answer.
	meanwhile(e, asked.then((res) => {
		const copy = copyOf(url, res)
		return copy && keeper.page(url, copy, began)
	}))
	return answer({ asked, kept: async () => (savable(url) ? keeper.saved(url) : undefined), away: () => away(url), online: () => self.navigator.onLine })
}

// The offline page, by a redirect: SvelteKit takes the page from the address.
async function away(url: URL): Promise<Response> {
	const offline = await within(keeper.saved(new URL('/offline', url)), PATIENT)
	if (!offline) return Response.error()
	if (url.pathname === '/offline') return offline // without a mark: it is not a page from before
	return Response.redirect(new URL(offlineAt(url), url).href, 302)
}

async function picture(e: FetchEvent, url: URL): Promise<Response> {
	const began = Date.now()
	try {
		const res = await self.fetch(e.request)
		meanwhile(e, keeper.picture(e.request, res.clone(), url.origin === self.location.origin, began))
		return res
	} catch (err) {
		const kept = await within(keeper.savedPicture(e.request), PATIENT)
		if (kept) return kept
		throw err
	}
}

self.addEventListener('message', (e) => {
	if (typeof e.data?.leaves === 'number') meanwhile(e, keeper.leave(e.data.leaves).finally(() => e.ports[0]?.postMessage(0)))
	if (!dev && typeof e.data?.keep === 'string') meanwhile(e, keeper.quietly(e.data.keep))
})
// Chrome on Android, also with RSC closed. A refusal to settle makes it try again later.
self.addEventListener('sync', (e) => {
	if (dev || (e as unknown as { tag: string }).tag !== 'rsc-drafts') return
	;(e as ExtendableEvent).waitUntil((async () => {
		const member = await within(keeper.member(), PATIENT)
		if (member === undefined) throw new Error('the store does not answer')
		const open = new BroadcastChannel('rsc:drafts') // open pages read the list anew, and say what is out
		const { stopped } = await flush({ store: idb, lock: held, post: byFetch({ text: 60_000, pictures: 170_000 }), each: (sent) => open.postMessage([sent]) }, member)
		open.postMessage([]) // also what was refused
		open.close()
		if (stopped) throw new Error('no answer yet')
	})())
})
