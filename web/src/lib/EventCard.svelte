<script lang="ts">
	import type { Snippet } from 'svelte'
	import { forReader, tile, whenText, type EventInfo } from './events'

	// An event: what, when and where. Every word may be a stranger's: text only. `mf`: with the marks of an h-event, for other sites.
	let { event, title, href, site, mf = false, children }: { event: EventInfo; title: string; href: string; site: string; mf?: boolean; children?: Snippet } = $props()
	const on = $derived(tile(event.start))
	// Only the browser knows the reader's clock.
	let mine = $state<string | null>(null)
	$effect(() => void (mine = forReader(event)))
</script>

{#if event.cancelled}<p class="cancelled">This event is cancelled.</p>{/if}
<div class={['event', event.cancelled && 'off', mf && 'h-event']}>
	{#if mf && event.cancelled}<data class="p-status" value="CANCELLED" hidden></data>{/if}
	{#if mf && event.end}<data class="dt-end" value={event.end} hidden></data>{/if}
	<a class={mf ? 'u-url' : undefined} {href} rel={href.startsWith('/') ? undefined : 'nofollow noopener'}>
		<span class="day" aria-hidden="true"><span>{on.month}</span><b>{on.day}</b></span>
		<span class="said">
			<strong class={mf ? 'p-name' : undefined}>{title}</strong>
			<time class={mf ? 'dt-start' : undefined} datetime={event.start}><span class="visually-hidden">{on.day} {on.month}, </span>{whenText(event)}</time>
			{#if mine && !event.cancelled}<small>For you: {mine}</small>{/if}
			{#if event.place || site}<small>{#if event.place}<span class={['place', mf && 'p-location']}>{event.place}</span>{/if}{event.place && site ? ' · ' : ''}{site}</small>{/if}
		</span>
	</a>
	{@render children?.()}
</div>

<style>
	.event { overflow: hidden; border-radius: var(--radius); background: var(--color-surface); color: var(--color-foreground); overflow-wrap: anywhere; }
	:global(:is(.cards, .rich)) .event { background: var(--color-background); }
	a { display: flex; align-items: flex-start; gap: 14px; padding: 14px var(--space-md); color: inherit; text-decoration: none; }
	a:hover strong { color: var(--color-accent); }
	.day { display: grid; flex: none; width: 58px; padding: 7px 0 8px; border-radius: var(--radius-sm); background: var(--color-background); line-height: 1.1; text-align: center; }
	:global(:is(.cards, .rich)) .day { background: var(--color-surface); }
	.day span { color: var(--color-accent); font-size: var(--text-sm); font-weight: 700; }
	.day b { font-size: var(--text-xl); }
	.said { display: grid; gap: 3px; min-width: 0; }
	strong { line-height: 1.3; }
	/* In New on a phone, as in PageCard. */
	@media (max-width: 767px) {
		:global(.answered) a { padding-block: 10px var(--space-sm); }
		:global(.answered) strong { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
		:global(.answered) time { font-size: var(--text-sm); }
	}
	.cancelled { margin: var(--space-md) 0 var(--space-sm); padding: 14px var(--space-md); border-radius: var(--radius); background: var(--color-wash); color: var(--color-foreground); font-weight: 700; }
	.off :is(time, .place) { color: var(--color-secondary); text-decoration: line-through; }
	small { color: var(--color-secondary); font-size: var(--text-sm); }
</style>
