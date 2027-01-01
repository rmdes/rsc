import { formOf, settle, type Draft, type DraftStore, type Said } from './drafts.ts'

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

type Out = { store: DraftStore; lock: Lock; post: Post }
type Went = Extract<Said, { ok: true }>
export type Sent = { sent: Went } | { left: Draft; round: 'go' | 'stop' } | null

// null: it does not wait any more. Somebody else sent, opened or deleted it.
export const sendOne = ({ store, lock, post }: Out, id: string): Promise<Sent> =>
	lock<Sent>(async () => {
		const d = await store.get(id)
		if (d?.state !== 'waiting') return null
		const pictures = await store.pictures(id)
		const go = () => post(formOf(d, pictures), pictures.length > 0) // with `tried` as it was before
		const now: Draft = { ...d, tried: d.tried || Date.now(), why: undefined }
		await store.put(now)
		let answer = await go()
		if (answer?.said && 'code' in answer.said && answer.said.code === 'session') answer = await go()
		const { draft, round } = settle(now, answer)
		if (!draft) {
			await store.remove(id)
			return { sent: answer!.said as Went }
		}
		if ((await store.get(id))?.state !== 'waiting') return null // logging in or out does not wait for the lock
		await store.put(draft)
		return { left: draft, round }
	})

export async function flush(out: Out, member: string): Promise<{ sent: Went[]; stopped: boolean }> {
	const sent: Went[] = []
	const waiting = (await out.store.all()).filter((d) => d.state === 'waiting' && d.member === member).sort((a, b) => a.written - b.written)
	for (const { id } of waiting) {
		const got = await sendOne(out, id)
		if (got && 'sent' in got) sent.push(got.sent)
		else if (got?.round === 'stop') return { sent, stopped: true }
	}
	return { sent, stopped: false }
}
