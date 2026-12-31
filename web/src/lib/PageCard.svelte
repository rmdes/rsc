<script lang="ts">
	import type { PageCardInfo } from './types'
	import { isWeb, linkText } from './link'

	// What a post answers, when that is a page elsewhere. Every word is a stranger's: text only.
	// The host stands beside the name, since a page can claim any name. `mf` marks it as the
	// post's in-reply-to (`said`: something above it says so already; `answers`: false for what is liked, reposted, bookmarked or quoted); then `url` is the post's replyAddress. The pictures have an address of
	// their own only once a post shows the card: until then the caller gives them.
	let { url, card = null, mf = false, said = false, answers = true, authorSrc, pictureSrc }: { url: string; card?: PageCardInfo | null; mf?: boolean; said?: boolean; answers?: boolean; authorSrc?: string | null; pictureSrc?: string | null } = $props()

	const at = (which: 'author' | 'picture') => (card?.id ? `/page-card/${encodeURIComponent(card.id)}/${which}.jpg` : null)
	const photo = $derived(card?.authorPhoto ? (authorSrc ?? at('author')) : null)
	const picture = $derived(card?.picture ? (pictureSrc ?? at('picture')) : null)
	// With the query: without it two pages of one site can read the same.
	const address = $derived(linkText(url) + (URL.parse(url)?.search ?? ''))
</script>

<div class={['page-card', mf && 'u-in-reply-to h-cite']}>
	<div class="said">
		{#if answers}<span class={['label', said && 'visually-hidden']}>In reply to</span>{/if}
		{#if card}
			<div class="who">
				{#if card.author?.name}
					<span class={['by', mf && 'p-author h-card']}>
						{#if photo}<img class={['avatar', mf && 'u-photo']} src={photo} alt="" width="28" height="28" loading="lazy" />{/if}
						<strong class={mf ? 'p-name' : undefined}>{card.author.name}</strong>
						{#if mf && isWeb(card.author.url)}<a class="u-url" href={card.author.url} hidden>{card.author.name}</a>{/if}
					</span>
				{/if}
				<span class="site">{card.site}</span>
			</div>
			<!-- A note's text is not a title, so it does not look like one either. -->
			<a class={['headline', !card.title && 'note', mf && 'u-url', mf && (card.title || !card.summary ? 'p-name' : 'p-content')]} href={url} rel="nofollow noopener">{card.title ?? card.summary ?? address}</a>
			{#if card.title && card.summary}<p class="summary">{card.summary}</p>{/if}
		{:else}
			<a class={mf ? 'u-url p-name' : undefined} href={url} rel="nofollow noopener">{address}</a>
		{/if}
	</div>
	{#if picture}<img class="picture" src={picture} alt="" width="112" height="112" loading="lazy" />{/if}
</div>

<style>
	.page-card { display: flex; gap: var(--space-md); align-items: flex-start; padding: 12px var(--space-md); border-radius: var(--radius); background: var(--color-surface); }
	:global(:is(.cards, .rich)) .page-card { background: var(--color-background); }
	.said { flex: 1 1 0; min-width: 0; display: grid; gap: 4px; overflow-wrap: anywhere; }
	.who, .by { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-xs) var(--space-sm); }
	.who strong { font-weight: 700; }
	.site { color: var(--color-secondary); font-size: var(--text-xs); }
	/* Not `.title`: the lists style that as a post's own title. */
	.headline, .summary { max-width: 68ch; }
	.headline { color: var(--color-foreground); text-decoration: none; font-weight: 700; font-size: var(--text-lg); line-height: 1.25; }
	.headline.note { font-weight: 400; font-size: var(--text-sm); line-height: 1.5; }
	.headline:hover { color: var(--color-accent); }
	.summary { margin: 0; color: var(--color-secondary); font-size: var(--text-sm); line-height: 1.5; }
	.picture { flex: none; display: block; border-radius: var(--radius-sm); object-fit: cover; }
	@media (max-width: 767px) { .picture { width: 80px; height: 80px; } }
	/* In New on a phone: one row, so that the field for words and the button stay in sight. */
	@media (max-width: 767px) {
		:global(.answered) .page-card { align-items: center; }
		:global(.answered) .picture { order: -1; width: 64px; height: 64px; }
		:global(.answered) :is(.by, .summary) { display: none; }
		:global(.answered) .headline { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: var(--text-md); }
	}
</style>
