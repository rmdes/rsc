import { adopted, fromOld, idb, isEmpty, memory, type Draft, type DraftPicture } from './drafts.ts'
import { byFetch, flush, held, sendOne } from './outbox.ts'

// The drafts as the pages see them. Every change goes to the store first; then this page, the other tabs and the
// service worker read it anew.
let list = $state.raw<Draft[]>([])
let elsewhere = $state(0)
let works = $state(true)
let onTheWay = $state(0)
let note = $state('')

let member = ''
let moved = false
let channel: BroadcastChannel | undefined
let begun!: () => void
let ready = new Promise<void>((r) => (begun = r))
let last: Promise<unknown> = Promise.resolve()

const post = byFetch({ text: 60_000, pictures: 300_000 })
// What the browser would not keep. It goes out from here.
const unkept = memory()
const storeOf = async (id: string) => ((await unkept.get(id)) ? unkept : idb)

// Only in a browser: on the server one would keep the process open.
const others = () => {
	if (channel) return channel
	channel = new BroadcastChannel('rsc:drafts')
	channel.onmessage = () => void read()
	return channel
}
async function read() {
	try {
		const all = await idb.all()
		list = all.filter((d) => d.member === member).sort((a, b) => b.written - a.written)
		elsewhere = all.filter((d) => d.member && d.member !== member).length
	} catch {
		works = false
	}
}
async function changed() {
	await read()
	if (works) others().postMessage('')
}
// Letters are saved without waiting, and must arrive in the order they were typed.
function inTurn<T>(work: () => Promise<T>): Promise<T> {
	const now = last.then(work)
	last = now.catch(() => {})
	return now
}
// One that waits may be on its way: then this waits for the answer.
async function alone<T>(id: string, work: () => Promise<T>): Promise<T> {
	if ((await (await storeOf(id)).get(id))?.state !== 'waiting') return work()
	onTheWay++
	try {
		return await held(work)
	} finally {
		onTheWay--
	}
}

// The drafts of before, once. A key goes only when its draft is kept.
const PREFIX = 'rsc:draft:'
async function move() {
	for (const where of ['localStorage', 'sessionStorage'] as const) {
		let old: Storage
		try {
			old = globalThis[where] // a browser may refuse it
		} catch {
			continue
		}
		for (const key of Object.keys(old ?? {}).filter((k) => k.startsWith(PREFIX))) {
			let was: unknown
			try {
				was = JSON.parse(old.getItem(key) ?? '')
			} catch {}
			const d = was && typeof was === 'object' ? fromOld(key.slice(PREFIX.length), was as Record<string, string>, member) : null
			if (d) await idb.put(d)
			old.removeItem(key)
		}
	}
}

export const drafts = {
	get list() { return list },
	get elsewhere() { return elsewhere },
	get works() { return works },
	get busy() { return onTheWay > 0 },
	get note() { return note },
	set note(v: string) { note = v },

	// '' for a visitor or guest. Again when somebody else is logged in.
	begin(who: string): Promise<void> {
		member = who
		ready = (async () => {
			try {
				await idb.all()
				if (!moved) {
					moved = true
					// A lock of its own: two tabs that open at once would both move them, and the other one may be held for minutes.
					await (navigator.locks ? navigator.locks.request('rsc:old-drafts', move) : move())
				}
				if (who) for (const d of await idb.all()) if (!d.member) await idb.put(adopted(d, who))
				await changed()
			} catch {
				works = false
			}
		})()
		void ready.then(begun)
		return ready
	},

	// Pictures only if they changed.
	save: (d: Draft, pictures?: DraftPicture[]): Promise<void> => inTurn(async () => {
		const draft = $state.snapshot(d) as Draft
		pictures = pictures?.map(({ file, name, alt }) => ({ file, name, alt })) ?? ((await unkept.get(d.id)) ? await unkept.pictures(d.id) : undefined)
		try {
			if (isEmpty(draft, pictures?.length ?? 0) && (pictures || !(await idb.pictures(d.id)).length)) await idb.remove(d.id)
			else {
				if (pictures) await idb.putPictures(d.id, pictures) // first, or it could go out without them
				await idb.put(draft)
				if (!list.length) void navigator.storage?.persist?.()
			}
			await unkept.remove(d.id)
			works = true
		} catch {
			works = false
			if (pictures) await unkept.putPictures(d.id, pictures)
			await unkept.put(draft)
		}
		await changed()
		// Never awaited: where there is no service worker, `ready` never comes.
		if (draft.state === 'waiting') void navigator.serviceWorker?.ready.then((r) => (r as unknown as { sync?: { register(tag: string): Promise<void> } }).sync?.register('rsc-drafts')).catch(() => {})
	}),

	remove: (id: string): Promise<'removed' | 'gone'> => alone(id, async () => {
		const store = await storeOf(id), there = await store.get(id)
		await store.remove(id)
		await changed()
		return there ? 'removed' : 'gone'
	}),

	// To go on writing. One that waits does not go out meanwhile; its number stays until something is changed. null: it is gone.
	take: (id: string): Promise<{ draft: Draft; pictures: DraftPicture[] } | null> => alone(id, async () => {
		const store = await storeOf(id), d = await store.get(id)
		if (!d) return null
		const draft: Draft = d.state === 'waiting' ? { ...d, state: 'open', why: undefined } : d
		if (draft !== d) {
			await store.put(draft)
			await changed()
		}
		return { draft, pictures: await store.pictures(id) }
	}),

	async send(id: string): ReturnType<typeof sendOne> {
		const store = await storeOf(id), got = await sendOne({ store, lock: held, post }, id)
		if (store === unkept && got && 'sent' in got) await idb.remove(id).catch(() => {}) // an older state of it may be there
		await changed()
		return got
	},

	async flush(): ReturnType<typeof flush> {
		await ready
		try {
			return await flush({ store: idb, lock: held, post }, member)
		} catch {
			return { sent: [], stopped: false }
		} finally {
			await changed()
		}
	},

	// Logging out. It takes no lock, or it could hang for minutes.
	forget: (members: string[] | 'all'): Promise<void> => inTurn(async () => {
		for (const store of [unkept, idb]) {
			for (const d of await store.all()) if (members === 'all' || members.includes(d.member)) await store.remove(d.id)
		}
		await changed()
	})
}
