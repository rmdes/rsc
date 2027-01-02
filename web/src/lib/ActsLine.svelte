<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { Acts } from './types'
	import { saidOf } from './kinds'
	import Faces from './Faces.svelte'
	import Icon from './Icon.svelte'
	import RelativeTime from './RelativeTime.svelte'

	// In For you: all who did the same with one of the reader's posts, without words. The same in every view. `own`: that post.
	// The name is a stranger's: text only.
	let { acts, arrivedAt, isNew, own }: { acts: Acts; arrivedAt: string; isNew: boolean; own: Snippet } = $props()
	const did = $derived(saidOf(acts.does) ?? { icon: 'rsvp' as const, words: 'answered' })
	const others = $derived(acts.count - 1)
	const answers = $derived(acts.said && [
		[acts.said.yes, acts.said.yes === 1 ? 'goes' : 'go'],
		[acts.said.maybe, 'perhaps'],
		[acts.said.no, acts.said.no === 1 ? 'does not go' : 'do not go']
	].filter(([n]) => n).map((a) => a.join(' ')).join(', '))
</script>

<li class="post acts">
	<div class="top">
		<Icon name={did.icon} />
		<p>{#if isNew}<span class="new-mark">new</span>{' '}{/if}<strong>{acts.newest}</strong>{#if others > 0}{' '}and {others} {others === 1 ? 'other' : 'others'}{/if} {did.words}{#if answers}<small>{answers}</small>{/if}</p>
		<RelativeTime datetime={arrivedAt} />
	</div>
	<Faces people={acts.people} count={acts.count} />
	{@render own()}
</li>

<style>
	.acts { display: grid; gap: var(--space-3); max-width: var(--column); }
	.acts > :global(*) { margin: 0; }
	.top { display: flex; align-items: flex-start; gap: var(--space-sm); line-height: 1.4; }
	.top > :global(.icon) { flex: none; margin-top: 1px; color: var(--color-accent); }
	.top p { flex: 1; min-width: 0; overflow-wrap: anywhere; }
	.top > :global(time), small { color: var(--color-secondary); font-size: var(--text-sm); }
	small { display: block; }
	.acts :global(.faces a) { text-decoration: none; }
	/* The time and the line below stand where those of the rows do. */
	:global(.list) > .acts { max-width: none; padding: 12px 6px var(--space-md); }
	:global(.list) > .acts > :global(:not(.top)) { max-width: var(--column); }
	:global(:is(.cards, .rich)) > .acts { --ground: var(--color-surface); padding: 20px 22px; }
	@media (max-width: 767px) { :global(:is(.cards, .rich)) > .acts { padding: 16px; } }
</style>
