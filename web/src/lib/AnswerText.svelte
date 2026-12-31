<script lang="ts">
	import { cut } from '@rsc/render/src/card-text.ts'

	// A stranger's words from another network: plain text with its line breaks, never HTML or markdown.
	let { text, name }: { text: string; name: string } = $props()
	const start = $derived(cut(text, 1000))
</script>

<p class="text">{start}</p>
{#if start !== text}
	<details>
		<summary aria-label="Show the whole text from {name}">Show the whole text</summary>
		<p class="text">{text}</p>
	</details>
{/if}

<style>
	.text { max-width: 68ch; margin: var(--space-sm) 0 0; white-space: pre-line; overflow-wrap: anywhere; }
	summary { width: fit-content; line-height: 44px; cursor: pointer; font-size: var(--text-sm); }
</style>
