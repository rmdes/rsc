<script lang="ts">
	import { invalidateAll } from '$app/navigation'
	import { page } from '$app/state'
	import { refusal, type Numbers } from './acts'
	import AskSite from './AskSite.svelte'
	import { ANSWERS, type Rsvp } from './events'
	import type { TimelineEntry } from './types'

	// Whether the reader goes: a post of their own, as a like is, and one form to /act, so it works without JavaScript.
	// Another press changes the answer, the same one again takes it back.
	// `list`: who goes stands below, and is read anew.
	let { post, list = false }: { post: TimelineEntry; list?: boolean } = $props()
	const me = $derived(page.data?.me)
	const who = $derived(!me ? 'visitor' : me.isAnonymous ? 'guest' : me.isWaiting ? 'waiting' : 'member')

	type Answer = Numbers['answer']
	let pressed = $state.raw<{ of: Numbers | null | undefined; now: Answer }>()
	const now = $derived(pressed && pressed.of === post.numbers ? pressed.now : post.numbers?.answer)
	let busy = $state(false), said = $state(''), failed = $state(false)
	let asked = $state<{ site: string; post: string }>()

	async function press(e: SubmitEvent) {
		e.preventDefault()
		if (busy) return
		const button = e.submitter as HTMLButtonElement, is = button.dataset.is as Rsvp, was = now
		const undo = was?.is === is, show = (a: Answer) => (pressed = { of: post.numbers, now: a })
		busy = true
		said = ''
		failed = false
		const body = new FormData(e.currentTarget as HTMLFormElement, button)
		show(undo ? undefined : { id: was?.id ?? '…', is, words: was?.words ?? false })
		try {
			const res = await fetch('/act', { method: 'POST', headers: { accept: 'application/json' }, body })
			const answer = (await res.json()) as { id?: string | null; ask?: string | null; error?: string }
			if (!res.ok) throw new Error(answer.error)
			if (!undo) show({ id: answer.id!, is, words: was?.words ?? false })
			asked = answer.ask && answer.id ? { site: answer.ask, post: answer.id } : undefined
			if (list) void invalidateAll()
			said = undo ? 'Taken back' : `Your answer: ${button.textContent!.trim()}`
		} catch (err) {
			show(was)
			failed = true
			said = (err instanceof Error && !(err instanceof TypeError || err instanceof SyntaxError) && err.message) || refusal(undefined)
		} finally {
			busy = false
		}
	}
</script>

{#if post.numbers !== null}
	<form method="POST" action="/act" onsubmit={press} aria-label="Do you go?">
		<input type="hidden" name="post" value={post.id} />
		<input type="hidden" name="does" value="rsvp" />
		<input type="hidden" name="to" value={page.url.pathname + page.url.search} />
		{#each ANSWERS as a (a.is)}
			{@const on = now?.is === a.is}
			{#if who === 'member' && on && now?.words}
				<!-- It has words: they are taken back on its own page, not by one press. -->
				<a class="btn on" href="/post/{encodeURIComponent(now.id)}" title="Yours, with your words">{a.label}</a>
			{:else if who === 'member'}
				<button class={['btn', on ? 'on' : 'outline']} data-is={a.is} name={on ? 'undo' : 'answer'} value={on ? now!.id : a.is} aria-pressed={on}>{a.label}</button>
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
