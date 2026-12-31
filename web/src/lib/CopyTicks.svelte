<script lang="ts">
	import { page } from '$app/state'
	import { copyTicks } from './copy-ticks.svelte.ts'
	import { NETWORK_NAMES } from './networks.ts'
	import type { CopyChoice } from './networks.ts'

	// "Also post to", for the post of the surrounding form; read by lib/server/networks.ts. Only the
	// networks connected in this browser (routes/+layout.server.ts). Plain boxes, also without JavaScript.
	const uid = $props.id()
	const choice = $derived(page.data?.copies as CopyChoice | undefined)
	const ticks = copyTicks(() => choice, uid)

	// Whoever sent the form empties it once the post is out (ComposerDialog.svelte).
	const watch = (el: HTMLElement) => {
		const form = el.closest('form')
		form?.addEventListener('reset', ticks.sent)
		return () => form?.removeEventListener('reset', ticks.sent)
	}
</script>

{#if choice}
	<div class="copies" role="group" aria-labelledby="{uid}-copies" {@attach watch}>
		<span class="name" id="{uid}-copies">Also post to</span>
		<!-- Made anew for each form: emptying one unticks boxes behind Svelte's back. -->
		{#key ticks.form}
			<input type="hidden" name="copies" value={ticks.form} />
			<input type="hidden" name="copiesFor" value={choice.member} />
			{#each choice.networks as { network } (network)}
				<label><input type="checkbox" name="copy" value={network} checked={ticks.on(network)} onchange={(e) => ticks.set(network, e.currentTarget.checked)} /> {NETWORK_NAMES[network]}</label>
			{/each}
		{/key}
		<span class="public">Copies are public</span>
	</div>
{/if}

<style>
	.copies { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-md); font-size: var(--text-sm); }
	.name { font-weight: 700; }
	label { display: inline-flex; align-items: center; gap: var(--space-sm); min-height: 44px; cursor: pointer; }
	.public { color: var(--color-secondary); font-size: var(--text-xs); }
</style>
