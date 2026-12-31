<script lang="ts">
	import type { TimelineEntry } from './types'
	import { enhance } from '$app/forms'
	import { page } from '$app/state'
	import { confirmSubmit, reloadAfter } from './confirm'
	import { broken } from './broken'
	import { cardPicture, linkCard } from './excerpt'

	// The page a post points to, as that page describes itself (OpenGraph). Whether the member
	// wants these is asked here, so that the page, live updates and opened threads all obey. The
	// author did not write this: no microformats, and every word is a stranger's: text only.
	// The picture loads from its own site, like those inside posts. `removable`: only where
	// ?/removeCard exists. `brief`: one row, in cards. `bare`: its picture is shown already.
	let { post, removable = false, brief = false, bare = false }: { post: TimelineEntry; removable?: boolean; brief?: boolean; bare?: boolean } = $props()

	const me = $derived(page.data?.me)
	const card = $derived(linkCard(post, me))
	const DOES = { reply: 'In reply to', repost: 'Reposted', like: 'Liked', bookmark: 'Bookmarked' }
	const wordless = $derived(card !== null && !card.title && !card.summary)
	let failed = $state<string | null>(null) // the address of a picture that did not load
	const named = $derived(cardPicture(card))
	const picture = $derived(!bare && named !== failed ? named : null)
</script>

{#if card && (picture || !wordless)}
	{#if card.does}<p class="does">{DOES[card.does]}</p>{/if}
	<a class={['link-card', card.whole && 'whole', wordless && 'wordless', brief && 'brief']} href={card.url} rel="nofollow noopener" aria-label={wordless ? `Open the page at ${card.site}` : undefined}>
		{#if picture}<img src={picture} alt="" loading="lazy" referrerpolicy="no-referrer" {@attach broken(() => (failed = picture))} />{/if}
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
	.does { color: var(--color-secondary); font-size: var(--text-sm); }
	.link-card { display: block; overflow: hidden; border-radius: var(--radius); background: var(--color-surface); color: var(--color-foreground); text-decoration: none; overflow-wrap: anywhere; }
	.link-card:hover strong, .link-card:hover .alone { color: var(--color-accent); }
	/* The form nearly every site draws its picture for; its place is kept while it loads. */
	img { display: block; width: 100%; aspect-ratio: 1.91; object-fit: cover; object-position: 50% 25%; background: var(--color-muted); }
	.said { display: grid; gap: 2px; padding: 12px var(--space-md) 14px; }
	.site { color: var(--color-secondary); font-size: var(--text-sm); }
	strong { line-height: 1.3; }
	.summary { color: var(--color-secondary); font-size: var(--text-sm); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
	.alone { color: var(--color-foreground); }
	/* A square or upright picture, such as a podcast's: beside the words, whole. */
	.whole { display: flex; align-items: center; }
	.whole img { flex: none; width: 200px; aspect-ratio: 1; }
	.whole .said { flex: 1; min-width: 0; }
	.whole.wordless { width: fit-content; max-width: 100%; }
	.whole.wordless img { width: min(420px, 100%); }
	@media (max-width: 479px) { .whole:not(.wordless) img { width: 128px; } }
	.brief { display: flex; align-items: stretch; background: var(--color-background); }
	.brief:not(.wordless) img { flex: none; width: 96px; min-height: 78px; aspect-ratio: auto; }
	.brief .said { flex: 1; align-self: center; min-width: 0; }
	.brief .summary:not(.alone) { display: none; }
</style>
