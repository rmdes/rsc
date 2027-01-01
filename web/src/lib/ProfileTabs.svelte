<script lang="ts">
	// What there is of a member, each with its number. Channels only for themselves.
	let { handle, stats, on, hasChannels = false }: { handle: string; stats: { posts: number; following: number; feeds: number }; on: 'posts' | 'following' | 'feeds' | 'channels'; hasChannels?: boolean } = $props()
	const at = $derived(`/u/${encodeURIComponent(handle)}`)
	const tabs = $derived([['posts', 'Posts', '', stats.posts], ['following', 'Following', '/following', stats.following], ['feeds', 'Feeds', '/feeds', stats.feeds], ...(hasChannels ? [['channels', 'Channels', '/channels', null]] : [])] as [string, string, string, number | null][])
</script>

<nav aria-label="About @{handle}">
	{#each tabs as [id, name, path, n] (id)}
		<a href={at + path} aria-current={id === on ? 'page' : undefined} data-sveltekit-noscroll>{name}{#if n !== null}{' '}<b>{n}</b>{/if}</a>
	{/each}
</nav>

<style>
	nav { display: flex; gap: 2px; margin: var(--space-md) calc(-1 * var(--space-md)) var(--space-md); padding: 0 var(--space-md); overflow-x: auto; white-space: nowrap; scrollbar-width: none; border-bottom: 1px solid var(--color-border); }
	a { display: inline-flex; flex: none; align-items: center; gap: 6px; min-height: 44px; padding: 0 10px; border-bottom: 3px solid transparent; color: var(--color-secondary); text-decoration: none; }
	a[aria-current='page'] { border-color: var(--color-accent); color: var(--color-foreground); font-weight: 700; }
	b { font-size: var(--text-sm); }
</style>
