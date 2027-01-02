<script lang="ts">
	import type { Row } from './types'
	import Faces from './Faces.svelte'
	import Icon from './Icon.svelte'

	// Below a post, on its page: who liked, reposted, quoted, bookmarked or mentioned it.
	let { rows }: { rows: Row[] } = $props()
	const WORDS = { like: ['like', 'likes'], repost: ['repost', 'reposts'], quote: ['quote', 'quotes'], bookmark: ['bookmark', 'bookmarks'], mention: ['mention', 'mentions'] } as const
	const ICONS = { like: 'like', repost: 'repost', quote: 'quote', bookmark: 'bookmark', mention: 'link' } as const
	const words = ({ kind, count }: Row) => WORDS[kind][count === 1 ? 0 : 1]
</script>

{#if rows.length}
	<section class="responders" aria-label="Interactions">
		{#each rows as row (row.kind)}
			<div class="row">
				<h2><Icon name={ICONS[row.kind]} /><span><b>{row.count}</b> {words(row)}</span></h2>
				<Faces people={row.people} count={row.count} />
			</div>
		{/each}
		{#if rows.some((r) => r.people.length)}
			<details>
				<summary>Show names</summary>
				{#each rows.filter((r) => r.people.length) as row (row.kind)}
					<h3>{row.count} {words(row)}</h3>
					<Faces people={row.people} count={row.count} names />
				{/each}
			</details>
		{/if}
	</section>
{/if}

<style>
	.responders { --ground: var(--color-surface); margin: var(--space-md) 0 var(--space-lg); padding: var(--space-xs) var(--space-md); border-radius: var(--radius-lg); background: var(--color-surface); }
	/* Few people stand beside the words, many below them over the whole width. */
	.row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 10px; padding: 12px 0; }
	.row + .row, details { border-top: 1px solid var(--color-border); }
	h2 { display: flex; align-items: center; gap: var(--space-sm); min-width: 7.5rem; margin: 0; color: var(--color-secondary); font-size: var(--text-md); font-weight: 400; }
	h2 b { color: var(--color-foreground); }
	h2 :global(.icon) { flex: none; }
	h3 { margin: var(--space-md) 0 0; font-size: var(--text-md); }
	summary { width: fit-content; line-height: 44px; color: var(--color-accent); font-size: var(--text-sm); text-decoration: underline; cursor: pointer; }
</style>
