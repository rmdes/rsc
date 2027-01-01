import { afterEach, expect, test, vi } from 'vitest'
import { memory, newDraft, type Draft } from './drafts.ts'
import { byFetch, flush, sendOne, type Answer, type Lock } from './outbox.ts'

const ok = (id: string): Answer => ({ status: 200, said: { ok: true, id, held: false, location: `/post/${id}` } })
const waiting = (content: string, over: Partial<Draft> = {}) => newDraft('u1', { content, state: 'waiting', ...over })
const direct: Lock = (work) => work()

async function setup(drafts: Draft[], answers: Answer[], during?: (n: number) => Promise<unknown>) {
	const store = memory(), went: FormData[] = []
	for (const d of drafts) await store.put(d)
	const post = async (body: FormData) => {
		went.push(body)
		await during?.(went.length)
		return answers.shift() ?? null
	}
	return { store, lock: direct, post, went, words: () => went.map((f) => f.get('content')) }
}

test('oldest first, one at a time, only of this member, only what waits', async () => {
	let on = 0, most = 0
	const o = await setup([waiting('3', { written: 3 }), waiting('1', { written: 1 }), waiting('2', { written: 2 }), newDraft('u1', { content: 'open', written: 0 }), waiting('theirs', { member: 'u2', written: 0 })], [ok('a'), ok('b'), ok('c')], async () => {
		most = Math.max(most, ++on)
		await new Promise((r) => setTimeout(r))
		on--
	})
	const got = await flush(o, 'u1')
	expect([o.words(), got.sent.map((s) => s.id), got.stopped, most]).toEqual([['1', '2', '3'], ['a', 'b', 'c'], false, 1])
	expect((await o.store.all()).map((d) => d.content).sort()).toEqual(['open', 'theirs'])
})

test('no answer stops the round; the rest stays as it was', async () => {
	const last = waiting('3', { written: 3 })
	const o = await setup([waiting('1', { written: 1 }), waiting('2', { written: 2 }), last], [ok('a'), null, ok('c')])
	const got = await flush(o, 'u1')
	expect([got.sent.length, got.stopped, o.words()]).toEqual([1, true, ['1', '2']])
	expect((await o.store.all()).map((d) => [d.content, d.state])).toEqual([['2', 'waiting'], ['3', 'waiting']])
	expect(await o.store.get(last.id)).toEqual(last)
})

test('a 500 does not stop it', async () => {
	const o = await setup([waiting('1', { written: 1 }), waiting('2', { written: 2 })], [{ status: 500, said: null }, ok('b')])
	expect(await flush(o, 'u1')).toMatchObject({ sent: [{ id: 'b' }], stopped: false })
	expect((await o.store.all()).map((d) => [d.content, d.state])).toEqual([['1', 'waiting']])
})

test('tried is kept before it is sent, and `tried` goes along only the second time', async () => {
	const d = waiting('x'), kept: boolean[] = []
	const o = await setup([d], [null, ok('a')], async () => void kept.push((await o.store.get(d.id))!.tried > 0))
	expect(await sendOne(o, d.id)).toMatchObject({ left: { state: 'waiting', number: d.number }, round: 'stop' })
	expect(await sendOne(o, d.id)).toMatchObject({ sent: { id: 'a' } })
	expect([kept, o.went.map((f) => f.has('tried')), new Set(o.went.map((f) => f.get('id'))).size]).toEqual([[true, true], [false, true], 1])
})

test('why it waits is said until it is tried again', async () => {
	const d = waiting('x'), why: (string | undefined)[] = []
	const o = await setup([d], [{ status: 409, said: { code: 'full', error: 'no room' } }, null], async () => void why.push((await o.store.get(d.id))!.why))
	expect(await sendOne(o, d.id)).toMatchObject({ left: { state: 'waiting', why: 'no room' }, round: 'go' })
	await sendOne(o, d.id)
	expect([why, (await o.store.get(d.id))!.why]).toEqual([[undefined, undefined], undefined])
	// Logged out, then no connection at all.
	const e = waiting('y'), p = await setup([e], [{ status: 401, said: { code: 'login', error: '' } }, null])
	await sendOne(p, e.id)
	expect((await p.store.get(e.id))!.why).toMatch(/no longer logged in/)
	await sendOne(p, e.id)
	expect((await p.store.get(e.id))!.why).toBeUndefined()
})

test('a session first, then the draft once more', async () => {
	const d = waiting('x', { member: '' }), session: Answer = { status: 200, said: { code: 'session', error: '' } }
	const o = await setup([d], [session, ok('a')])
	expect(await sendOne(o, d.id)).toMatchObject({ sent: { id: 'a' } })
	expect(o.words()).toEqual(['x', 'x'])
	const never = await setup([d], [session, session, ok('a')])
	expect(await sendOne(never, d.id)).toMatchObject({ left: { state: 'waiting' }, round: 'stop' })
	expect(never.went.length).toBe(2)
})

test('opened while it waited for its turn: not sent', async () => {
	const d = waiting('x'), o = await setup([d], [ok('a')])
	const lock: Lock = async (work) => {
		await o.store.put({ ...d, state: 'open' })
		return work()
	}
	expect(await sendOne({ ...o, lock }, d.id)).toBeNull()
	expect([o.went.length, (await o.store.get(d.id))?.state]).toEqual([0, 'open'])
})

test('deleted in the meantime: nothing', async () => {
	const d = waiting('x'), o = await setup([d], [ok('a')])
	const lock: Lock = async (work) => {
		await o.store.remove(d.id)
		return work()
	}
	expect(await flush({ ...o, lock }, 'u1')).toEqual({ sent: [], stopped: false })
	expect([o.went.length, await o.store.all()]).toEqual([0, []])
})

test('deleted while it is on its way and refused: it does not come back', async () => {
	const d = waiting('x'), o = await setup([d], [{ status: 404, said: { error: 'gone' } }], () => o.store.remove(d.id))
	expect(await sendOne(o, d.id)).toBeNull()
	expect(await o.store.all()).toEqual([])
})

test('a guest logs in while it is on its way: it stays with the account, and open', async () => {
	const d = waiting('x', { member: '' }), o = await setup([d], [null], () => o.store.put({ ...d, member: 'u1', state: 'open' }))
	expect(await sendOne(o, d.id)).toBeNull()
	expect(await o.store.get(d.id)).toMatchObject({ member: 'u1', state: 'open' })
})

test('deleted or taken over on its way, and no answer: the round stops all the same', async () => {
	const d = waiting('1', { written: 1 }), o = await setup([d, waiting('2', { written: 2 })], [null, ok('b')], () => o.store.remove(d.id))
	expect(await flush(o, 'u1')).toEqual({ sent: [], stopped: true })
	expect(o.words()).toEqual(['1'])
})

test('words written while it was on its way are kept, whatever the answer', async () => {
	const d = waiting('x'), more = { ...d, state: 'open' as const, content: 'x and more', written: d.written + 1 }
	const o = await setup([d], [ok('a')], () => o.store.put(more))
	expect(await sendOne(o, d.id)).toMatchObject({ sent: { id: 'a' } })
	const kept = (await o.store.get(d.id))!
	expect(kept).toMatchObject({ content: 'x and more', state: 'open', tried: 0, was: [d.number] })
	expect(kept.number).not.toBe(d.number)
	const no = await setup([d], [{ status: 404, said: { error: 'gone' } }], () => no.store.put(more))
	expect(await sendOne(no, d.id)).toBeNull()
	expect(await no.store.get(d.id)).toEqual(more)
})

test('logged out or in just before it is marked as tried: that is not undone', async () => {
	const d = waiting('x', { member: '' })
	for (const now of [null, { ...d, member: 'u1', state: 'open' as const }]) {
		const o = await setup([d], [ok('a')]), { change } = o.store
		// Whatever reads before the change sees the draft as it was.
		o.store.change = async (...a) => {
			o.store.change = change
			await change(d.id, () => now)
			return change(...a)
		}
		expect(await sendOne(o, d.id)).toBeNull()
		expect([o.went.length, (await o.store.get(d.id))?.member]).toEqual([0, now?.member])
	}
})

test('a new try takes away the link of the last answer', async () => {
	const d = waiting('x', { link: '/post/old', why: 'old' }), o = await setup([d], [null])
	expect(((await sendOne(o, d.id)) as { left: Draft }).left).toMatchObject({ link: undefined, why: undefined })
})

test('a store that fails: what was sent is said, and the rest goes out', async () => {
	const [a, b, c] = ['1', '2', '3'].map((n) => waiting(n, { written: +n })), o = await setup([a, b, c], [ok('a'), ok('c')]), { change } = o.store
	let n = 0
	// The first cannot be removed after it went out, the second cannot be read.
	o.store.change = (id, ...rest) => (id === b.id || (id === a.id && ++n > 1) ? Promise.reject(new Error('disk')) : change(id, ...rest))
	expect((await flush(o, 'u1')).sent.map((s) => s.id)).toEqual(['a', 'c'])
	expect((await o.store.all()).map((d) => [d.content, d.state, d.tried > 0])).toEqual([['1', 'waiting', true], ['2', 'waiting', false]])
})

afterEach(() => vi.unstubAllGlobals())
test('an answer that broke off is none; a refusal without words is one', async () => {
	const answers = [new Response('{"ok":tr'), new Response('<h1>Too large</h1>', { status: 413 }), Response.json({ code: 'had', error: 'x' }, { status: 409 })]
	vi.stubGlobal('fetch', async () => answers.shift() ?? Promise.reject(new TypeError('no connection')))
	const post = byFetch({ text: 1000, pictures: 1000 }), go = () => post(new FormData(), false)
	expect([await go(), await go(), await go(), await go()]).toEqual([null, { status: 413, said: null }, { status: 409, said: { code: 'had', error: 'x' } }, null])
})

test('each one that is out is told before the next goes', async () => {
	const told: (string | null)[] = [], seen: number[] = []
	const o = await setup([waiting('1', { written: 1 }), waiting('2', { written: 2 }), waiting('3', { written: 3 })], [ok('a'), ok('b')], async () => seen.push(told.length))
	await flush({ ...o, each: (s) => void told.push(s.id) }, 'u1')
	expect([told, seen]).toEqual([['a', 'b'], [0, 1, 2]])
})
