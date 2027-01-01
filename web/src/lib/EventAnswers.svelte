<script lang="ts">
	import { invalidateAll } from '$app/navigation'
	import { page } from '$app/state'
	import { NEEDS, refusal, SAVED, sendAct, WAITS, WITH_WORDS, type Numbers } from './acts'
	import AskSite from './AskSite.svelte'
	import { drafts, whenOut } from './drafts.svelte.ts'
	import { ANSWERS, type Rsvp } from './events'
	import { aboutWords, excerpt } from './excerpt'
	import type { TimelineEntry } from './types'

	// Whether the reader goes: a post of their own, as a like is, and one form to /act, so it works without JavaScript.
	// Another press changes the answer, the same one again takes it back.
	// `list`: who goes stands below, and is read anew.
	let { post, list = false }: { post: TimelineEntry; list?: boolean } = $props()
	const me = $derived(page.data?.me)
	const who = $derived(!me ? 'visitor' : me.isAnonymous ? 'guest' : me.isWaiting ? 'waiting' : 'member')

	type Answer = Numbers['answer']
	let pressed = $state.raw<{ of: Numbers | null | undefined; now: Answer }>()
	const known = $derived(pressed && pressed.of === post.numbers ? pressed.now : post.numbers?.answer)
	// One that waits for a connection stands before the one that is out.
	const waiting = $derived(who === 'member' ? drafts.waitingAct(post.id, 'rsvp') : undefined)
	const now = $derived<Answer>(waiting?.goes ? { id: 'waiting', is: waiting.goes, words: false } : known)
	// It went out, from here, from another tab or from the worker.
	whenOut((id, did) => {
		if (did.does !== 'rsvp' || !did.goes || did.post !== post.id) return
		pressed = { of: post.numbers, now: { id, is: did.goes, words: did.words || (known?.id === id && known.words) } } // the same post keeps its words
		if (list) void invalidateAll()
	})
	let busy = $state(false), said = $state(''), failed = $state(false)
	let asked = $state<{ site: string; post: string }>()

	const label = (is: Rsvp) => ANSWERS.find((a) => a.is === is)!.label
	// It waits, and the last one counts. false: it cannot.
	const wait = (is: Rsvp, sent = false) => drafts.waitAct(post.id, 'rsvp', aboutWords('act', post.author.displayName, post.title ?? excerpt(post)), is, sent).then(() => (drafts.note = SAVED, true), () => false)
	// Something waits already: what goes to /act now would be overwritten by it later.
	async function instead(is: Rsvp, undo: boolean): Promise<string> {
		if (undo && waiting!.content.trim()) return WITH_WORDS
		if (undo || (known?.is === is && !waiting!.content.trim())) {
			const back = await drafts.takeBack(post.id, 'rsvp')
			if (back === 'removed') return undo ? 'Taken back' : `Your answer: ${label(is)}`
			if (undo) return back === 'sent' ? NEEDS : 'It went out just now.'
		}
		if (!(await wait(is))) return NEEDS
		void drafts.flush()
		return ''
	}
	async function press(e: SubmitEvent) {
		e.preventDefault()
		if (busy) return
		const button = e.submitter as HTMLButtonElement, is = button.dataset.is as Rsvp, was = known
		const undo = now?.is === is, show = (a: Answer) => (pressed = { of: post.numbers, now: a })
		busy = true
		said = ''
		failed = false
		if (drafts.note === SAVED) drafts.note = ''
		const body = new FormData(e.currentTarget as HTMLFormElement, button)
		try {
			if (waiting) {
				said = await instead(is, undo)
				failed = !['', 'Taken back', `Your answer: ${label(is)}`].includes(said)
				return
			}
			show(undo ? undefined : { id: was?.id ?? '…', is, words: was?.words ?? false })
			const sent = navigator.onLine // its answer may be lost, and not what was sent
			const answer = await sendAct(body)
			if (!answer) {
				failed = undo || !(await wait(is, sent))
				show(was)
				if (failed) said = NEEDS
				return
			}
			if (!undo) show({ id: answer.id!, is, words: was?.words ?? false })
			asked = answer.ask && answer.id ? { site: answer.ask, post: answer.id } : undefined
			if (list) void invalidateAll()
			said = undo ? 'Taken back' : `Your answer: ${label(is)}`
		} catch (err) {
			show(was)
			failed = true
			said = (err as Error).message
		} finally {
			busy = false
		}
	}
</script>

{#if post.numbers !== null}
	<form method="POST" action="/act" data-waits onsubmit={press} aria-label="Do you go?">
		<input type="hidden" name="post" value={post.id} />
		<input type="hidden" name="does" value="rsvp" />
		<input type="hidden" name="to" value={page.url.pathname + page.url.search} />
		{#each ANSWERS as a (a.is)}
			{@const on = now?.is === a.is}
			{#if who === 'member' && on && now?.words}
				<!-- It has words: they are taken back on its own page, not by one press. -->
				<a class="btn on" href="/post/{encodeURIComponent(now.id)}" title="Yours, with your words">{a.label}</a>
			{:else if who === 'member'}
				<button class={['btn', on ? 'on' : 'outline']} data-is={a.is} name={on ? 'undo' : 'answer'} value={on ? now!.id : a.is} aria-pressed={on} aria-label={on && waiting ? `${a.label}: ${WAITS}` : undefined}>{a.label}</button>
			{:else if who === 'waiting'}
				<button type="button" class="btn outline" onclick={() => { failed = true; said = refusal(403, 'waiting') }}>{a.label}</button>
			{:else}
				<a class="btn outline" href={who === 'guest' ? '/register' : '/login'} aria-label="{a.label}: {who === 'guest' ? 'register' : 'log in'} first">{a.label}</a>
			{/if}
		{/each}
	</form>
	{#if asked}<div class="ask"><AskSite {...asked} done={(words) => { asked = undefined; said = words }} /></div>{/if}
	<p class={failed ? 'refused' : 'visually-hidden'} role="status">{said}</p>
{/if}

<style>
	form { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 12px 12px; }
	.btn { display: inline-flex; flex: 1 1 auto; gap: 5px; align-items: center; justify-content: center; min-height: 44px; padding: 0 8px; font-size: var(--text-sm); font-weight: 700; text-decoration: none; white-space: nowrap; }
	.ask { padding: 0 12px 12px; }
	/* Colour is not the only sign. */
	.on::before { content: '✓'; content: '✓' / ''; }
	.refused { margin: 0; padding: 0 var(--space-md) 12px; color: var(--color-destructive); font-size: var(--text-sm); }
</style>
