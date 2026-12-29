<script lang="ts">
	import type { ResponsesAnswer } from './responses.ts'

	// What came of the last form, in the part of the page that form belongs to. It takes the
	// focus, so that it is seen and the next Tab goes on from here: the button may be gone.
	// Without JavaScript the forms lead to #said, which does the same.
	let { answer, at }: { answer: ResponsesAnswer | null; at: ResponsesAnswer['at'] } = $props()
	const focus = (p: HTMLElement) => p.focus()
</script>

{#if answer?.at === at}
	<p id="said" tabindex="-1" class={answer.error ? 'error' : 'notice confirm'} role={answer.error ? 'alert' : 'status'} {@attach focus}>{answer.error ?? answer.done}</p>
{/if}
