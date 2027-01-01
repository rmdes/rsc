<script lang="ts">
	import { plaintext } from '@rsc/render/src/plaintext.ts'
	import type { Draft } from './drafts.ts'
	import Icon from './Icon.svelte'
	import { linkText } from './link'
	import { POST_TYPES } from './post-types.ts'
	import RelativeTime from './RelativeTime.svelte'

	// Everything that did not go out, newest first. It is on this device only. leave: a link here leads away.
	let { list, open, remove, leave }: { list: Draft[]; open: (d: Draft) => void; remove: (d: Draft) => void; leave?: () => void } = $props()
	const name = (d: Draft) => d.title.trim() || plaintext(d.content).slice(0, 120) || d.about.words || (d.about.url ? linkText(d.about.url) : 'Without words')
	// Safari deletes what a site keeps after a week without a visit; an installed app is spared.
	let safari = $state(false)
	$effect(() => void (safari = 'standalone' in navigator && !(navigator as { standalone?: boolean }).standalone && navigator.maxTouchPoints > 0))
</script>

<ul>
	{#each list as d (d.id)}
		<li>
			<button type="button" class="open" onclick={() => open(d)}>
				<Icon name={POST_TYPES[d.type].icon} />
				<span class="what">
					<span class="type">{POST_TYPES[d.type].label} · <RelativeTime datetime={new Date(d.written).toISOString()} /></span>
					<strong>{name(d)}</strong>
					{#if d.state === 'refused'}<span class="wrong">Couldn't be sent: {d.why}</span>
					{:else if d.why}<span class="state">{d.why}</span>
					{:else if d.state === 'waiting'}<span class="state">Waiting for a connection</span>{/if}
				</span>
			</button>
			<button type="button" class="out" aria-label="Delete draft: {name(d)}" onclick={() => confirm('Delete this draft?') && remove(d)}>Delete</button>
			{#if d.link}<a href={d.link} onclick={leave}>Look at it</a>{/if}
		</li>
	{/each}
</ul>
<p>Drafts are only on this device.{#if safari}{' '}Safari may delete these after a week without a visit. In the installed app they stay.{/if}</p>

<style>
	ul { list-style: none; margin: 0; padding: 0; }
	li { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: var(--space-sm); align-items: start; border-bottom: 1px solid var(--color-border); }
	button { min-height: 44px; border: 0; background: none; font-size: var(--text-sm); }
	button:is(:hover, :active) { background: none; }
	.open { display: flex; align-items: flex-start; justify-content: flex-start; gap: var(--space-3); min-width: 0; padding: 12px 0; color: var(--color-foreground); font-weight: 400; text-align: left; }
	.open:hover strong { color: var(--color-accent); }
	.open :global(svg) { flex: none; margin-top: 1px; color: var(--color-secondary); }
	.what { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
	.type, .state { color: var(--color-secondary); }
	strong { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: var(--text-md); }
	.wrong { color: var(--color-destructive); }
	.out { justify-content: flex-end; min-width: 44px; padding: 0; color: var(--color-destructive); font-weight: 400; }
	a { grid-column: 1; justify-self: start; align-content: center; min-height: 44px; margin-top: -12px; margin-left: calc(20px + var(--space-3)); font-size: var(--text-sm); }
	p { margin: 0; color: var(--color-secondary); font-size: var(--text-sm); }
</style>
