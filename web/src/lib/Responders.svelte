<script lang="ts">
	import type { Row, Somebody } from './types'
	import Avatar from './Avatar.svelte'
	import Icon from './Icon.svelte'
	import { isWeb } from './link'
	import { SOURCE_NAMES } from './SourceIcon.svelte'

	// Below a post, on its page: who liked, reposted, quoted, bookmarked or mentioned it. Names and addresses are strangers': text only.
	let { rows }: { rows: Row[] } = $props()
	const SHOWN = 20
	const WORDS = { like: ['like', 'likes'], repost: ['repost', 'reposts'], quote: ['quote', 'quotes'], bookmark: ['bookmark', 'bookmarks'], mention: ['mention', 'mentions'] } as const
	const ICONS = { like: 'like', repost: 'repost', quote: 'quote', bookmark: 'bookmark', mention: 'link' } as const
	const words = ({ kind, count }: Row) => WORDS[kind][count === 1 ? 0 : 1]
	const placeOf = (p: Somebody) => [p.handle ?? p.site, p.from === 'mastodon' || p.from === 'bluesky' ? `on ${SOURCE_NAMES[p.from]}` : null].filter(Boolean).join(' ')
	// A path here, or an address elsewhere.
	const href = (p: Somebody) => (p.url?.startsWith('/') || isWeb(p.url) ? p.url : null)
	const rel = (p: Somebody) => (p.url?.startsWith('/') ? undefined : 'nofollow noopener')
	const authorOf = (p: Somebody) => ({ id: '', handle: '', displayName: p.name, kind: 'remote' as const, person: { name: p.name, handle: null, site: '', picture: p.picture, profile: null } })
</script>

{#snippet face(p: Somebody)}<Avatar author={authorOf(p)} source={p.from ?? undefined} />{/snippet}
{#snippet more(n: number)}{#if n > 0}<li class="more">and {n} more</li>{/if}{/snippet}

{#if rows.length}
	<section class="responders" aria-label="Interactions">
		{#each rows as row (row.kind)}
			{@const shown = row.people.slice(0, SHOWN)}
			<div class="row">
				<h2><Icon name={ICONS[row.kind]} /><span><b>{row.count}</b> {words(row)}</span></h2>
				{#if shown.length}
					<ul>
						{#each shown as p, i (i)}
							{@const label = `${p.name}${placeOf(p) ? `, ${placeOf(p)}` : ''}`}
							<li class:apart={i > 0 && shown[i - 1].from !== p.from}>
								{#if href(p)}<a href={href(p)} rel={rel(p)} title={label} aria-label={label}>{@render face(p)}</a>{:else}<span title={label}>{@render face(p)}<span class="visually-hidden">{label}</span></span>{/if}
							</li>
						{/each}
						{@render more(row.count - shown.length)}
					</ul>
				{/if}
			</div>
		{/each}
		{#if rows.some((r) => r.people.length)}
			<details>
				<summary>Show names</summary>
				{#each rows.filter((r) => r.people.length) as row (row.kind)}
					<h3>{row.count} {words(row)}</h3>
					<ul class="names">
						{#each row.people as p, i (i)}
							<li>{@render face(p)}<span>{#if href(p)}<a href={href(p)} rel={rel(p)}>{p.name}</a>{:else}<strong>{p.name}</strong>{/if}{#if placeOf(p)}<small>{placeOf(p)}</small>{/if}</span></li>
						{/each}
						{@render more(row.count - row.people.length)}
					</ul>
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
	ul { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; margin: 0; padding: 0; list-style: none; }
	.apart { margin-left: 8px; }
	.row a, .row li > span { display: grid; border-radius: 50%; }
	ul :global(.avatar) { display: grid; width: 36px; height: 36px; font-size: var(--text-sm); }
	.more { color: var(--color-secondary); font-size: var(--text-sm); }
	summary { width: fit-content; line-height: 44px; color: var(--color-accent); font-size: var(--text-sm); text-decoration: underline; cursor: pointer; }
	.names { display: grid; gap: 0; padding-bottom: var(--space-sm); }
	.names li { display: flex; align-items: center; gap: 14px; min-height: 52px; min-width: 0; overflow-wrap: anywhere; }
	.names li > span:last-child { min-width: 0; line-height: 1.3; }
	.names a { color: inherit; font-weight: 700; text-decoration: none; }
	.names a:hover { text-decoration: underline; }
	small { display: block; color: var(--color-secondary); font-size: var(--text-sm); }
</style>
