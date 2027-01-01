import type { LookedUp } from './api.ts'
import { noWhen, whenIn, zoneAt, type Rsvp, type When } from './events.ts'
import { isWeb } from './link.ts'
import { POST_TYPES, type TypeName } from './post-types.ts'

// What somebody wrote and has not published, on this device only (spec 2027-01-01-offline §3). The pages and the
// service worker use it, so nothing of SvelteKit or Svelte here.
export type State = 'open' | 'waiting' | 'refused'
// What it is about: a post here, or an address and what RSC read of it; the response it answers; a few words to show.
export interface About { post?: string; url?: string; looked?: Exclude<LookedUp, { kind: 'refused' }>; answers?: string; answerThere?: string; words?: string }
// number: what core knows the post by, so a repetition makes no second one. was: the numbers under which older words of
// this draft may have arrived. member: '' for a visitor or guest. copies: null where there were no boxes. tried: when it was first sent.
export interface Draft {
	id: string; number: string; was: string[]; member: string; state: State; why?: string; link?: string
	type: TypeName; title: string; content: string; when: When; goes: Rsvp | ''; about: About; copies: string[] | null; zone: string; endZone: string; shared?: true
	written: number; tried: number
}
export interface DraftPicture { file: Blob; name: string; alt: string }
// change: reads and writes in one go, so nobody else's change is lost in between. What it gets back is kept: null removes
// the draft, the same one (or nothing, where there is none) leaves it. Pictures have a place of their own and are
// written only if they are given, so a letter typed does not write them again.
export type Change = (d: Draft | undefined, pictures: DraftPicture[]) => Draft | null | undefined
export interface DraftStore {
	all(): Promise<Draft[]>; get(id: string): Promise<Draft | undefined>; put(d: Draft, pictures?: DraftPicture[]): Promise<unknown>
	change(id: string, to: Change, pictures?: DraftPicture[]): Promise<Draft | undefined>; remove(id: string): Promise<unknown>
}

// What POST /drafts answers (routes/drafts).
export type Code = 'login' | 'other' | 'session' | 'changed' | 'response' | 'had' | 'full'
export type Said = { ok: true; id: string | null; held: boolean; location: string } | { code?: Code; error: string; link?: string }

export const newDraft = (member: string, over: Partial<Draft> = {}): Draft => ({
	id: crypto.randomUUID(), number: crypto.randomUUID(), was: [], member, state: 'open', type: 'note', title: '', content: '', when: noWhen(), goes: '', about: {}, copies: null, zone: '', endZone: '',
	written: Date.now(), tried: 0, ...over
})
export const isEmpty = (d: Draft, pictures: number): boolean =>
	d.state === 'open' && !pictures && ![d.title, d.content, d.about.url, ...Object.values(d.when)].some((v) => v?.trim()) && !(d.about.post && d.goes)
// Other words under a number that was sent would be taken for a repetition, and dropped.
const renumbered = (d: Draft): Draft => ({ ...d, number: crypto.randomUUID(), was: [...d.was, d.number], tried: 0 })
export const edited = (d: Draft, over: Partial<Draft>): Draft => ({
	...(d.tried ? renumbered(d) : d), ...over, state: 'open', why: undefined, link: undefined, written: Date.now()
})
const sentAs = (d: Draft, numbers: string[]): Draft => {
	const more = numbers.filter((n) => n !== d.number && !d.was.includes(n))
	return more.length ? { ...d, was: [...d.was, ...more] } : d
}
// What a page saves, over what is kept: another tab may have sent it or changed it since, under numbers of its own.
// gone: the last number of one that was there and is not any more.
export function following(d: Draft, kept: Draft | undefined, gone?: string): Draft {
	if (kept?.was.includes(d.number)) d = { ...d, number: kept.number, was: kept.was, tried: 0 }
	const next = !d.tried && (kept ? kept.tried && kept.number === d.number : gone) ? renumbered(d) : d
	return sentAs(next, kept ? [...kept.was, ...(kept.tried ? [kept.number] : [])] : gone ? [gone] : [])
}
// What becomes of it once `sent` is published. Words that were written meanwhile stay.
export const published = (sent: Pick<Draft, 'number' | 'written'>) => (d: Draft | undefined): Draft | null | undefined =>
	!d || d.written === sent.written ? null : d.number === sent.number ? { ...renumbered(d), state: 'open' } : sentAs(d, [sent.number])
// Not meant to appear under that name, so it does not go out by itself.
export const adopted = (d: Draft, member: string): Draft => ({ ...d, member, state: d.state === 'waiting' ? 'open' : d.state, copies: null })

// Of the clock an event was written on, which may be another one by now. was: the draft so far.
export const zonesOf = ({ day, time, endDay, endTime }: When, was: Draft | null): Pick<Draft, 'zone' | 'endZone'> => ({
	zone: was && was.when.day === day && was.when.time === time ? was.zone : zoneAt(day, time),
	endZone: was && (was.when.endDay || was.when.day) === (endDay || day) && was.when.endTime === endTime ? was.endZone : zoneAt(endDay || day, endTime)
})
// For a page that stays where it is: that it waits for review, and which copies did not go out.
export function marksOf({ held, location }: Extract<Said, { ok: true }>): string {
	const marks = String(new URLSearchParams([...(held ? [['held', '1']] : []), ...new URL(location, 'http://here').searchParams.getAll('missed').map((n) => ['missed', n])]))
	return marks && `?${marks}`
}

// The fields that POST /drafts reads, which are those of New.
export function formOf(d: Draft, pictures: DraftPicture[]): FormData {
	const f = new FormData(), { about, when } = d, kind = POST_TYPES[d.type], { looked } = about
	// What was chosen stays when the type changes, and counts only where New asks it.
	const answer = d.type === 'rsvp' || (d.type === 'reply' && looked?.kind === 'card' && looked.card.event) ? d.goes : ''
	const put = (o: Record<string, string | undefined | false>) => Object.entries(o).forEach(([k, v]) => v && f.append(k, v))
	put({ id: d.number, type: d.type, title: d.title, content: d.content, answer, tried: d.tried > 0 && '1', shared: d.shared && '1' })
	f.set('member', d.member)
	d.was.forEach((n) => f.append('was', n))
	if (d.type === 'event') {
		for (const [k, v] of Object.entries(when)) f.set(k, v)
		f.set('zone', d.zone) // of the clock it was written on, wherever it goes out
		f.set('endZone', d.endZone)
	}
	if (kind.about) {
		put({ post: about.post ?? (looked?.kind === 'post' && looked.id), card: looked?.kind === 'card' && (looked.card.id ?? undefined), url: about.url, answers: about.answers, answerThere: about.answerThere })
		if (looked?.kind === 'card' && looked.card.event) f.set('event', '1')
	}
	if (d.copies) {
		// A list that was chosen for a post: a like goes to the own website only (CopyTicks.svelte).
		const act = kind.about && d.type !== 'quote' && (d.type !== 'reply' || answer)
		f.set('copies', d.number)
		f.set('copiesFor', d.member)
		d.copies.filter((n) => !act || n === 'site').forEach((n) => f.append('copy', n))
	}
	if (kind.pictures && !answer && pictures.length) {
		f.set('pictures', '1')
		pictures.forEach((p, n) => {
			f.set(`p${n}.file`, p.file, p.name)
			f.set(`p${n}.alt`, p.alt)
		})
	}
	return f
}

// What an answer means for the draft (§4). Waiting: nothing is wrong with it. Stop: nothing else would get through either.
const LATER = new Set([408, 425, 429, 502, 503, 504])
export function settle(d: Draft, answer: { status: number; said: Said | null } | null): { draft: Draft | null; round: 'go' | 'stop' } {
	if (!answer || LATER.has(answer.status)) return { draft: d, round: 'stop' }
	const { status, said } = answer
	if (said && 'ok' in said) return { draft: null, round: 'go' }
	const why = said?.error || (status === 413 ? 'It is too large.' : 'That did not work.')
	switch (said?.code) {
		case 'login': return { draft: { ...d, why: 'You are no longer logged in. It goes out when you log in again.' }, round: 'stop' }
		case 'other': return { draft: { ...d, why: 'You are logged in with another account now. It goes out when you go back to the one you wrote it with.' }, round: 'stop' }
		case 'session': return { draft: d, round: 'stop' }
		case 'full': return { draft: { ...d, why }, round: 'go' } // it waits for room
		case 'changed': return { draft: { ...d, state: 'open', was: [], why, link: said.link }, round: 'go' }
		case 'response': {
			const { answers: _a, answerThere: _b, ...about } = d.about
			return { draft: { ...d, state: 'open', about, why }, round: 'go' }
		}
	}
	return status >= 500 ? { draft: { ...d, why: 'Something went wrong on the server. RSC tries again.' }, round: 'go' } : { draft: { ...d, state: 'refused', why, link: said?.link }, round: 'go' }
}

// A draft of before, under its key in localStorage or sessionStorage (without "rsc:draft:"). null: nothing is in it.
export function fromOld(key: string, old: Record<string, string | undefined>, member: string): Draft | null {
	if (old.sent) return null // it is out
	const { title = '', content = '' } = old, when = whenIn((k) => old[k])
	if (![title, content, ...Object.values(when)].some((v) => v.trim())) return null
	const [, kind, of = ''] = /^(reply|quote|share):(.*)$/s.exec(key) ?? []
	const what: Partial<Draft> = kind === 'reply' || kind === 'quote' ? { type: kind, about: { post: of } }
		: kind === 'share' && isWeb(of) ? { type: 'bookmark', about: { url: of } }
		: { type: key === 'reply-page' ? 'reply' : when.day ? 'event' : title.trim() ? 'article' : 'note' }
	return newDraft(member, { ...what, title, content, when, zone: zoneAt(when.day, when.time), endZone: zoneAt(when.endDay || when.day, when.endTime) })
}

// For the field once the scripts run. `now` is what it holds, `kept` the words of the draft, `refused` the text the
// server sent back in the field, `given` a text that was shared: if they differ, somebody typed before the scripts were
// there. That stays, below an older draft. A draft comes in place of what was only given.
export function restoredText(now: string, kept: string, refused?: string, given = ''): string {
	if (refused !== undefined) return now
	if (now === given) return kept || now
	return now.includes(kept) ? now : [kept, now].join('\n\n')
}

// ---- where they are kept ----

// Importing this touches nothing: it is also read on the server.
let opened: Promise<IDBDatabase> | undefined
function open(): Promise<IDBDatabase> {
	if (opened) return opened
	const now = (opened = new Promise<IDBDatabase>((done, fail) => {
		const ask = indexedDB.open('rsc', 1)
		ask.onupgradeneeded = () => {
			ask.result.createObjectStore('drafts', { keyPath: 'id' })
			ask.result.createObjectStore('pictures')
		}
		ask.onsuccess = () => {
			const db = ask.result
			db.onversionchange = () => {
				db.close() // or a newer RSC in another tab could not open its own
				opened = undefined
			}
			db.onclose = () => (opened = undefined)
			done(db)
		}
		ask.onerror = () => fail(ask.error)
	}))
	now.catch(() => (opened = undefined))
	return now
}
async function run<T>(mode: IDBTransactionMode, work: (drafts: IDBObjectStore, pictures: IDBObjectStore) => { result: T }): Promise<T> {
	const db = await open()
	return new Promise((done, fail) => {
		const t = db.transaction(['drafts', 'pictures'], mode), got = work(t.objectStore('drafts'), t.objectStore('pictures'))
		t.oncomplete = () => done(got.result)
		t.onabort = () => fail(t.error) // also if the device has no room
	})
}
export const idb: DraftStore = {
	all: () => run('readonly', (drafts) => drafts.getAll()),
	get: (id) => run('readonly', (drafts) => drafts.get(id)),
	put: (d, pictures) => idb.change(d.id, () => d, pictures),
	change: (id, to, given) => run('readwrite', (drafts, pictures) => {
		const out: { result: Draft | undefined } = { result: undefined }, had = drafts.get(id), files = pictures.get(id)
		files.onsuccess = () => {
			const now = to(had.result, given ?? files.result ?? [])
			if (now === null) {
				drafts.delete(id)
				pictures.delete(id)
			} else if (now) {
				if (now !== had.result) drafts.put(now)
				if (given) pictures.put(given, id)
				out.result = now
			}
		}
		return out
	}),
	remove: (id) => idb.change(id, () => null)
}

// For a browser that refuses the storage, and for tests.
export function memory(): DraftStore {
	const kept = new Map<string, { draft: Draft; pictures: DraftPicture[] }>()
	const store: DraftStore = {
		all: async () => [...kept.values()].map(({ draft }) => structuredClone(draft)),
		get: async (id) => structuredClone(kept.get(id)?.draft),
		put: (d, pictures) => store.change(d.id, () => d, pictures),
		change: async (id, to, given) => {
			const had = kept.get(id), pictures = [...(given ?? had?.pictures ?? [])], now = to(structuredClone(had?.draft), pictures)
			if (now) kept.set(id, { draft: structuredClone(now), pictures })
			else if (now === null) kept.delete(id)
			return now ?? undefined
		},
		remove: (id) => store.change(id, () => null)
	}
	return store
}
