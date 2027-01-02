import { tick, untrack } from 'svelte'
import { refusal, SAVED, type ActName } from './acts.ts'
import { adopted, edited, following, fromOld, idb, isEmpty, memory, newDraft, published, type About, type Draft, type DraftPicture, type DraftStore } from './drafts.ts'
import type { Rsvp } from './events.ts'
import type { TypeName } from './post-types.ts'
import { byFetch, flush, held, sendOne, type Sent, type Went } from './outbox.ts'

// The drafts as the pages see them. Every change goes to the store first; then this page, the other tabs and the
// service worker read it anew.
let list = $state.raw<Draft[]>([])
let elsewhere = $state(0)
let works = $state(true)
let onTheWay = $state(0)
let note = $state('')
let went = $state.raw<Went[]>([])
let taken = $state('') // the one that New has open

let member = ''
let nobody = false // core has not said yet who this is
let moved = false
let channel: BroadcastChannel | undefined
let begun!: () => void
let ready = new Promise<void>((r) => (begun = r))
let last: Promise<unknown> = ready // nothing is saved before it is known where

export const WHO = 'RSC does not answer, so it cannot tell who you are. Try again in a moment.'
// Begun before it was known whose it is.
const mine = (d: Draft): Draft => ({ ...($state.snapshot(d) as Draft), member: d.member || member })
const post = byFetch({ text: 60_000, pictures: 300_000 })
let store: DraftStore = idb
const known = new Map<string, string>() // those that were there, with their last number, to notice that another tab sent or deleted one
const unkept = new Map<string, boolean>() // whose last save failed; true: its pictures too
const plain = (pictures?: DraftPicture[]) => pictures?.map(({ file, name, alt }) => ({ file, name, alt }))

// Only in a browser: on the server one would keep the process open.
const others = () => {
	if (channel) return channel
	channel = new BroadcastChannel('rsc:drafts')
	// A page that nobody looks at reads later: a phone may put it to sleep in the middle, and then no other page could write, or post.
	const page = globalThis.document
	let missed = false
	const hear = () => {
		missed = !!page?.hidden
		if (!missed) void read()
	}
	channel.onmessage = ({ data }) => {
		hear()
		tell(data)
	}
	page?.addEventListener('visibilitychange', () => missed && hear())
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
// Whoever sent them, the worker or another tab: each page says so.
function tell(sent?: Went[]) {
	if (!sent?.length) return
	went = [...went, ...sent]
	note = ''
}
async function changed(sent: Went[] = [], here = true) {
	await read()
	if (here) tell(sent)
	others().postMessage(sent)
}
// For the buttons of a post: what goes out from now on, each once, or an older one would press again what was taken back since.
export function whenOut(each: (id: string, did: NonNullable<Went['did']>) => void) {
	let heard = went
	$effect(() => {
		const fresh = went.filter((w) => !heard.includes(w))
		heard = went
		untrack(() => fresh.forEach(({ id, did }) => id && did && each(id, did)))
	})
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

// To go on writing where one was: the newest that fits and does not wait, with its pictures, or `fresh`. In turn, so
// that what was just typed elsewhere on the page is in it.
const unfinished = (fits: (d: Draft) => boolean, fresh: Draft) => inTurn(async (): Promise<{ draft: Draft; pictures: DraftPicture[] }> => {
	await ready
	let pictures: DraftPicture[] = []
	const found = list.find((d) => d.state !== 'waiting' && fits(d) && ![...forms].some((f) => f.draft?.id === d.id))
	const draft = found && (await store.change(found.id, (d, all) => {
		pictures = all
		return d
	}).catch(() => undefined))
	return draft && draft.state !== 'waiting' ? { draft, pictures } : { draft: fresh, pictures: [] }
})

// Logging out must not wait for who it is.
const atOnce = <T>(work: () => Promise<T>): Promise<T> => (nobody ? work() : inTurn(work))
const ofMembers = async (members: string[] | 'all') => (await store.all()).filter((d) => members === 'all' || members.includes(d.member))

// A draft is open in one place of a page, or the older words of one would be saved over those of the other.
const forms = new Set<ReturnType<typeof keepDraft>>()
// New takes one, or deletes it: a form that has it saves what it has and lets go.
async function letGo<T>(id: string, work: () => Promise<T>, opens: boolean): Promise<T> {
	const form = [...forms].find((f) => f.draft?.id === id), before = taken
	await form?.settled
	if (opens && form?.draft && !form.safe) throw new Error('only the form has its last words')
	taken = id
	let ok = false
	try {
		await tick()
		await last
		const got = await work()
		ok = opens && !!got
		return got
	} finally {
		if (!ok && taken === id) taken = before === id ? '' : before
	}
}
// For a form on a page. back: New has closed it; it may be gone, or wait. empty: then New may have begun one for this form.
export function besideNew(keep: ReturnType<typeof keepDraft>, leave: () => void, back: (id: string) => void, empty = () => false) {
	let away = ''
	$effect(() => {
		forms.add(keep)
		return () => void forms.delete(keep)
	})
	$effect(() => {
		const now = taken
		if (keep.busy) return // afterwards, then
		untrack(() => {
			if (away && now !== away) {
				const id = away
				away = ''
				back(id)
			} else if (now && keep.draft?.id === now) {
				away = now
				leave()
				keep.drop()
			} else if (!now && keep.draft && empty()) back(keep.draft.id)
		})
	})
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
	get taken() { return taken },
	set taken(id: string) { taken = id },
	// What went out by itself, until the page has said so.
	get went() { return went },
	set went(v: Went[]) { went = v },
	// It went out, and not from here. Whoever sent it says more: perhaps it waits for review.
	sayOut(type?: TypeName) { if (!went.length) note = isOut(type) },
	// What became of it, for a page that shows nothing else of it any more.
	say(out: Outcome, type?: TypeName) {
		if ('sent' in out) drafts.sayOut(type)
		else note = wordsOf(out)
	},

	// '' for a visitor or guest. Again when somebody else is logged in. null: nobody knows; until then nothing is saved or sent,
	// and whoever tries is told at once.
	begin(who: string | null): Promise<void> {
		if (who === null) {
			nobody = true
			return Promise.resolve()
		}
		nobody = false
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
		if (nobody) return Promise.resolve(false)
		const draft = mine(d), given = plain(pictures), { id } = d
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

	remove: (id: string): Promise<'removed' | 'gone'> => letGo(id, () => alone(async (locked) => {
		let was: Draft | undefined
		const left = await store.change(id, (d) => ((was = d)?.state === 'waiting' && !locked ? d : null))
		if (left) return undefined
		await changed()
		return was ? 'removed' : 'gone'
	}), false),

	// For an address that names one: known only once it is known who this is.
	async find(id: string): Promise<Draft | undefined> {
		await ready
		return list.find((d) => d.id === id)
	},
	waits: (id: string): boolean => list.some((d) => d.id === id && d.state === 'waiting'),
	// about: with the response it answers, or a reply to Jane would go to the author.
	openFor: (member: string, type: 'reply' | 'quote', about: About) => unfinished((d) => d.member === member && d.type === type && (['post', 'answers', 'answerThere'] as const).every((k) => d.about[k] === about[k]), newDraft(member, { type, about })),
	openHere: (id: string | null, fresh: Draft, fits: (d: Draft) => boolean = () => true) => unfinished((d) => d.id === id && fits(d), fresh),

	// A like, repost, bookmark or answer to an event that was pressed without a connection.
	waitingAct: (post: string, does: ActName | 'rsvp'): Draft | undefined => list.find((d) => d.state === 'waiting' && d.type === does && d.about.post === post),
	// A second answer takes the place of the first. It fails where nobody would send it later. sent: it may have arrived already.
	async waitAct(post: string, does: ActName | 'rsvp', words: string, goes: Rsvp | '' = '', sent = false): Promise<void> {
		if (!nobody && member) await ready
		if (nobody || !works || !member) throw new Error('it cannot wait here')
		const had = drafts.waitingAct(post, does)
		if (had && had.goes === goes && (had.tried || !sent)) return
		const tried = sent ? Date.now() : 0
		const kept = await drafts.save(had ? { ...edited(had, { goes, tried }), state: 'waiting' } : newDraft(member, { type: does, state: 'waiting', goes, tried, about: { post, words } }))
		if (!kept) throw new Error('the device did not keep it')
	},
	// sent: it was tried, perhaps under an earlier number, so it may be out. No lock: `tried` is written before it goes, in one step as this is.
	async takeBack(post: string, does: ActName | 'rsvp'): Promise<'removed' | 'sent' | 'none'> {
		const had = drafts.waitingAct(post, does)
		if (!had) return 'none'
		let was: Draft | undefined
		const left = await store.change(had.id, (d) => ((was = d)?.state === 'waiting' && !d!.tried && !d!.was.length ? null : d)).catch(() => { throw new Error(refusal(undefined)) })
		await changed()
		if (left?.state === 'waiting') void drafts.flush() // perhaps there is a connection: then the next press can
		return left?.state === 'waiting' ? 'sent' : was?.state === 'waiting' ? 'removed' : 'none'
	},

	// To go on writing. One that waits does not go out meanwhile; its number stays until something is changed. null: it is gone.
	take: (id: string): Promise<{ draft: Draft; pictures: DraftPicture[] } | null> => letGo(id, () => alone(async (locked) => {
		let pictures: DraftPicture[] = []
		const draft = await store.change(id, (d, all) => {
			pictures = all
			return d?.state === 'waiting' && locked ? { ...d, state: 'open', why: undefined } : d
		})
		if (!draft) return null
		if (draft.state === 'waiting') return undefined
		if (locked) await changed()
		return { draft, pictures }
	}), true),

	// copy: what the page holds. It goes out if the device did not keep it. kept: false in the answer: it is in the page only, so leave it open.
	async send(id: string, copy?: { draft: Draft; pictures: DraftPicture[] }): Promise<Sent> {
		if (nobody) {
			if (!copy) throw new Error(WHO)
			return { left: { ...copy.draft, state: 'open', why: WHO }, round: 'stop', kept: false }
		}
		let sent: Went[] = []
		try {
			if (!copy || !unkept.has(id)) {
				const got = await sendOne({ store, lock: held, post }, id)
				if (got && 'sent' in got) sent = [got.sent]
				if (works || !got || !('left' in got) || got.left.state !== 'waiting') return got
				await store.change(id, (d) => d && { ...d, state: 'open' }) // not by itself while the page shows it
				return { ...got, kept: false }
			}
			const own = memory(), older = await store.get(id).catch(() => undefined)
			const draft: Draft = { ...following(mine(copy.draft), older), state: 'waiting' }
			await own.put(draft, plain(copy.pictures))
			// The older one has the same number: if this page closes now, other words need another one.
			await store.change(id, (d) => (d?.number === draft.number ? { ...d, tried: d.tried || Date.now() } : d)).catch(() => {})
			const got = await sendOne({ store: own, lock: held, post }, id)
			if (got && 'sent' in got) {
				sent = [got.sent]
				await store.change(id, published({ number: draft.number, written: older?.written ?? NaN })).catch(() => {})
				unkept.delete(id)
			}
			return got && 'left' in got ? { ...got, kept: false } : got
		} finally {
			await changed(sent, false) // this page goes on by itself
		}
	},

	async flush(): ReturnType<typeof flush> {
		// Surely no connection: one that was tried for nothing could not be taken back any more.
		if (nobody || globalThis.navigator?.onLine === false) return { sent: [], stopped: true }
		await ready
		const out = await flush({ store, lock: held, post, each: (sent) => void changed([sent]) }, member).catch(() => ({ sent: [], stopped: false }))
		await changed()
		if (note === SAVED && !out.stopped) note = '' // it may have been refused
		return out
	},

	// Logging out. Without a lock, or it could hang for minutes.
	of: (members: string[] | 'all'): Promise<string[]> => atOnce(async () => (await ofMembers(members)).map(({ id }) => id)),
	forget: (ids: string[]): Promise<void> => atOnce(async () => {
		try {
			const gone = await Promise.allSettled(ids.map((id) => store.remove(id)))
			if (gone.some((g) => g.status === 'rejected')) throw new Error('not all drafts could be deleted')
		} finally {
			await changed()
		}
	})
}

// What a page writes, as a draft. Every change is saved; opening one and changing nothing is none. get: the fields as they
// stand, for an effect of the page that calls this.
export type Outcome = { sent: Went | null } | { waits: string } | { why: string; link?: string }
export function keepDraft(get: () => Partial<Draft>) {
	let draft = $state.raw<Draft | null>(null)
	let busy = $state(false) // on its way
	let safe = $state(true) // the device has it all
	let settled: Promise<unknown> = Promise.resolve()
	let newer: DraftPicture[] | null = null // pictures that are not saved yet
	let timer: ReturnType<typeof setTimeout> | undefined
	let saved: Partial<Draft> = {} // the fields as the draft has them; no state, or the effect would run itself again

	function keep(pictures?: DraftPicture[]) {
		const d = draft!
		safe = false
		settled = drafts.save(d, pictures).then((ok) => { if (draft === d) safe = ok && works })
	}
	// Closing the page does not wait for `soon`. With pagehide alone the write begins too late to be finished.
	const LEAVING = ['beforeunload', 'visibilitychange', 'pagehide']
	function flush() {
		clearTimeout(timer)
		timer = undefined
		LEAVING.forEach((e) => removeEventListener(e, flush))
		if (!draft || !newer) return
		const list = newer
		newer = null
		draft = edited(draft, {}) // not the fields: the page may be another one already, and they have a save of their own
		keep(list)
	}
	function end() {
		draft = null // what was published is not saved again
		safe = true
	}
	$effect(() => {
		const now = get(), held = busy
		untrack(() => {
			if (!draft || held || JSON.stringify(now) === JSON.stringify(saved)) return
			saved = now
			draft = edited(draft, now)
			keep()
		})
	})
	return {
		get draft() { return draft },
		get busy() { return busy },
		get safe() { return safe },
		get settled() { return settled }, // the last change is kept, or could not be
		// The fields stand as in the draft by now.
		begin(d: Draft) {
			clearTimeout(timer)
			timer = undefined
			newer = null
			draft = d
			saved = untrack(get)
			safe = true
		},
		drop: end, // it is not written here any more
		// Filled in by the page itself: no change.
		known(over: Partial<Draft>) { saved = { ...saved, ...over } },
		// A moment later, for a description that is typed: not the whole picture with each letter. `send` and `flush` do not wait for it.
		soon(list: DraftPicture[]) {
			newer = list
			timer ??= setTimeout(flush, 300) // not anew with each letter, or nothing would be kept while somebody types on
			LEAVING.forEach((e) => addEventListener(e, flush))
		},
		flush,
		// Whether the page may take up another draft: this one is kept, now at the latest, or `sure` says that it may go.
		async leave(list: DraftPicture[], sure: () => boolean): Promise<boolean> {
			flush()
			await settled
			if (safe || !draft) return true
			if (works) {
				keep(list)
				await settled
			}
			return safe || sure()
		},
		// The fields must rest (`inert`) until it answers. sent null: another tab or the worker was faster. waits: '' or why.
		// why: it is here still, to go on with.
		async send(pictures: DraftPicture[]): Promise<Outcome> {
			flush()
			busy = true
			saved = untrack(get)
			const d: Draft = (draft = { ...draft!, ...saved, state: 'waiting', why: undefined, link: undefined })
			try {
				await drafts.save(d, pictures)
				const got = await drafts.send(d.id, { draft: d, pictures }), left = got && 'left' in got ? got.left : list.find(({ id }) => id === d.id)
				if (!left || (got && 'sent' in got)) {
					end()
					return { sent: got && 'sent' in got ? got.sent : null }
				}
				const kept = !got || !('kept' in got)
				if (left.state === 'waiting' && kept) {
					end()
					return { waits: left.why ?? '' }
				}
				draft = { ...left, state: 'open' }
				safe = kept
				return { why: left.why ?? (kept ? 'This draft was opened in another tab.' : 'RSC did not answer, and this browser could not keep your draft. Leave this window open and try again.'), link: left.link }
			} catch {
				draft = { ...d, state: 'open' }
				keep() // or it goes out by itself while it is open here
				return { why: 'That did not work. Try again.' }
			} finally {
				busy = false
			}
		}
	}
}

const CALLED: Partial<Record<TypeName, string>> = { like: 'like', repost: 'repost', bookmark: 'bookmark', rsvp: 'answer' }
export const isOut = (type?: TypeName) => `Your ${(type && CALLED[type]) ?? 'post'} is out.`
// Where something else says that it is out, drafts.say is the one to call.
export const wordsOf = (out: Exclude<Outcome, { sent: unknown }>): string =>
	'waits' in out ? `Saved in Drafts. ${out.waits || "It goes out when you're connected."}` : `Couldn't be sent: ${out.why}`
