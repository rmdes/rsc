<script lang="ts">
	import type { TimelineEntry } from './types'
	import { enhance } from '$app/forms'
	import { page } from '$app/state'
	import { confirmSubmit, reloadAfter } from './confirm'
	import { isWeb } from './link'
	import { answeredPage } from './wedge'

	// The page a post points to, as that page describes itself (OpenGraph). Whether the member
	// wants these is asked here, so that the page, live updates and opened threads all obey. The
	// author did not write this: no microformats, and every word is a stranger's: text only.
	// The picture loads from its own site, like those inside posts. `removable`: only where
	// ?/removeCard exists.
	let { post, removable = false }: { post: TimelineEntry; removable?: boolean } = $props()

	const me = $derived(page.data?.me)
	const card = $derived(post.linkCard && isWeb(post.linkCard.url) && !answeredPage(post) && me?.linkCards !== false ? post.linkCard : null)
	const DOES = { reply: 'In reply to', repost: 'Reposted', like: 'Liked', bookmark: 'Bookmarked' }
	const wordless = $derived(card !== null && !card.title && !card.summary)
	let failed = $state<string | null>(null) // the address of a picture that did not load
	const picture = $derived(card?.picture?.startsWith('https://') && card.picture !== failed ? card.picture : null)
	// Before hydration nobody listens for a failure.
	const check = (img: HTMLImageElement): void => { if (img.complete && img.naturalWidth === 0) failed = img.getAttribute('src') }
</script>

{#if card && (picture || !wordless)}
	{#if card.does}<p class="does">{DOES[card.does]}</p>{/if}
	<a class={['link-card', card.whole && 'whole', wordless && 'wordless']} href={card.url} rel="nofollow noopener" aria-label={wordless ? `Open the page at ${card.site}` : undefined}>
		{#if picture}<img src={picture} alt="" loading="lazy" referrerpolicy="no-referrer" onerror={() => (failed = picture)} {@attach check} />{/if}
		{#if !wordless}
			<span class="said">
				<span class="site">{card.site}</span>
				{#if card.title}<strong>{card.title}</strong>{/if}
				{#if card.summary}<span class={['summary', !card.title && 'alone']}>{card.summary}</span>{/if}
			</span>
		{/if}
	</a>
	{#if removable && post.source === 'local' && me?.user.id === post.author.id}
		<form method="POST" action="?/removeCard" use:enhance={confirmSubmit('Remove the card from this post? It stays away, also after an edit.', reloadAfter)}>
			<input type="hidden" name="id" value={post.id} />
			<button class="danger-link" type="submit">Remove card</button>
		</form>
	{:else if removable && me?.isAdmin}
		<a class="danger-link" href="/admin/items/{encodeURIComponent(post.id)}">Remove card</a>
	{/if}
{/if}

<style>
	.does { margin: 0 0 var(--space-sm); color: var(--color-secondary); font-size: 0.6875rem; font-weight: var(--font-heading-weight); letter-spacing: 0.1em; text-transform: uppercase; }
	.link-card { display: block; max-width: 68ch; border: 1px solid var(--color-border); color: var(--color-foreground); text-decoration: none; overflow-wrap: anywhere; }
	.link-card:hover strong, .link-card:hover .alone { color: var(--color-accent-text); }
	/* The form nearly every site draws its picture for; its place is kept while it loads. */
	img { display: block; width: 100%; aspect-ratio: 1.91; object-fit: cover; object-position: 50% 25%; background: var(--color-surface); }
	.said { display: grid; gap: var(--space-xs); padding: 12px var(--space-md) 14px; }
	.site { color: var(--color-secondary); font-size: 0.8125rem; }
	strong { font-weight: var(--font-heading-weight); font-size: 1.0625rem; line-height: 1.25; }
	.summary { color: var(--color-secondary); font-size: 0.875rem; line-height: 1.5; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
	.alone { color: var(--color-foreground); }
	/* A square or upright picture, such as a podcast's: beside the words, whole. */
	.whole { display: flex; align-items: center; width: fit-content; max-width: 100%; }
	.whole img { flex: none; width: 200px; aspect-ratio: 1; }
	.whole .said { flex: 1; min-width: 0; }
	.whole.wordless img { width: min(420px, 100%); }
	@media (max-width: 479px) { .whole:not(.wordless) img { width: 128px; } }
</style>
