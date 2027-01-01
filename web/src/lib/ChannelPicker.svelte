<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { Channel, Followed } from './channels'

	// In which channels something one follows is, and the way to change that. Everybody one follows stays in People. `leave`: the form that unfollows.
	let { name, follow, channels, leave }: { name: string; follow: Followed; channels: Channel[]; leave: Snippet } = $props()
	const key = $derived(`in-${follow.kind}-${follow.ref.replace(/[^\w-]/g, '_')}`)
	const there = $derived(channels.filter((c) => follow.channels.includes(c.id)))
</script>

<button type="button" class="in" popovertarget={key} aria-label="Channels of {name}: {there.map((c) => c.name).join(', ')}">{there.map((c) => c.name).join(', ')}</button>
<div class="post-menu" id={key} popover>
	<form method="POST" action="?/place">
		<input type="hidden" name="kind" value={follow.kind} />
		<input type="hidden" name="ref" value={follow.ref} />
		{#each channels as c (c.id)}
			{#if c.kind !== 'people'}<label><input type="checkbox" name="channel" value={c.id} checked={follow.channels.includes(c.id)} />{c.name}</label>
			{:else if follow.isPerson}<label><input type="checkbox" checked disabled />{c.name}</label>{/if}
		{/each}
		<button>Save</button>
	</form>
	{@render leave()}
</div>

<style>
	.in { max-width: 46vw; min-height: 44px; overflow: hidden; border: 0; background: var(--color-surface); color: var(--color-foreground); font-size: var(--text-sm); text-overflow: ellipsis; white-space: nowrap; }
	form { display: grid; margin: 0 0 6px; padding-bottom: 6px; border-bottom: 1px solid var(--color-border); max-height: 50vh; overflow-y: auto; }
	label { display: flex; align-items: center; gap: 12px; min-height: 44px; margin: 0; padding: 0 10px; font-weight: 400; overflow-wrap: anywhere; }
	input { flex: none; width: 20px; height: 20px; }
	form button { justify-self: start; margin: 6px 10px 0; }
</style>
