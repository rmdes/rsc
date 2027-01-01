// @vitest-environment client
import { flushSync } from 'svelte'
import { expect, test } from 'vitest'
import { bothKinds, copyTicks } from './copy-ticks.svelte.ts'
import type { CopyChoice, Network } from './networks.ts'

// What a member unticked in a draft is never ticked again by RSC, whatever happens in between: the copy would be public.
const of = (...on: Network[]): CopyChoice => ({ form: 'f', member: 'u1', acts: null, networks: on.map((network) => ({ network, ticked: true, address: network })) })
const ALL = of('site', 'mastodon', 'bluesky')

// New with one draft: NewFields and its two CopyTicks, made anew each time the draft is opened.
function open(choice: CopyChoice | undefined, draft: string[] | null, like = false) {
	let now = $state.raw(choice), act = $state(like), kept = draft, form!: { kinds: ReturnType<typeof bothKinds>; post: ReturnType<typeof copyTicks>; acts: ReturnType<typeof copyTicks> }
	const close = $effect.root(() => {
		const kinds = bothKinds(() => !act, draft, (list) => (kept = list))
		const box = (k: typeof kinds.post, choice: () => CopyChoice | undefined) => copyTicks(choice, 'x', { start: () => k.start, off: () => kinds.off, hand: kinds.hand, changed: k.changed })
		form = { kinds, post: box(kinds.post, () => now), acts: box(kinds.act, () => (now?.networks.some((n) => n.network === 'site') ? { ...now, networks: now.networks.filter((n) => n.network === 'site') } : undefined)) }
	})
	flushSync()
	const then = (f: () => void) => { f(); flushSync() }
	return {
		get kept() { return kept }, get shown() { return act ? form.acts.list : form.post.list },
		untick: (n: Network) => then(() => (act ? form.acts : form.post).set(n, false)), tick: (n: Network) => then(() => (act ? form.acts : form.post).set(n, true)),
		say: (c: CopyChoice | undefined) => then(() => (now = c)), like: (v: boolean) => then(() => (act = v)),
		close() { close(); return kept }
	}
}

test('opened anew while nobody knows the boxes: the draft keeps its list, and so it is when they are back', () => {
	const first = open(ALL, null)
	first.untick('mastodon')
	const second = open(undefined, first.close())
	expect([second.shown, second.kept]).toEqual([[], ['site', 'bluesky']])
	second.like(true)
	second.like(false)
	second.say(ALL)
	expect(second.shown).toEqual(['site', 'bluesky'])
	expect(open(ALL, second.close()).shown).toEqual(['site', 'bluesky'])
})

test('the boxes go away and come back under one who writes', () => {
	const f = open(ALL, null)
	f.untick('mastodon')
	f.say(undefined)
	f.say(ALL)
	expect([f.shown, f.kept]).toEqual([['site', 'bluesky'], ['site', 'bluesky']])
	// One network alone is not connected for a while.
	f.say(of('site', 'bluesky'))
	f.say(ALL)
	expect(f.shown).toEqual(['site', 'bluesky'])
	// A tick of one's own counts.
	f.tick('mastodon')
	expect([...f.kept!].sort()).toEqual(['bluesky', 'mastodon', 'site'])
})

test('unticked for a post is unticked for a like, and the other way round, until somebody ticks it', () => {
	const f = open(ALL, null)
	f.untick('site')
	f.like(true)
	expect([f.shown, f.kept]).toEqual([[], []])
	f.tick('site')
	expect(f.kept).toEqual(['site'])
	f.untick('site')
	f.like(false)
	expect(f.shown).toEqual(['mastodon', 'bluesky'])
})

test('a like where no website is connected does not take the list of the draft', () => {
	const f = open(of('mastodon', 'bluesky'), null)
	f.untick('mastodon')
	f.like(true)
	expect(f.kept).toEqual(['bluesky'])
	const again = open(of('mastodon', 'bluesky'), f.close(), true)
	again.like(false)
	expect(again.shown).toEqual([])
})

test('any order of these: an unticked network stays so', () => {
	let seed = 7
	const dice = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
	for (let round = 0; round < 200; round++) {
		let like = false, f = open(ALL, null)
		f.untick('mastodon')
		for (let step = 0; step < 12; step++) {
			const what = dice(5)
			if (what === 0) f.say(undefined)
			if (what === 1) f.say(ALL)
			if (what === 2) f.say([of('site'), of('mastodon'), of('bluesky', 'mastodon')][dice(3)])
			if (what === 3) f.like((like = !like))
			if (what === 4) f = open([ALL, undefined, of('mastodon')][dice(3)], f.close(), like)
			expect(f.shown).not.toContain('mastodon')
			expect(f.kept).not.toBeNull()
			expect(f.kept).not.toContain('mastodon')
		}
	}
})

test('one kind of boxes alone (a reply): gone for a while, then as they were; another member starts anew', () => {
	let now = $state.raw<CopyChoice | undefined>(ALL), t!: ReturnType<typeof copyTicks>
	$effect.root(() => { t = copyTicks(() => now, 's1') })
	t.set('mastodon', false)
	now = undefined
	flushSync()
	expect(t.list).toEqual([])
	now = ALL
	flushSync()
	expect(t.list).toEqual(['site', 'bluesky'])
	now = { ...ALL, member: 'u2' }
	flushSync()
	expect(t.list).toEqual(['site', 'mastodon', 'bluesky'])
})
