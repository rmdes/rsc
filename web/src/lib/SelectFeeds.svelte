<script lang="ts">
	import { untrack } from 'svelte'
	import type { Channel, Followed } from './channels'
	import type { FollowRow } from './types'
	import FollowedRow from './FollowedRow.svelte'

	// Tick feeds, then say what happens with them. One form, also without JavaScript: there "Select all" and "Cancel" are pages.
	let { rows, follows, channels, all, action, everything, back }: { rows: (FollowRow & { kind: 'source' })[]; follows: Map<string, Followed>; channels: Channel[]; all: boolean; action: string; everything: string; back: string } = $props()
	let picked = $state<string[]>(untrack(() => (all ? rows.map((r) => r.sourceId) : [])))
	let live = $state(false)
	$effect(() => void (live = true))
	const own = $derived(channels.filter((c) => c.kind !== 'people'))
	const uid = $props.id()
	const many = $derived(live ? (picked.length === 1 ? '1 feed' : `${picked.length} feeds`) : 'the ticked feeds')
</script>

{#snippet choice(how: 'add' | 'remove', words: string)}
	<button type="button" class={{ outline: how === 'remove' }} popovertarget="{uid}-{how}" disabled={live && !picked.length}>{words}</button>
	<div class="post-menu" id="{uid}-{how}" popover>
		{#each own as c (c.id)}<button name={how} value={c.id}>{c.name}</button>{/each}
	</div>
{/snippet}

<form method="POST" {action}>
	<!-- Enter on a tick presses the first button that is not disabled. This one does nothing; without JavaScript the action says so. -->
	<button hidden onclick={(e) => e.preventDefault()}>Nothing</button>
	<p class="over">
		<a href={everything} data-sveltekit-noscroll onclick={(e) => { e.preventDefault(); picked = rows.map((r) => r.sourceId) }}>Select all {rows.length}</a>
		<a href={back} data-sveltekit-noscroll>Cancel</a>
	</p>
	<ul class="followed">
		{#each rows as row (row.sourceId)}
			<FollowedRow {row} isPerson={false} follow={follows.get(row.sourceId)} {channels}>
				{#snippet tick()}<input type="checkbox" name="feed" value={row.sourceId} bind:group={picked} aria-label={row.label} />{/snippet}
			</FollowedRow>
		{/each}
	</ul>
	<div class="bar">
		{#if live}<strong role="status">{picked.length} selected</strong>{/if}
		{@render choice('add', 'Add to…')}
		{@render choice('remove', 'Remove from…')}
		<details class="confirm-gate">
			<summary class="danger-link">Unsubscribe</summary>
			<button name="unsubscribe" value="1" disabled={live && !picked.length}>Unsubscribe from {many}</button>
		</details>
	</div>
</form>

<style>
	form { margin: 0; }
	.over { display: flex; justify-content: space-between; max-width: var(--column); margin: 0; }
	.over a { display: inline-flex; align-items: center; min-height: 44px; font-size: var(--text-sm); font-weight: 700; }
	input { width: 20px; height: 20px; margin: 0; }
	.bar { position: sticky; bottom: 0; z-index: 4; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: var(--column); padding: 12px 0 max(12px, env(safe-area-inset-bottom)); border-top: 1px solid var(--color-border); background: var(--color-background); }
	/* Above the player. */
	:global(body):has(:global(.player:not(.off))) .bar { bottom: 5.5rem; }
	.bar strong { flex: 1 0 100%; font-size: var(--text-sm); }
	.bar > button { min-height: 44px; padding: 0 15px; font-size: var(--text-sm); }
	.confirm-gate { margin: 0; }
	.confirm-gate[open] { flex: 1 0 100%; }
	/* The bar is at the lower edge and its buttons at the left: above them, to the right. */
	.post-menu { position-area: block-start span-inline-end; max-height: 50vh; overflow-y: auto; }
</style>
