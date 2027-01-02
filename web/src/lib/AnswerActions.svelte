<script lang="ts">
	import { enhance } from '$app/forms'
	import { reloadAfter } from './confirm'
	import type { Network, Verb } from './networks.ts'

	// Approve or Show, Hide and Block for something that came back from another network; read by onAnswer
	// (lib/server/networks.ts). `admin`: for all members, in other words: there nothing is approved.
	let { item, verbs, action, admin = false }: { item: { key: string; name: string; network: Network }; verbs: Verb[]; action: string; admin?: boolean } = $props()
	const show = $derived(admin ? (verbs.includes('remove') ? 'Show' : 'Show again') : verbs.includes('remove') ? 'Approve' : 'Show')
	const remove = $derived(admin ? 'Remove' : 'Hide')
</script>

<form method="POST" action="{action}#said" use:enhance={reloadAfter}>
	<input type="hidden" name="key" value={item.key} />
	{#if admin}<input type="hidden" name="as" value="admin" />{:else}<input type="hidden" name="name" value={item.name} /><input type="hidden" name="network" value={item.network} />{/if}
	{#if verbs.includes('show')}<button name="do" value="show" class={admin ? 'outline' : undefined} aria-label="{admin ? 'Show' : show} {item.name}">{show}</button>{/if}
	{#if verbs.includes('remove')}<button name="do" value="remove" class={admin ? 'danger-link' : 'outline'} aria-label="{remove} {item.name}">{remove}</button>{/if}
	{#if verbs.includes('block')}
		<details class={['confirm-gate', !admin && 'unfollow-form']}>
			<summary class={admin ? 'danger-link' : undefined} aria-label="Block {item.name}{admin ? ' for all' : ''}">{#if admin}Block for all{:else}<span class="action-name">Block</span>{/if}</summary>
			<p class="consequence">
				{#if admin}Block {item.name} for all members? Everything from them disappears below everybody's posts, and nothing new gets in. A member cannot undo it.
				{:else}Block {item.name}? Everything from them disappears below all your posts, and nothing new gets in.{/if}
			</p>
			<button name="do" value="block" class={admin ? 'outline' : undefined}>Confirm block</button>
		</details>
	{/if}
</form>

<style>
	form { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-lg); }
	button { min-height: 44px; }
	summary { display: flex; align-items: center; min-height: 44px; }
	.consequence { max-width: 68ch; font-size: var(--text-sm); overflow-wrap: anywhere; }
	/* Its question goes on a line of its own. */
	details[open] { flex-basis: 100%; }
</style>
