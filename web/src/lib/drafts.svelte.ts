import { adopted, following, fromOld, idb, isEmpty, memory, published, type Draft, type DraftPicture, type DraftStore } from './drafts.ts'
import { byFetch, flush, held, sendOne, type Sent } from './outbox.ts'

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
let last: Promise<unknown> = ready // nothing is saved before it is known where

const post = byFetch({ text: 60_000, pictures: 300_000 })
let store: DraftStore = idb
const known = new Map<string, string>() // those that were there, with their last number, to notice that another tab sent or deleted one
const unkept = new Map<string, boolean>() // whose last save failed; true: its pictures too
const plain = (pictures?: DraftPicture[]) => pictures?.map(({ file, name, alt }) => ({ file, name, alt }))

// Only in a browser: on the server one would keep the process open.
const others = () => {
	if (channel) return channel
	channel = new BroadcastChannel('rsc:drafts')
	channel.onmessage = () => void read()
	return channel
}
async function read() {
	try {
		const all = await store.all()
		for (const { id, number } of all) known.set(id, number)
		list = all.filter((d) => d.member === member).sort((a, b) => b.written - a.written)
		elsewhere = all.filter((d) => d.member && d.member !== member).length
	} catch {} // the list stays as it was
}
async function changed() {
	await read()
	others().postMessage('')
}
// Letters are saved without waiting, and must arrive in the order they were typed.
function inTurn<T>(work: () => Promise<T>): Promise<T> {
	const now = last.then(work)
	last = now.catch(() => {})
	return now
}
// One that waits may be on its way: then this waits for the answer. `work` says undefined if it met one without the lock.
async function alone<T>(work: (locked: boolean) => Promise<T | undefined>): Promise<T> {
	const now = await work(false)
	if (now !== undefined) return now
	onTheWay++
	try {
		return (await held(() => work(true)))!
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
			try {
				if (d) await store.put(d)
				old.removeItem(key)
			} catch {} // the next time, then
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
			let all: Draft[] = []
			try {
				// Some Safaris never answer, and every save waits for this.
				all = await Promise.race([store.all(), new Promise<never>((_, fail) => setTimeout(fail, 3000))])
			} catch {
				works = false
				store = memory() // for as long as this page is open
			}
			if (works && !moved) {
				moved = true
				// A lock of its own: two tabs that open at once would both move them, and the other one may be held for minutes.
				await (navigator.locks ? navigator.locks.request('rsc:old-drafts', move) : move())
			}
			if (who) await Promise.allSettled(all.filter((d) => !d.member).map(({ id }) => store.change(id, (d) => (d && !d.member ? adopted(d, who) : d))))
			await changed()
		})()
		void ready.then(begun)
		return ready
	},

	// Pictures only if they changed. false: the device did not keep it, and has what it had before. Then give `send` a copy.
	save(d: Draft, pictures?: DraftPicture[]): Promise<boolean> {
		const draft = $state.snapshot(d) as Draft, given = plain(pictures), { id } = d
		return inTurn(async () => {
			try {
				if (!given && draft.state === 'waiting' && unkept.get(id)) return false // it would go out without its pictures
				const now = await store.change(id, (kept, all) => {
					const next = following(draft, kept, known.get(id))
					return isEmpty(next, all.length) ? null : next
				}, given)
				if (now && !list.length) void navigator.storage?.persist?.()
				if (given || !unkept.get(id)) unkept.delete(id)
				await changed()
				if (!now) known.delete(id)
			} catch {
				unkept.set(id, !!given || !!unkept.get(id))
			}
			// Never awaited: where there is no service worker, `ready` never comes.
			if (draft.state === 'waiting') void navigator.serviceWorker?.ready.then((r) => (r as unknown as { sync?: { register(tag: string): Promise<void> } }).sync?.register('rsc-drafts')).catch(() => {})
			return !unkept.has(id)
		})
	},

	remove: (id: string): Promise<'removed' | 'gone'> => alone(async (locked) => {
		let was: Draft | undefined
		const left = await store.change(id, (d) => ((was = d)?.state === 'waiting' && !locked ? d : null))
		if (left) return undefined
		await changed()
		return was ? 'removed' : 'gone'
	}),

	// To go on writing. One that waits does not go out meanwhile; its number stays until something is changed. null: it is gone.
	take: (id: string): Promise<{ draft: Draft; pictures: DraftPicture[] } | null> => alone(async (locked) => {
		let pictures: DraftPicture[] = []
		const draft = await store.change(id, (d, all) => {
			pictures = all
			return d?.state === 'waiting' && locked ? { ...d, state: 'open', why: undefined } : d
		})
		if (!draft) return null
		if (draft.state === 'waiting') return undefined
		if (locked) await changed()
		return { draft, pictures }
	}),

	// copy: what the page holds. It goes out if the device did not keep it. kept: false in the answer: it is in the page only, so leave it open.
	async send(id: string, copy?: { draft: Draft; pictures: DraftPicture[] }): Promise<Sent> {
		try {
			if (!copy || !unkept.has(id)) {
				const got = await sendOne({ store, lock: held, post }, id)
				if (works || !got || !('left' in got) || got.left.state !== 'waiting') return got
				await store.change(id, (d) => d && { ...d, state: 'open' }) // not by itself while the page shows it
				return { ...got, kept: false }
			}
			const own = memory(), older = await store.get(id).catch(() => undefined)
			const draft: Draft = { ...following($state.snapshot(copy.draft) as Draft, older), state: 'waiting' }
			await own.put(draft, plain(copy.pictures))
			// The older one has the same number: if this page closes now, other words need another one.
			await store.change(id, (d) => (d?.number === draft.number ? { ...d, tried: d.tried || Date.now() } : d)).catch(() => {})
			const got = await sendOne({ store: own, lock: held, post }, id)
			if (got && 'sent' in got) {
				await store.change(id, published({ number: draft.number, written: older?.written ?? NaN })).catch(() => {})
				unkept.delete(id)
			}
			return got && 'left' in got ? { ...got, kept: false } : got
		} finally {
			await changed()
		}
	},

	async flush(): ReturnType<typeof flush> {
		await ready
		try {
			return await flush({ store, lock: held, post }, member)
		} catch {
			return { sent: [], stopped: false }
		} finally {
			await changed()
		}
	},

	// Logging out. It takes no lock, or it could hang for minutes.
	forget: (members: string[] | 'all'): Promise<void> => inTurn(async () => {
		try {
			const all = (await store.all()).filter((d) => members === 'all' || members.includes(d.member))
			const gone = await Promise.allSettled(all.map(({ id }) => store.remove(id)))
			if (gone.some((g) => g.status === 'rejected')) throw new Error('not all drafts could be deleted')
		} finally {
			await changed()
		}
	})
}
