<script lang="ts">
	import SourceIcon from './SourceIcon.svelte'

	// The two kinds of interactions, always with the same signs and words: where one decides about them they stand below each other.
	let { there = false }: { there?: boolean } = $props()
</script>

<span class="from">
	{#if there}<SourceIcon source="mastodon" /><SourceIcon source="bluesky" /> From Mastodon and Bluesky{:else}<SourceIcon source="web" /> From websites{/if}
</span>

<style>
	.from { display: inline-flex; align-items: center; gap: var(--space-sm); }
</style>
