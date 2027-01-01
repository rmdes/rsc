import type { Rsvp } from './events.ts'
import type { TypeName } from './post-types.ts'
import { formOf, published, settle, type Draft, type DraftPicture, type DraftStore, type Said } from './drafts.ts'

// Sends what waits, from a page or from the service worker. The lock is for one draft: opening and deleting one that
// waits take it too, so nothing is changed while it is on its way.
export type Lock = <T>(work: () => Promise<T>) => Promise<T>
export const held: Lock = <T>(work: () => Promise<T>) => (globalThis.navigator?.locks ? (navigator.locks.request('rsc:drafts', work) as Promise<T>) : work())
export type Answer = { status: number; said: Said | null } | null // null: there was none
export type Post = (body: FormData, pictures: boolean) => Promise<Answer>
export const byFetch = (limitMs: { text: number; pictures: number }): Post => async (body, pictures) => {
	try {
		const res = await fetch('/drafts', { method: 'POST', body, headers: { accept: 'application/json' }, signal: AbortSignal.timeout(pictures ? limitMs.pictures : limitMs.text) })
		const said = (await res.json().catch(() => null)) as Said | null
		return res.ok && !said ? null : { status: res.status, said } // it broke off, or somebody else answered
	} catch {
		return null
	}
}

// meanwhile: what a page has made of a draft that goes on waiting. Written under the lock, or the worker could send the older words first.
export type Meanwhile = (left: Draft) => { draft: Draft; pictures?: DraftPicture[] } | null
type Out = { store: DraftStore; lock: Lock; post: Post; meanwhile?: Meanwhile }
// did: what it did with which post here, for the buttons of that post.
export type Went = Extract<Said, { ok: true }> & { did?: { post: string; does: TypeName; goes: Rsvp | ''; words: boolean } }
// kept: false where only the page that sent it still has it.
export type Sent = { sent: Went } | { left: Draft; round: 'go' | 'stop'; kept?: false } | null

const one = ({ store, lock, post, meanwhile }: Out, id: string): Promise<{ got: Sent; round: 'go' | 'stop' }> =>
	lock(async () => {
		let tried = 0, pictures: DraftPicture[] = []
		const now = await store.change(id, (d, all) => {
			if (d?.state !== 'waiting') return d
			;({ tried } = d)
			pictures = all
			return { ...d, tried: tried || Date.now(), why: undefined, link: undefined }
		})
		if (now?.state !== 'waiting') return { got: null, round: 'go' }
		const go = () => post(formOf({ ...now, tried }, pictures), pictures.length > 0) // `tried` as it was before
		let answer = await go()
		if (answer?.said && 'code' in answer.said && answer.said.code === 'session') answer = await go()
		const { draft, round } = settle(now, answer)
		// If the store fails from here on, the draft still waits, and core knows its number.
		if (!draft) {
			await store.change(id, published(now)).catch(() => {})
			const { type: does, goes, content, about: { post } } = now
			return { got: { sent: { ...(answer!.said as Went), ...(post && { did: { post, does, goes, words: !!content.trim() } }) } }, round }
		}
		const newer = (draft.state === 'waiting' && meanwhile?.(draft)) || { draft }
		let ours = true // logging in or out and another tab's letters do not wait for the lock
		await store.change(id, (d) => ((ours = d?.state === 'waiting' && d.written === now.written) ? newer.draft : d), newer.pictures).catch(() => {})
		return { got: ours ? { left: newer.draft, round } : null, round }
	})

// null: it does not wait any more. Somebody else sent, opened, changed or deleted it.
export const sendOne = async (out: Out, id: string): Promise<Sent> => (await one(out, id)).got

export async function flush(out: Out, member: string): Promise<{ sent: Went[]; stopped: boolean }> {
	const sent: Went[] = []
	const waiting = (await out.store.all()).filter((d) => d.state === 'waiting' && d.member === member).sort((a, b) => a.written - b.written)
	for (const { id } of waiting) {
		const { got, round } = await one(out, id).catch(() => ({ got: null, round: 'go' as const })) // one that cannot be read does not hold up the rest
		if (got && 'sent' in got) sent.push(got.sent)
		if (round === 'stop') return { sent, stopped: true }
	}
	return { sent, stopped: false }
}
