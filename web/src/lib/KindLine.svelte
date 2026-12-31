<script lang="ts">
	import Icon from './Icon.svelte'
	import type { Said } from './kinds'

	let { said }: { said: Said } = $props()
</script>

<span class="did"><Icon name={said.icon} />{said.words}</span>

<style>
	.did { display: inline-flex; align-items: center; gap: 5px; color: var(--color-secondary); font-size: var(--text-sm); }
	.did :global(.icon) { width: 17px; height: 17px; color: var(--color-accent); }
</style>
