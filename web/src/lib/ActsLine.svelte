<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { Acts } from './types'
	import type { View } from './views'
	import { saidOf } from './kinds'
	import Faces from './Faces.svelte'
	import Icon from './Icon.svelte'
	import RelativeTime from './RelativeTime.svelte'

	// In For you: all who did the same with one of the reader's posts, without words. In the list a row that unfolds, as every post there.
	// `own`: that post, of which `text` is the start.
	// The name is a stranger's: text only.
	let { acts, arrivedAt, isNew, view, text, own }: { acts: Acts; arrivedAt: string; isNew: boolean; view: View; text: string; own: Snippet } = $props()
	const did = $derived(saidOf(acts.does) ?? { icon: 'rsvp' as const, words: 'answered' })
	const others = $derived(acts.count - 1)
	const answers = $derived(acts.said && [
		[acts.said.yes, acts.said.yes === 1 ? 'goes' : 'go'],
		[acts.said.maybe, 'perhaps'],
		[acts.said.no, acts.said.no === 1 ? 'does not go' : 'do not go']
	].filter(([n]) => n).map((a) => a.join(' ')).join(', '))
</script>

{#snippet who()}<strong>{acts.newest}</strong>{' '}<span>{#if others > 0}and {others} {others === 1 ? 'other' : 'others'}{' '}{/if}{did.words}</span>{/snippet}
{#snippet mark()}{#if isNew}<span class="new-mark">new</span>{' '}{/if}{/snippet}
{#snippet rest()}<Faces people={acts.people} count={acts.count} />{@render own()}{/snippet}

<li class={['post acts', view !== 'list' && 'whole']}>
	{#if view === 'list'}
		<details>
			<summary class="row">
				<Icon name={did.icon} />
				<span class="name">{@render who()}</span>
				<span class="line">{@render mark()}<span class="visually-hidden">Your post: </span>{text || 'a post without text'}</span>
				<RelativeTime datetime={arrivedAt} />
			</summary>
			<div class="open">
				{#if answers}<small>{answers}</small>{/if}
				{@render rest()}
			</div>
		</details>
	{:else}
		<div class="top">
			<Icon name={did.icon} />
			<p>{@render mark()}{@render who()}{#if answers}<small>{answers}</small>{/if}</p>
			<RelativeTime datetime={arrivedAt} />
		</div>
		{@render rest()}
	{/if}
</li>

<style>
	.whole { max-width: var(--column); }
	.whole, .open { display: grid; gap: var(--space-3); }
	.whole > :global(*), .acts .open > :global(*) { margin: 0; }
	.top { display: flex; align-items: flex-start; gap: var(--space-sm); line-height: 1.4; }
	.acts :global(.icon) { flex: none; color: var(--color-accent); }
	.top > :global(.icon) { margin-top: 1px; }
	.top p { flex: 1; min-width: 0; overflow-wrap: anywhere; }
	.top > :global(time), small { color: var(--color-secondary); font-size: var(--text-sm); }
	small { display: block; }
	:global(:is(.cards, .rich)) > .acts { --ground: var(--color-surface); max-width: none; padding: 20px 22px; }
	/* The icon stands where a post has its picture. A long name is cut, what they did never. */
	.row > :global(.icon) { justify-self: center; }
	.acts .row > .name { white-space: normal; }
	.name strong { display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
	.name span { font-size: var(--text-sm); font-weight: 400; }
	@media (max-width: 767px) {
		:global(:is(.cards, .rich)) > .acts { padding: 16px; }
		.row > :global(.icon) { grid-row: 1 / 3; }
	}
</style>
