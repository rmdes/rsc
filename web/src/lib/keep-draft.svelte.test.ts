// @vitest-environment client
import { flushSync } from 'svelte'
import { beforeEach, expect, test, vi } from 'vitest'
import { newDraft, type Draft, type DraftPicture } from './drafts.ts'
import { drafts, keepDraft, wordsOf } from './drafts.svelte.ts'

let saved: [string, DraftPicture[] | undefined][], keeps: boolean
beforeEach(() => {
	for (const on of ['addEventListener', 'removeEventListener']) if (!(on in globalThis)) vi.stubGlobal(on, () => {})
	saved = []
	keeps = true
	vi.spyOn(drafts, 'save').mockImplementation(async (d, pictures) => { saved.push([d.content, pictures]); return keeps })
})
// A page with two fields.
function page(d: Draft) {
	let content = $state(d.content), copies = $state<string[] | null>(null), reads = 0, keep!: ReturnType<typeof keepDraft>
	$effect.root(() => { keep = keepDraft(() => { reads++; return { content, copies } }) })
	keep.begin(d)
	flushSync()
	return { keep, write: (v: string) => { content = v; flushSync() }, tick: (v: string[], known = false) => { copies = v; if (known) keep.known({ copies: v }); flushSync() }, get reads() { return reads } }
}
const words = () => saved.map(([c]) => c)

test('opening a draft and changing nothing saves nothing and keeps its number', () => {
	const d = newDraft('u1', { content: 'a', tried: 5 }), p = page(d)
	p.tick(['mastodon'], true) // the boxes say what they begin with
	expect([words(), p.keep.draft]).toEqual([[], d])
	p.tick(['bluesky'])
	expect([words(), p.keep.draft!.copies, p.keep.draft!.was]).toEqual([['a'], ['bluesky'], [d.number]])
})

test('each letter saves once, and it does not run itself again', () => {
	const p = page(newDraft('u1')), before = p.reads
	for (const v of ['a', 'ab', 'abc']) p.write(v)
	expect([words(), p.reads - before]).toEqual([['a', 'ab', 'abc'], 3])
	p.keep.pictures([])
	flushSync()
	expect(saved.slice(3)).toEqual([['abc', []]])
})

test('what the device did not keep is known', async () => {
	const p = page(newDraft('u1'))
	p.write('a')
	expect(p.keep.safe).toBe(false)
	await vi.waitFor(() => expect(p.keep.safe).toBe(true))
	keeps = false
	p.write('ab')
	await new Promise((r) => setTimeout(r))
	expect(p.keep.safe).toBe(false)
})

const sent = { ok: true as const, id: 'p', held: false, location: '/post/p' }
const post = async (answer: Awaited<ReturnType<typeof drafts.send>> | Error, typing = true) => {
	const d = newDraft('u1', { content: 'a' }), p = page(d)
	let store: Draft | undefined
	vi.mocked(drafts.save).mockImplementation(async (x) => { store = x; saved.push([x.content, undefined]); return true })
	vi.spyOn(drafts, 'send').mockImplementation(async (_, copy) => { expect(copy!.draft.state).toBe('waiting'); if (typing) p.write('ab'); if (answer instanceof Error) throw answer; return answer && 'left' in answer ? { ...answer, left: { ...copy!.draft, ...answer.left } } : answer })
	const out = await p.keep.send([])
	flushSync()
	return { out, p, store: () => store }
}

test('Post: once it is out nothing is saved again, also if another tab was faster', async () => {
	for (const answer of [{ sent }, null]) {
		saved = []
		const { out, p } = await post(answer)
		expect([out, p.keep.draft, words()]).toEqual([{ sent: answer && sent }, null, ['a']])
		p.write('abc')
		expect(words()).toEqual(['a'])
	}
})

test('Post: it waits, with the reason if there is one', async () => {
	const left = newDraft('u1', { state: 'waiting' }), { content: _c, ...rest } = left
	expect((await post({ left: rest as Draft, round: 'stop' }, false)).out).toEqual({ waits: '' })
	expect((await post({ left: { ...rest, why: 'No room.' } as Draft, round: 'go' }, false)).out).toEqual({ waits: 'No room.' })
})

test('Post: what is not out and not kept stays open, and goes on with what came back', async () => {
	const back = (over: Partial<Draft>) => over as Draft
	const refused = await post({ left: back({ state: 'refused', why: 'No.', link: '/post/x', tried: 7 }), round: 'go' })
	expect(refused.out).toEqual({ why: 'No.', link: '/post/x' })
	expect(refused.p.keep.draft).toMatchObject({ state: 'open', content: 'ab', tried: 0 }) // written meanwhile, so a new number
	expect(refused.p.keep.draft!.was).toHaveLength(1)
	const unkept = await post({ left: back({ state: 'waiting', tried: 7 }), round: 'stop', kept: false })
	expect(unkept.out).toMatchObject({ why: expect.stringContaining('could not keep your draft') })
	const broke = await post(new Error('disk'), false)
	expect(broke.out).toEqual({ why: 'That did not work. Try again.' })
	expect(broke.store()!.state).toBe('open')
})

test('pictures: with letters in between, once each, and nothing twice', async () => {
	vi.useFakeTimers()
	try {
		const p = page(newDraft('u1')), a = { file: new Blob(['x']), name: 'a', alt: '' }
		for (const alt of ['h', 'hi']) p.keep.soon([{ ...a, alt }])
		await vi.advanceTimersByTimeAsync(299)
		expect(saved).toEqual([])
		await vi.advanceTimersByTimeAsync(1)
		expect(saved.map(([, l]) => l!.map((x) => x.alt))).toEqual([['hi']])
		p.keep.flush() // nothing new
		p.keep.soon([])
		p.keep.flush()
		await vi.advanceTimersByTimeAsync(500)
		expect(saved.map(([, l]) => l!.length)).toEqual([1, 0])
	} finally {
		vi.useRealTimers()
	}
})

test('a description is kept while somebody types on, not only after a pause', async () => {
	vi.useFakeTimers()
	try {
		const p = page(newDraft('u1')), a = { file: new Blob(['x']), name: 'a', alt: '' }
		for (const alt of ['a', 'a ', 'a h', 'a hi']) {
			p.keep.soon([{ ...a, alt }])
			await vi.advanceTimersByTimeAsync(200)
		}
		expect(saved.map(([, l]) => l![0].alt)).toEqual(['a ', 'a hi'])
	} finally {
		vi.useRealTimers()
	}
})

test('pictures of a page that is being left: saved without the fields, which are those of the next page by then', () => {
	let content = $state('mine'), keep!: ReturnType<typeof keepDraft>
	const leave = $effect.root(() => { keep = keepDraft(() => ({ content })) })
	keep.begin(newDraft('u1', { content: 'mine' }))
	flushSync()
	keep.soon([])
	content = 'the next one'
	keep.flush()
	expect(saved).toEqual([['mine', []]])
	leave()
})

test('what became of it, in words', () =>
	expect([{ waits: '' }, { waits: 'No room.' }, { why: 'No.' }, { why: 'x', changed: true as const }].map(wordsOf)).toEqual(["Saved in Drafts. It goes out when you're connected.", 'Saved in Drafts. No room.', "Couldn't be sent: No.", 'Saved in Drafts. You changed it while it was on its way, so it goes out when you post it again.']))


// Post a draft that waits afterwards; `during`: what somebody does meanwhile.
const wait = async (p: ReturnType<typeof page>, during: () => void, more?: () => boolean) => {
	vi.spyOn(drafts, 'send').mockImplementation(async (_, copy) => { during(); return { left: { ...copy!.draft, tried: 9 }, round: 'stop' } })
	const out = await p.keep.send([], more)
	flushSync()
	return out
}
const b = { file: new Blob(['b']), name: 'b.jpg', alt: '' }

test('Post: changed on the way and no answer: the new words are kept as an open draft, under a new number, and it says so', async () => {
	const d = newDraft('u1', { content: 'a' }), p = page(d)
	expect(await wait(p, () => p.write('ab'))).toMatchObject({ changed: true, why: expect.stringContaining('changed it since') })
	expect(p.keep.draft).toMatchObject({ state: 'open', content: 'ab', was: [d.number], tried: 0 })
	expect(saved.at(-1)).toEqual(['ab', undefined])
	const q = page(newDraft('u1', { content: 'a' }))
	expect(await wait(q, () => q.keep.soon([b]))).toMatchObject({ changed: true })
	expect(saved.at(-1)).toEqual(['a', [b]])
	// One that is still made smaller comes later.
	const r = page(newDraft('u1', { content: 'a' }))
	expect(await wait(r, () => {}, () => true)).toMatchObject({ changed: true })
	r.keep.pictures([b])
	expect(saved.at(-1)).toEqual(['a', [b]])
})

test('Post just after pictures changed: a draft that was sent before gets a new number', async () => {
	const d = newDraft('u1', { content: 'a', tried: 5 }), p = page(d)
	p.keep.soon([b])
	let as: Draft | undefined
	vi.spyOn(drafts, 'send').mockImplementation(async (_, copy) => { as = copy!.draft; return { sent } })
	await p.keep.send([b])
	expect([as!.number === d.number, as!.was]).toEqual([false, [d.number]])
})

test('pictures are saved a moment after the last change, or at once where somebody leaves', async () => {
	vi.useFakeTimers()
	const p = page(newDraft('u1', { content: 'a' }))
	p.keep.soon([])
	p.keep.soon([b])
	expect(saved).toEqual([])
	vi.advanceTimersByTime(300)
	expect(saved).toEqual([['a', [b]]])
	p.keep.soon([])
	p.keep.flush()
	vi.advanceTimersByTime(300)
	expect(saved.slice(1)).toEqual([['a', []]])
	vi.useRealTimers()
})

test('making room for another draft: what the device did not keep is tried again, and only then somebody is asked', async () => {
	const p = page(newDraft('u1')), sure = vi.fn(() => false)
	expect(await p.keep.leave([], sure)).toBe(true)
	keeps = false
	p.write('a')
	expect([await p.keep.leave([b], sure), sure.mock.calls.length, saved.at(-1)]).toEqual([false, 1, ['a', [b]]])
	keeps = true
	expect([await p.keep.leave([b], sure), sure.mock.calls.length]).toEqual([true, 1])
})

test('closing the page within that moment keeps the pictures too', () => {
	const on = new EventTarget()
	vi.stubGlobal('addEventListener', on.addEventListener.bind(on))
	vi.stubGlobal('removeEventListener', on.removeEventListener.bind(on))
	for (const leaving of ['beforeunload', 'visibilitychange', 'pagehide']) {
		saved = []
		const p = page(newDraft('u1', { content: 'a' }))
		p.keep.soon([b])
		on.dispatchEvent(new Event(leaving))
		on.dispatchEvent(new Event('pagehide'))
		expect(saved, leaving).toEqual([['a', [b]]])
	}
	vi.unstubAllGlobals()
})

test('nobody knows who it is: Post says so, and the words stay', async () => {
	vi.mocked(drafts.save).mockRestore()
	vi.mocked(drafts.send).mockRestore()
	vi.stubGlobal('BroadcastChannel', class { postMessage() {} })
	await drafts.begin(null)
	const p = page(newDraft('', { content: 'a' }))
	expect(await p.keep.send([])).toEqual({ why: expect.stringContaining('cannot tell who you are'), link: undefined })
	expect([p.keep.draft!.content, p.keep.draft!.state, p.keep.safe]).toEqual(['a', 'open', false])
	vi.unstubAllGlobals()
})

test('Post, and the form is gone before there is an answer: the draft has what was written there, and nothing of what came after', async () => {
	let content = $state('a'), type = $state<Draft['type']>('reply'), keep!: ReturnType<typeof keepDraft>
	const leave = $effect.root(() => { keep = keepDraft(() => ({ type, content })) })
	keep.begin(newDraft('u1', { type: 'reply', content: 'a' }))
	flushSync()
	vi.spyOn(drafts, 'send').mockImplementation(async (_, copy, meanwhile) => {
		content = 'ab'
		flushSync()
		leave()
		content = 'of another'
		type = undefined as never
		return { left: meanwhile!({ ...copy!.draft, tried: 9 })!.draft, round: 'stop' }
	})
	expect(await keep.send([])).toMatchObject({ changed: true })
	expect(keep.draft).toMatchObject({ type: 'reply', content: 'ab' })
})
