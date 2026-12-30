<script lang="ts">
	import type { PageCardInfo } from './types'
	import { isWeb, linkText } from './link'

	// A page elsewhere: what a post answers (`reply`), the post's own page (`own`, whose title
	// the post already has), or one it links to (`link`). Every word is a stranger's: text only.
	// The host stands beside the name, since a page can claim any name. `mf` marks it as the
	// post's in-reply-to; then `url` is the post's replyAddress. The pictures have an address of
	// their own only once a post shows the card: until then the caller gives them.
	let { url, kind = 'reply', card = null, mf = false, authorSrc, pictureSrc }: { url: string; kind?: 'reply' | 'own' | 'link'; card?: PageCardInfo | null; mf?: boolean; authorSrc?: string | null; pictureSrc?: string | null } = $props()

	const at = (which: 'author' | 'picture') => (card?.id ? `/page-card/${encodeURIComponent(card.id)}/${which}.jpg` : null)
	const photo = $derived(card?.authorPhoto ? (authorSrc ?? at('author')) : null)
	const picture = $derived(card?.picture ? (pictureSrc ?? at('picture')) : null)
	// With the query: without it two pages of one site can read the same.
	const address = $derived(linkText(url) + (URL.parse(url)?.search ?? ''))
</script>

<div class={['page-card', kind === 'link' && 'whole', kind === 'own' && !card?.summary && 'only', mf && 'u-in-reply-to h-cite']}>
	<div class="said">
		{#if kind !== 'own'}<span class="label">{kind === 'link' ? 'Link' : 'In reply to'}</span>{/if}
		{#if card}
			<div class="who">
				{#if card.author?.name}
					<span class={['by', mf && 'p-author h-card']}>
						{#if photo}<img class={['avatar', 'grayscale', mf && 'u-photo']} src={photo} alt="" width="28" height="28" loading="lazy" />{/if}
						<strong class={mf ? 'p-name' : undefined}>{card.author.name}</strong>
						{#if mf && isWeb(card.author.url)}<a class="u-url" href={card.author.url} hidden>{card.author.name}</a>{/if}
					</span>
				{/if}
				<span class="site">{card.site}</span>
			</div>
			{#if kind === 'own'}
				{#if card.summary}<p class="summary own">{card.summary}</p>{/if}
			{:else}
				<!-- A note's text is not a title, so it does not look like one either. -->
				<a class={['headline', !card.title && 'note', mf && 'u-url', mf && (card.title || !card.summary ? 'p-name' : 'p-content')]} href={url} rel="nofollow noopener">{card.title ?? card.summary ?? address}</a>
				{#if card.title && card.summary}<p class="summary">{card.summary}</p>{/if}
			{/if}
		{:else}
			<a class={mf ? 'u-url p-name' : undefined} href={url} rel="nofollow noopener">{address}</a>
		{/if}
	</div>
	{#snippet image()}<img class="picture grayscale" src={picture} alt="" width="112" height="112" loading="lazy" />{/snippet}
	{#if picture && kind === 'own'}
		<a class="through" href={url} rel="nofollow noopener" aria-label="Open the page at {card?.site}">{@render image()}</a>
	{:else if picture}{@render image()}{/if}
</div>

<style>
	.page-card { display: flex; gap: var(--space-md); align-items: flex-start; padding: var(--space-md); background: var(--color-surface); }
	.said { flex: 1 1 0; min-width: 0; display: grid; gap: var(--space-sm); overflow-wrap: anywhere; }
	.who, .by { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-xs) var(--space-sm); }
	.who strong { font-weight: var(--font-heading-weight); }
	.site { color: var(--color-secondary); font-size: 0.8125rem; }
	/* Not `.title`: the lists style that as a post's own title. */
	.headline, .summary { max-width: 68ch; }
	.headline { color: var(--color-foreground); text-decoration: none; font-weight: var(--font-heading-weight); font-size: 1.0625rem; line-height: 1.25; }
	.headline.note { font-weight: 400; font-size: 0.9375rem; line-height: 1.5; }
	/* One link for the whole card, above the picture, whose filter would lift it over the link. */
	.whole { position: relative; }
	.whole .headline::after { content: ''; position: absolute; inset: 0; z-index: 1; }
	.headline:hover { color: var(--color-accent-text); }
	.summary { margin: 0; color: var(--color-secondary); font-size: 0.875rem; line-height: 1.5; }
	/* A picture and where it is from: no box around nothing. */
	.only { flex-direction: row-reverse; width: fit-content; max-width: 100%; align-items: center; }
	/* Nothing stands above it that it could be secondary to. */
	.summary.own { color: var(--color-foreground); }
	.through { flex: none; }
	.picture { flex: none; display: block; object-fit: cover; }
	@media (max-width: 767px) { .picture { width: 80px; height: 80px; } }
</style>
