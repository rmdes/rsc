<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation'
	import AnswerForm from './AnswerForm.svelte'
	import { wordsOf, type Outcome } from './drafts.svelte.ts'
	import { marksOf } from './drafts.ts'

	// A reply or a quote, written right below the post. The actions are those of the post's page and of /quote.
	// sent: where it is ('' if another tab was faster). waits: in Drafts, under this id.
	let { id, kind, words, sent, waits, close }: { id: string; kind: 'reply' | 'quote'; words: string; sent: (href: string) => void; waits: (said: string, draft: string) => void; close: () => void } = $props()

	const focus = (el: HTMLElement) => {
		el.focus({ preventScroll: true })
		el.scrollIntoView({ block: 'nearest' })
	}
	async function done(out: Exclude<Outcome, { why: string }>, draft: string) {
		if ('waits' in out) return waits(wordsOf(out), draft)
		const marks = out.sent ? marksOf(out.sent) : ''
		// It waits for review, or a copy did not go out: that page says so.
		if (marks) return void (await goto(kind === 'reply' ? `/post/${encodeURIComponent(id)}${marks}` : out.sent!.location, { refreshAll: true }))
		sent(out.sent?.location ?? '')
		await invalidateAll()
	}
</script>

<section class="writing" aria-label={kind === 'reply' ? 'Your reply' : 'Your quote'} tabindex="-1" {@attach focus}>
	{#key `${kind}:${id}`}
		<AnswerForm {id} {kind} {words} {done} action={kind === 'reply' ? `/post/${encodeURIComponent(id)}?/reply` : `/quote?post=${encodeURIComponent(id)}`}>
			{#snippet beside()}<button type="button" class="outline" onclick={close}>Close</button>{/snippet}
		</AnswerForm>
	{/key}
</section>

<style>
	.writing { padding: var(--space-3) 0; outline-offset: 6px; }
	.writing:focus { outline: none; }
</style>
