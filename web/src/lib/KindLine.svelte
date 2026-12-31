<script lang="ts">
	import Icon from './Icon.svelte'
	import { SAID } from './kinds'
	import type { PostKind } from './types'

	let { kind }: { kind: PostKind } = $props()
	const said = $derived(SAID[kind])
</script>

{#if said}<span class="did"><Icon name={said.icon} />{said.words}</span>{/if}

<style>
	.did { display: inline-flex; align-items: center; gap: 5px; color: var(--color-secondary); font-size: var(--text-sm); }
	.did :global(.icon) { width: 17px; height: 17px; color: var(--color-accent); }
</style>
