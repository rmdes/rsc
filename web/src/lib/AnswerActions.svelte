<script lang="ts">
	import { enhance } from '$app/forms'
	import { reloadAfter } from './confirm'
	import type { Verb } from './networks.ts'

	// Show, Remove and Block for something that came back from another network; read by onAnswer
	// (lib/server/networks.ts). `admin`: for all members.
	let { item, verbs, action, admin = false }: { item: { key: string; name: string }; verbs: Verb[]; action: string; admin?: boolean } = $props()
</script>

<form method="POST" action="{action}#said" use:enhance={reloadAfter}>
	<input type="hidden" name="key" value={item.key} />
	{#if admin}<input type="hidden" name="as" value="admin" />{/if}
	{#if verbs.includes('show')}<button name="do" value="show" class="outline" aria-label="Show {item.name}">{verbs.includes('remove') ? 'Show' : 'Show again'}</button>{/if}
	{#if verbs.includes('remove')}<button name="do" value="remove" class="danger-link" aria-label="Remove {item.name}">Remove</button>{/if}
	{#if verbs.includes('block')}
		<details class="confirm-gate">
			<summary class="danger-link" aria-label="Block {item.name}{admin ? ' for all' : ''}">{admin ? 'Block for all' : 'Block'}</summary>
			<p class="consequence">
				{#if admin}Block {item.name} for all members? Everything from them disappears below everybody's posts, and nothing new gets in. A member cannot undo it.
				{:else}Block {item.name}? Everything from them disappears below all your posts, and nothing new gets in.{/if}
			</p>
			<button name="do" value="block" class="outline">Confirm block</button>
		</details>
	{/if}
</form>

<style>
	form { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-lg); }
	button { min-height: 44px; }
	.consequence { max-width: 68ch; font-size: var(--text-sm); overflow-wrap: anywhere; }
	/* Its question goes on a line of its own. */
	details[open] { flex-basis: 100%; }
</style>
