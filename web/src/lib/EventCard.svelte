<script lang="ts">
	import type { Snippet } from 'svelte'
	import { forReader, tile, whenText, type EventInfo } from './events'

	// An event: what, when and where. Every word may be a stranger's: text only. `name`: its name is the post's own.
	let { event, title, href, site, name = false, children }: { event: EventInfo; title: string; href: string; site: string; name?: boolean; children?: Snippet } = $props()
	const on = $derived(tile(event.start))
	// Only the browser knows the reader's clock.
	let mine = $state<string | null>(null)
	$effect(() => void (mine = forReader(event)))
</script>

<div class="event">
	<a {href} rel={href.startsWith('/') ? undefined : 'nofollow noopener'}>
		<span class="day" aria-hidden="true"><span>{on.month}</span><b>{on.day}</b></span>
		<span class="said">
			<strong class={name ? 'p-name' : undefined}>{title}</strong>
			<time datetime={event.start}><span class="visually-hidden">{on.day} {on.month}, </span>{whenText(event)}</time>
			{#if mine}<small>For you: {mine}</small>{/if}
			<small>{[event.place, site].filter(Boolean).join(' · ')}</small>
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
	small { color: var(--color-secondary); font-size: var(--text-sm); }
</style>
