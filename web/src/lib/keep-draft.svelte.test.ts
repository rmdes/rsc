// @vitest-environment client
import { flushSync } from 'svelte'
import { beforeEach, expect, test, vi } from 'vitest'
import { newDraft, type Draft, type DraftPicture } from './drafts.ts'
import { drafts, keepDraft, keepPictures, wordsOf } from './drafts.svelte.ts'

let saved: [string, DraftPicture[] | undefined][], keeps: boolean
beforeEach(() => {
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
	expect((await post({ left: rest as Draft, round: 'stop' })).out).toEqual({ waits: '' })
	expect((await post({ left: { ...rest, why: 'No room.' } as Draft, round: 'go' })).out).toEqual({ waits: 'No room.' })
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

test('pictures are saved a moment after the last change, or at once if the page goes', async () => {
	vi.useFakeTimers()
	try {
		const p = page(newDraft('u1')), shots = keepPictures(p.keep), a = { file: new Blob(['x']), name: 'a', alt: '' }
		for (const alt of ['h', 'hi']) shots.changed([{ ...a, alt }])
		await vi.advanceTimersByTimeAsync(299)
		expect(saved).toEqual([])
		await vi.advanceTimersByTimeAsync(1)
		expect(saved.map(([, l]) => l!.map((x) => x.alt))).toEqual([['hi']])
		shots.save() // nothing new
		shots.changed([])
		shots.save()
		await vi.advanceTimersByTimeAsync(500)
		expect(saved.map(([, l]) => l!.length)).toEqual([1, 0])
		shots.changed([a])
		shots.stop() // Post has them
		await vi.advanceTimersByTimeAsync(500)
		expect([saved.length, shots.list.length]).toEqual([2, 1])
	} finally {
		vi.useRealTimers()
	}
})

test('what became of it, in words', () =>
	expect([{ sent: null }, { waits: '' }, { waits: 'No room.' }, { why: 'No.' }].map(wordsOf)).toEqual(['Your post is out.', "Saved in Drafts. It goes out when you're connected.", 'Saved in Drafts. No room.', "Couldn't be sent: No."]))
