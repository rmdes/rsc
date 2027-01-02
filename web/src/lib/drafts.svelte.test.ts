import { beforeEach, expect, test, vi } from 'vitest'
import type { Draft, DraftStore } from './drafts.ts'

// The browser's storage: in memory, and failing where a test says so ('change' or 'change:<id>').
const box = vi.hoisted(() => ({ store: null as unknown as DraftStore, fails: new Set<string>() }))
vi.mock('./drafts.ts', async (real) => {
	const on = (name: 'all' | 'get' | 'put' | 'change' | 'remove') => async (...a: unknown[]) => {
		const id = typeof a[0] === 'object' ? (a[0] as Draft).id : a[0]
		if (box.fails.has(name) || box.fails.has(`${name}:${id}`)) throw new Error('disk')
		return (box.store[name] as (...a: unknown[]) => unknown)(...a)
	}
	return { ...(await real<typeof import('./drafts.ts')>()), idb: { all: on('all'), get: on('get'), put: on('put'), change: on('change'), remove: on('remove') } }
})
const { memory, newDraft } = await import('./drafts.ts')
const { SAVED } = await import('./acts.ts')

const picture = { file: new Blob(['x']), name: 'a.jpg', alt: '' }
const ok = () => Response.json({ ok: true, id: 'p', held: false, location: '/post/p' })
let went: FormData[], answers: (() => Response | Promise<Response>)[], drafts: typeof import('./drafts.svelte.ts').drafts, told: number
const words = () => went.map((f) => [f.get('content'), f.has('p0.file')])
const kept = (id: string) => box.store.get(id)

beforeEach(async () => {
	box.store = memory()
	box.fails.clear()
	went = []
	answers = []
	told = 0
	vi.stubGlobal('fetch', async (_: string, { body }: { body: FormData }) => {
		went.push(body)
		const a = answers.shift()
		if (!a) throw new TypeError('no connection')
		return a()
	})
	vi.stubGlobal('BroadcastChannel', class { postMessage() { told++ } })
	vi.resetModules()
	;({ drafts } = await import('./drafts.svelte.ts'))
})

test('no storage at all: the page keeps them itself, and says so', async () => {
	box.fails.add('all')
	await drafts.begin('u1')
	expect([drafts.works, drafts.list, told]).toEqual([false, [], 1])
	const d = newDraft('u1', { content: 'a' })
	expect(await drafts.save(d, [picture])).toBe(true)
	expect(told).toBe(2)
	await drafts.save({ ...d, content: 'ab', state: 'waiting' })
	expect(await drafts.send(d.id)).toMatchObject({ left: { state: 'waiting' }, kept: false })
	await drafts.flush()
	expect(went.length).toBe(1) // the page shows it, so only a person sends it again
	expect((await drafts.take(d.id))?.pictures.length).toBe(1)
	answers = [ok]
	await drafts.save({ ...d, content: 'abc', state: 'waiting' })
	expect(await drafts.send(d.id)).toMatchObject({ sent: { id: 'p' } })
	expect(words()).toEqual([['ab', true], ['abc', true]])
	expect([await drafts.send(d.id), drafts.list, await box.store.all()]).toEqual([null, [], []])
})

test('a write that fails changes nothing, and the page’s copy goes out with its pictures', async () => {
	await drafts.begin('u1')
	const d = newDraft('u1', { type: 'photo', content: 'a' })
	await drafts.save(d, [picture])
	box.fails.add('change')
	expect(await drafts.save({ ...d, content: 'ab', written: d.written + 1 })).toBe(false)
	const last: Draft = { ...d, content: 'abc', state: 'waiting', written: d.written + 2 }
	expect(await drafts.save(last, [picture])).toBe(false)
	expect([drafts.works, (await kept(d.id))!.content]).toEqual([true, 'a'])
	box.fails.clear()
	const got = await drafts.send(d.id, { draft: last, pictures: [picture] })
	expect(got).toMatchObject({ left: { state: 'waiting', number: d.number }, kept: false })
	// Closed now, the older words would go on under the number that was sent.
	expect((await kept(d.id))!).toMatchObject({ content: 'a', state: 'open' })
	expect((await kept(d.id))!.tried).toBeGreaterThan(0)
	answers = [ok]
	expect(await drafts.send(d.id, { draft: (got as { left: Draft }).left, pictures: [picture] })).toMatchObject({ sent: { id: 'p' } })
	expect([words(), new Set(went.map((f) => f.get('id'))).size]).toEqual([[['abc', true], ['abc', true]], 1])
	expect(await kept(d.id)).toBeUndefined() // the older one goes too
})

test('pictures that were not kept: a letter after them does not make it whole, and it does not wait without them', async () => {
	await drafts.begin('u1')
	const d = newDraft('u1', { content: 'a' })
	box.fails.add('change')
	await drafts.save(d, [picture])
	box.fails.clear()
	expect(await drafts.save({ ...d, content: 'ab' })).toBe(false)
	expect((await kept(d.id))!.content).toBe('ab')
	expect(await drafts.save({ ...d, content: 'ab', state: 'waiting' })).toBe(false)
	expect((await kept(d.id))!.state).toBe('open')
	expect(await drafts.save({ ...d, content: 'ab', state: 'waiting' }, [picture])).toBe(true)
	answers = [ok]
	await drafts.send(d.id)
	expect(words()).toEqual([['ab', true]])
})

test('what is saved is what it was when save was called', async () => {
	await drafts.begin('u1')
	const d = newDraft('u1', { content: 'a' }), list = [picture]
	const saved = drafts.save(d, list)
	d.content = ''
	list.pop()
	await saved
	expect([(await kept(d.id))!.content, (await drafts.take(d.id))!.pictures.length]).toEqual(['a', 1])
})

test('another tab published it while this one writes: the words are kept under a new number', async () => {
	await drafts.begin('u1')
	const d = newDraft('u1', { content: 'a' })
	await drafts.save(d)
	await box.store.remove(d.id)
	await drafts.save({ ...d, content: 'ab' })
	expect(await kept(d.id)).toMatchObject({ content: 'ab', was: [d.number] })
	// Emptied and written again is no such case.
	const e = newDraft('u1', { content: 'a' })
	for (const content of ['a', '', 'b']) await drafts.save({ ...e, content })
	expect(await kept(e.id)).toMatchObject({ content: 'b', number: e.number, was: [] })
	// Nor is one that is only being sent there: that has its number.
	await box.store.put({ ...e, state: 'waiting', tried: 5 })
	await drafts.save({ ...e, content: 'c' })
	expect((await kept(e.id))!.was).toEqual([e.number])
})

test('logging in: each draft is taken over as it is by then; one that cannot be written does not stop the others', async () => {
	const [gone, newer, stuck, last] = ['gone', 'newer', 'stuck', 'last'].map((content) => newDraft('', { content, state: 'waiting' }))
	for (const d of [gone, newer, stuck, last]) await box.store.put(d)
	box.fails.add(`change:${stuck.id}`)
	const { all } = box.store
	box.store.all = async () => {
		const list = await all()
		box.store.all = all
		await box.store.remove(gone.id) // sent meanwhile
		await box.store.put({ ...newer, content: 'newer still' })
		return list
	}
	await drafts.begin('u1')
	expect(drafts.works).toBe(true)
	expect((await all()).map((d) => [d.content, d.member, d.state]).sort()).toEqual([['last', 'u1', 'open'], ['newer still', 'u1', 'open'], ['stuck', '', 'waiting']])
})

test('take and remove: one that began to wait in that moment is on its way, so they wait for the answer', async () => {
	await drafts.begin('u1')
	const locks: string[] = []
	vi.stubGlobal('navigator', { locks: { request: async (name: string, work: () => unknown) => (locks.push(name), work()) } })
	const d = newDraft('u1', { content: 'a' })
	for (const go of [() => drafts.take(d.id), () => drafts.remove(d.id)]) {
		await box.store.put({ ...d, state: 'open' })
		const { change, get } = box.store
		box.store.get = async (id) => {
			const was = await get(id)
			await box.store.put({ ...d, state: 'waiting' })
			return was
		}
		box.store.change = async (...a) => {
			box.store.change = change
			await change(d.id, () => ({ ...d, state: 'waiting' }))
			return change(...a)
		}
		await go()
		box.store.get = get
	}
	expect([locks, await kept(d.id)]).toEqual([['rsc:drafts', 'rsc:drafts'], undefined])
	expect([await drafts.take(d.id), await drafts.remove(d.id)]).toEqual([null, 'gone'])
})

test('take and remove that fail say so, and lose nothing', async () => {
	await drafts.begin('u1')
	const d = newDraft('u1', { content: 'a', state: 'waiting' })
	await drafts.save(d, [picture])
	box.fails.add('change')
	box.fails.add('remove')
	await expect(drafts.take(d.id)).rejects.toThrow()
	await expect(drafts.remove(d.id)).rejects.toThrow()
	expect([drafts.busy, (await kept(d.id))?.state]).toEqual([false, 'waiting'])
})

test('forget: one that cannot be deleted is reported, and the others go', async () => {
	await drafts.begin('u1')
	const [a, b, theirs] = ['a', 'b', 'c'].map((content, n) => newDraft(n === 2 ? 'u2' : 'u1', { content }))
	for (const d of [a, b, theirs]) await drafts.save(d)
	box.fails.add(`remove:${a.id}`)
	await expect(drafts.forget(await drafts.of(['u1']))).rejects.toThrow()
	expect((await box.store.all()).map((d) => d.content)).toEqual(['a', 'c'])
	box.fails.clear()
	await drafts.forget(await drafts.of('all'))
	expect([await box.store.all(), drafts.list]).toEqual([[], []])
})

test('removed after a save that failed: nothing of it stays', async () => {
	await drafts.begin('u1')
	const d = newDraft('u1', { content: 'a' })
	await drafts.save(d, [picture])
	box.fails.add('change')
	await drafts.save({ ...d, content: 'ab' }, [picture])
	box.fails.clear()
	expect([await drafts.remove(d.id), await box.store.all(), drafts.list]).toEqual(['removed', [], []])
})

test('another tab sent it under a number of its own, and it is gone: that number is remembered', async () => {
	await drafts.begin('u1')
	const d = newDraft('u1', { content: 'a', number: 'mine' })
	await box.store.put({ ...d, number: 'theirs', tried: 5 })
	await drafts.flush() // reads the list
	await box.store.remove(d.id)
	await drafts.save(d)
	expect((await kept(d.id))!.was).toEqual(['mine', 'theirs'])
})

test('a database that never answers: after three seconds the page keeps them itself, for good', async () => {
	vi.useFakeTimers()
	try {
		const { all } = box.store
		let late!: () => void
		box.store.all = () => new Promise((r) => (late = () => r(all())))
		void drafts.begin('u1')
		const d = newDraft('u1', { content: 'a' })
		let saved: boolean | undefined
		void drafts.save(d).then((k) => (saved = k))
		await vi.advanceTimersByTimeAsync(2900)
		expect([saved, drafts.works]).toEqual([undefined, true])
		await vi.advanceTimersByTimeAsync(200)
		expect([saved, drafts.works, drafts.list.length]).toEqual([true, false, 1])
		late()
		await vi.advanceTimersByTimeAsync(10)
		expect([drafts.works, drafts.list.length, await all()]).toEqual([false, 1, []])
	} finally {
		vi.useRealTimers()
	}
})

test('what went out by itself is said by every page, whoever sent it', async () => {
	let hear!: (e: { data: unknown }) => void
	const told: unknown[] = []
	vi.stubGlobal('BroadcastChannel', class { set onmessage(f: typeof hear) { hear = f } postMessage(m: unknown) { told.push(m) } })
	await drafts.begin('u1')
	await drafts.save(newDraft('u1', { content: 'a', state: 'waiting' }))
	answers = [ok]
	drafts.note = 'Saved in Drafts.'
	await drafts.flush()
	expect([drafts.went.map((s) => s.id), drafts.note, told.flat()]).toEqual([['p'], '', drafts.went]) // and no tab hears of it twice
	drafts.went = []
	hear({ data: '' })
	expect(drafts.went).toEqual([])
	hear({ data: [{ ok: true, id: 'q', held: false, location: '/post/q' }] }) // the worker
	expect(drafts.went[0].id).toBe('q')
	hear({ data: [{ ok: true, id: 'r', held: false, location: '/post/r' }] })
	expect(drafts.went.map((s) => s.id)).toEqual(['q', 'r'])
})

test('the draft for a reply: the newest of this member that does not wait, with its pictures, else a new one', async () => {
	await drafts.begin('u1')
	const of = (content: string, over: Partial<Draft>) => newDraft('u1', { type: 'reply', about: { post: 'p1' }, content, ...over })
	const older = of('older', { written: 1 }), newer = of('newer', { written: 2, state: 'refused' })
	for (const d of [of('waits', { written: 9, state: 'waiting' }), of('not theirs', { member: 'u2', written: 8 }), of('a quote', { type: 'quote', written: 7 }), of('elsewhere', { about: { post: 'p2' }, written: 6 }), older]) await box.store.put(d)
	void drafts.save(newer, [picture]) // still on its way to the store
	expect(await drafts.openFor('u1', 'reply', { post: 'p1' })).toMatchObject({ draft: { id: newer.id, content: 'newer' }, pictures: [{ name: 'a.jpg' }] })
	expect((await drafts.openFor('', 'reply', { post: 'p1' })).draft).toMatchObject({ content: '', member: '' })
	await box.store.put({ ...newer, state: 'waiting' }) // by another tab, and this one does not know yet
	const none = await drafts.openFor('u1', 'reply', { post: 'p1' })
	expect(none.draft).toMatchObject({ content: '', member: 'u1', type: 'reply', about: { post: 'p1' }, state: 'open' })
	expect(await kept(none.draft.id)).toBeUndefined()
	box.fails.add('change')
	expect((await drafts.openFor('u1', 'quote', { post: 'p1' })).draft.content).toBe('')
})

test('the draft of a page by its id, unless it waits or is another member’s', async () => {
	await drafts.begin('u1')
	const mine = newDraft('u1', { content: 'mine' }), theirs = newDraft('u2', { content: 'theirs' }), waits = newDraft('u1', { content: 'x', state: 'waiting' }), fresh = newDraft('u1')
	for (const d of [mine, theirs, waits]) await box.store.put(d)
	await drafts.save(mine)
	expect((await drafts.openHere(mine.id, fresh)).draft.content).toBe('mine')
	for (const id of [theirs.id, waits.id, 'gone', null]) expect((await drafts.openHere(id, fresh)).draft).toBe(fresh)
	expect([drafts.waits(waits.id), drafts.waits(mine.id)]).toEqual([true, false])
})

test('another tab hears what a page sent; the page itself goes on, and says only what nothing else says', async () => {
	const told: unknown[] = []
	let hear!: (e: { data: unknown }) => void
	vi.stubGlobal('BroadcastChannel', class { set onmessage(f: typeof hear) { hear = f } postMessage(m: unknown) { told.push(m) } })
	await drafts.begin('u1')
	const d = newDraft('u1', { content: 'a', state: 'waiting' })
	await drafts.save(d)
	answers = [ok]
	await drafts.send(d.id)
	expect([(told.at(-1) as { id: string }[]).map((s) => s.id), drafts.went]).toEqual([['p'], []])
	drafts.sayOut()
	expect(drafts.note).toBe('Your post is out.')
	hear({ data: [{ ok: true, id: null, held: true, location: '/?held=1' }] }) // it waits for review
	expect(drafts.note).toBe('')
	drafts.sayOut()
	expect(drafts.note).toBe('')
})

test('while nobody knows who it is, nobody waits: every call answers at once, with the reason', async () => {
	await drafts.begin(null)
	const d = newDraft('', { content: 'a', state: 'waiting' })
	expect(await drafts.save(d)).toBe(false)
	expect(await drafts.send(d.id, { draft: d, pictures: [] })).toMatchObject({ kept: false, left: { state: 'open', why: expect.stringContaining('cannot tell who you are') } })
	await expect(drafts.send(d.id)).rejects.toThrow('cannot tell who you are')
	expect(await drafts.flush()).toEqual({ sent: [], stopped: true })
	await drafts.forget(await drafts.of('all'))
	expect([went, await box.store.all()]).toEqual([[], []])
	// Then it is known, and what was begun is theirs.
	await drafts.begin('u1')
	expect(await drafts.save({ ...d, state: 'open' })).toBe(true)
	expect(drafts.list).toMatchObject([{ content: 'a', member: 'u1' }])
})

test('a like that waits: one for each post and act, and only for its member', async () => {
	await drafts.begin('u1')
	await box.store.put(newDraft('u2', { type: 'like', state: 'waiting', about: { post: 'p1' } }))
	await drafts.flush()
	expect(drafts.waitingAct('p1', 'like')).toBeUndefined()
	await drafts.waitAct('p1', 'like', 'Mia: Ice')
	await drafts.waitAct('p1', 'like', 'Mia: Ice')
	await drafts.waitAct('p1', 'repost', 'Mia: Ice')
	await drafts.waitAct('p2', 'like', 'Mia: Snow')
	expect(drafts.list.map((d) => [d.type, d.about.post]).sort()).toEqual([['like', 'p1'], ['like', 'p2'], ['repost', 'p1']])
	expect(drafts.waitingAct('p1', 'like')).toMatchObject({ member: 'u1', state: 'waiting', copies: null, tried: 0, about: { words: 'Mia: Ice' } })
})

test('a second answer to an event takes the place of the first, and keeps its words', async () => {
	await drafts.begin('u1')
	await drafts.waitAct('e1', 'rsvp', 'Ann: Meetup', 'yes')
	await drafts.waitAct('e1', 'rsvp', 'Ann: Meetup', 'maybe')
	expect(drafts.list.map((d) => d.goes)).toEqual(['maybe'])
	await drafts.flush() // no answer: it may be out
	const { number } = drafts.list[0]
	await drafts.save({ ...drafts.list[0], content: 'late' })
	await drafts.waitAct('e1', 'rsvp', 'Ann: Meetup', 'no')
	expect(drafts.list).toMatchObject([{ goes: 'no', content: 'late', state: 'waiting' }])
	expect(drafts.list[0].was).toContain(number)
})

test('taking back what waits: gone if it was never sent, else it may be out', async () => {
	await drafts.begin('u1')
	await drafts.waitAct('p1', 'like', 'x')
	expect([await drafts.takeBack('p1', 'like'), drafts.list, await box.store.all()]).toEqual(['removed', [], []])
	expect(await drafts.takeBack('p1', 'like')).toBe('none')
	await drafts.waitAct('p1', 'like', 'x')
	await drafts.flush()
	expect([await drafts.takeBack('p1', 'like'), drafts.list.length]).toEqual(['sent', 1])
})

test('a like that nobody would send is not promised', async () => {
	await expect(drafts.waitAct('p1', 'like', 'x')).rejects.toThrow() // nobody is known yet
	await drafts.begin('') // a guest
	await expect(drafts.waitAct('p1', 'like', 'x')).rejects.toThrow()
	await drafts.begin('u1')
	box.fails.add('change')
	await expect(drafts.waitAct('p1', 'like', 'x')).rejects.toThrow()
	box.fails.clear()
	await drafts.begin(null)
	await expect(drafts.waitAct('p1', 'like', 'x')).rejects.toThrow()
	expect(await box.store.all()).toEqual([])
})

test('without any connection nothing is tried, so it can still be taken back', async () => {
	vi.stubGlobal('navigator', { onLine: false })
	await drafts.begin('u1')
	await drafts.waitAct('p1', 'like', 'x')
	expect([await drafts.flush(), went.length, drafts.list[0].tried]).toEqual([{ sent: [], stopped: true }, 0, 0])
	vi.unstubAllGlobals()
})

test('what went out says what it did, so the buttons know', async () => {
	await drafts.begin('u1')
	await drafts.waitAct('e1', 'rsvp', 'x', 'maybe')
	answers = [ok]
	await drafts.flush()
	expect(drafts.went).toMatchObject([{ id: 'p', did: { post: 'e1', does: 'rsvp', goes: 'maybe', words: false } }])
})

test('a store that fails while one is taken back: said in words for people', async () => {
	await drafts.begin('u1')
	await drafts.waitAct('p1', 'like', 'x')
	box.fails.add('change')
	await expect(drafts.takeBack('p1', 'like')).rejects.toThrow('That did not work. Try again in a moment.')
})

test('a draft that answers one response is found only there, and the ordinary form has its own', async () => {
	await drafts.begin('u1')
	const of = (content: string, about: object) => newDraft('u1', { type: 'reply', content, about: { post: 'p1', ...about } })
	for (const d of [of('to the author', {}), of('to Jane', { answers: 'w1', words: 'Jane' }), of('to Jo', { answerThere: 'n1' })]) await drafts.save(d)
	const at = async (about: object) => (await drafts.openFor('u1', 'reply', { post: 'p1', ...about })).draft
	expect([(await at({})).content, (await at({ answers: 'w1' })).content, (await at({ answerThere: 'n1' })).content]).toEqual(['to the author', 'to Jane', 'to Jo'])
	expect(await at({ answers: 'w2' })).toMatchObject({ content: '', about: { post: 'p1', answers: 'w2' } })
})

test('what went out is called what it is', async () => {
	const { isOut } = await import('./drafts.svelte.ts')
	expect([isOut('like'), isOut('repost'), isOut('bookmark'), isOut('rsvp'), isOut('reply'), isOut()]).toEqual(['Your like is out.', 'Your repost is out.', 'Your bookmark is out.', 'Your answer is out.', 'Your post is out.', 'Your post is out.'])
	await drafts.begin('u1')
	await drafts.save(newDraft('u1', { type: 'bookmark', about: { url: 'https://a.example/' }, state: 'waiting' }))
	answers = [ok]
	await drafts.flush()
	expect(drafts.went[0].did?.does).toBe('bookmark') // also where it is no post here
})

test('what was tried under an earlier number may be out too', async () => {
	await drafts.begin('u1')
	await drafts.waitAct('e1', 'rsvp', 'x', 'yes')
	await drafts.flush()
	await drafts.waitAct('e1', 'rsvp', 'x', 'maybe')
	expect([drafts.list[0].tried, await drafts.takeBack('e1', 'rsvp'), drafts.list.length]).toEqual([0, 'sent', 1])
})

test('one whose answer was lost on the way to /act counts as tried, also in place of another', async () => {
	await drafts.begin('u1')
	await drafts.waitAct('e1', 'rsvp', 'x', 'yes')
	await drafts.waitAct('e1', 'rsvp', 'x', 'yes', true)
	expect(drafts.list[0].tried).toBeGreaterThan(0)
	await drafts.waitAct('e1', 'rsvp', 'x', 'no', true)
	expect([drafts.list.length, drafts.list[0].tried > 0, await drafts.takeBack('e1', 'rsvp')]).toEqual([1, true, 'sent'])
})

test('each that goes out is told at once, not when the round ends', async () => {
	const told: unknown[] = []
	vi.stubGlobal('BroadcastChannel', class { postMessage(m: unknown) { told.push(m) } })
	await drafts.begin('u1')
	await drafts.waitAct('p1', 'like', 'x')
	await drafts.waitAct('p2', 'like', 'x')
	let during: unknown
	answers = [ok, async () => {
		await new Promise((r) => setTimeout(r, 5))
		during = [drafts.went.map((w) => w.did?.post), (told.flat() as typeof drafts.went).map((w) => w.did?.post), drafts.list.length]
		return ok()
	}]
	await drafts.flush()
	expect(during).toEqual([[went[0].get('post')], [went[0].get('post')], 1])
	expect([drafts.went.length, told.flat().length]).toEqual([2, 2])
})

test('"Saved" does not stay once nothing waits for a connection any more', async () => {
	await drafts.begin('u1')
	await drafts.waitAct('p1', 'like', 'x')
	drafts.note = SAVED
	await drafts.flush()
	expect(drafts.note).toBe(SAVED)
	answers = [() => Response.json({ error: 'gone' }, { status: 404 })]
	await drafts.flush()
	expect(drafts.note).toBe('')
})

test('find: once it is known who this is, and then also what nobody owned, but nothing of somebody else', async () => {
	const [shared, theirs] = [newDraft('', { type: 'photo', shared: true }), newDraft('u2', { content: 'theirs' })]
	for (const d of [shared, theirs]) await box.store.put(d, [picture])
	let found: Draft | undefined | 'not yet' = 'not yet'
	const finding = drafts.find(shared.id).then((d) => (found = d))
	await new Promise((r) => setTimeout(r))
	expect(found).toBe('not yet')
	await drafts.begin('u1')
	await finding
	expect(found).toMatchObject({ id: shared.id, member: 'u1', state: 'open' })
	expect(await drafts.find(theirs.id)).toBeUndefined()
})

// Android may put it to sleep in the middle of reading, and then nobody else can write until it wakes.
test('a page that nobody looks at leaves the store alone, and reads it once it is looked at', async () => {
	let hear: (e: { data: unknown }) => void = () => {}, seen: () => void = () => {}
	vi.stubGlobal('BroadcastChannel', class { set onmessage(f: typeof hear) { hear = f } postMessage() {} })
	const doc = { hidden: true, addEventListener: (_: string, f: typeof seen) => void (seen = f) }
	vi.stubGlobal('document', doc)
	await drafts.begin('u1')
	const all = vi.spyOn(box.store, 'all')
	await box.store.put(newDraft('u1', { content: 'from another tab' }))
	const out = { ok: true, id: 'p', held: false, location: '/post/p' }
	hear({ data: [] })
	hear({ data: [out] })
	await new Promise((r) => setTimeout(r))
	expect([all.mock.calls.length, drafts.list.length, drafts.went]).toEqual([0, 0, [out]]) // it still hears what went out
	doc.hidden = false
	seen()
	await vi.waitFor(() => expect(drafts.list.map((d) => d.content)).toEqual(['from another tab']))
	expect(all).toHaveBeenCalledTimes(1)
	seen() // nothing new
	hear({ data: [] })
	await vi.waitFor(() => expect(all).toHaveBeenCalledTimes(2))
	vi.unstubAllGlobals()
})
