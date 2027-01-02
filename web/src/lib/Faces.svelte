<script lang="ts">
	import type { Somebody } from './types'
	import Avatar from './Avatar.svelte'
	import { isWeb } from './link'
	import { SOURCE_NAMES } from './SourceIcon.svelte'

	// People who did the same with a post: as pictures, or with `names` as a list. Names and addresses are strangers': text only.
	// `count`: can be more than `people`, as a network may only count them.
	let { people, count, names = false }: { people: Somebody[]; count: number; names?: boolean } = $props()
	const SHOWN = 20
	const shown = $derived(names ? people : people.slice(0, SHOWN))
	const placeOf = (p: Somebody) => [p.handle ?? p.site, p.from === 'mastodon' || p.from === 'bluesky' ? `on ${SOURCE_NAMES[p.from]}` : null].filter(Boolean).join(' ')
	// A path here, or an address elsewhere.
	const href = (p: Somebody) => (p.url?.startsWith('/') || isWeb(p.url) ? p.url : null)
	const rel = (p: Somebody) => (p.url?.startsWith('/') ? undefined : 'nofollow noopener')
	const authorOf = (p: Somebody) => ({ id: '', handle: '', displayName: p.name, kind: 'remote' as const, person: { name: p.name, handle: null, site: '', picture: p.picture, profile: null } })
</script>

{#snippet face(p: Somebody)}<Avatar author={authorOf(p)} source={p.from ?? undefined} />{/snippet}

{#if shown.length}
	<ul class={names ? 'names' : 'faces'}>
		{#each shown as p, i (i)}
			{#if names}
				<li>{@render face(p)}<span>{#if href(p)}<a href={href(p)} rel={rel(p)}>{p.name}</a>{:else}<strong>{p.name}</strong>{/if}{#if placeOf(p)}<small>{placeOf(p)}</small>{/if}</span></li>
			{:else}
				{@const label = `${p.name}${placeOf(p) ? `, ${placeOf(p)}` : ''}`}
				<li class:apart={i > 0 && shown[i - 1].from !== p.from}>
					{#if href(p)}<a href={href(p)} rel={rel(p)} title={label} aria-label={label}>{@render face(p)}</a>{:else}<span title={label}>{@render face(p)}<span class="visually-hidden">{label}</span></span>{/if}
				</li>
			{/if}
		{/each}
		{#if count > shown.length}<li class="more">and {count - shown.length} more</li>{/if}
	</ul>
{/if}

<style>
	ul { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; margin: 0; padding: 0; list-style: none; }
	.apart { margin-left: 8px; }
	.faces a, .faces li > span { display: grid; border-radius: 50%; text-decoration: none; }
	ul :global(.avatar) { display: grid; width: 36px; height: 36px; font-size: var(--text-sm); }
	.more { color: var(--color-secondary); font-size: var(--text-sm); }
	.names { display: grid; gap: 0; padding-bottom: var(--space-sm); }
	.names li { display: flex; align-items: center; gap: 14px; min-height: 52px; min-width: 0; overflow-wrap: anywhere; }
	.names li > span:last-child { min-width: 0; line-height: 1.3; }
	.names a { color: inherit; font-weight: 700; text-decoration: none; }
	.names a:hover { text-decoration: underline; }
	small { display: block; color: var(--color-secondary); font-size: var(--text-sm); }
</style>
