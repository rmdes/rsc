<script lang="ts">
	import type { TimelineEntry } from './types'
	import { isWeb } from './link'
	import { placeOf } from './networks.ts'

	// Where else the post is. `mf`: where the post carries microformats, these are its syndication links.
	let { post, mf = false }: { post: TimelineEntry; mf?: boolean } = $props()
	const copies = $derived(post.copies?.filter((c) => isWeb(c.url)) ?? [])
</script>

{#if copies.length}
	<p class="also">Also on {#each copies as c, i (c.network)}{i ? (i === copies.length - 1 ? ' and ' : ', ') : ''}<a class={[mf && 'u-syndication']} href={c.url} rel="nofollow noopener">{placeOf(c)}</a>{/each}</p>
{/if}

<style>
	.also { margin: var(--space-3) 0 0; color: var(--color-secondary); font-size: var(--text-xs); }
	/* 44px to hit, in a line that stays small. */
	a { padding-block: 13px; color: var(--color-accent); text-underline-offset: 3px; }
	a:hover { color: var(--color-accent-hover); }
</style>
