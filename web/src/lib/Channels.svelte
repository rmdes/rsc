<script lang="ts">
	import { enhance } from '$app/forms'
	import { channelHref, shownCount, type Channel } from './channels'

	// The row of a member's channels above Following. chosen: null for all of them. asOf: up to when this page is complete.
	let { channels, all, chosen, asOf, manage }: { channels: Channel[]; all: number; chosen: string | null; asOf: string | null; manage: string } = $props()
	const unread = $derived(chosen ? (channels.find((c) => c.id === chosen)?.unread ?? 0) : all)
</script>

{#snippet tab(id: string | null, name: string, count: number)}
	<a href={channelHref(id)} aria-current={id === chosen ? 'page' : undefined} data-sveltekit-noscroll
		><span class="name">{name}</span>{#if count}{' '}<b>{shownCount(count)}<span class="visually-hidden"> unread</span></b>{/if}</a>
{/snippet}

<nav class="channels" aria-label="Channels">
	{@render tab(null, 'All', all)}
	{#each channels as c (c.id)}{@render tab(c.id, c.name, c.unread)}{/each}
	<a class="edit" href={manage}>Edit<span class="visually-hidden"> channels</span></a>
</nav>
{#if unread && asOf}
	<form method="POST" action="{channelHref(chosen)}&/read" class="unread" use:enhance>
		<span>{shownCount(unread)} unread</span>
		<input type="hidden" name="channel" value={chosen ?? 'all'} />
		<input type="hidden" name="asOf" value={asOf} />
		<button>Mark all as read</button>
	</form>
{/if}

<style>
	.channels { position: relative; display: flex; gap: 4px; margin: 0 calc(-1 * var(--space-md)) var(--space-sm); padding: 4px var(--space-md); overflow-x: auto; white-space: nowrap; scrollbar-width: none; }
	a { display: inline-flex; flex: none; align-items: center; gap: 6px; min-height: 44px; padding: 0 13px; border-radius: var(--radius-pill); color: var(--color-secondary); text-decoration: none; }
	a[aria-current='page'] { background: var(--color-surface); color: var(--color-foreground); font-weight: 700; }
	.name { max-width: 14rem; overflow: hidden; text-overflow: ellipsis; }
	b { color: var(--color-accent); font-size: var(--text-sm); }
	.edit { font-size: var(--text-sm); text-decoration: underline; }
	.unread { display: flex; align-items: center; justify-content: space-between; max-width: var(--column); margin: 0; color: var(--color-secondary); font-size: var(--text-sm); }
	.unread button { min-height: 44px; padding: 0; border: 0; background: none; color: var(--color-accent); font-size: inherit; }
</style>
