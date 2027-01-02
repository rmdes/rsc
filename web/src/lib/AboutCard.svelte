<script lang="ts">
	import type { TimelineEntry } from './types'
	import { page } from '$app/state'
	import { broken } from './broken'
	import { linkCard } from './excerpt'
	import { isWeb, linkText } from './link'
	import { ACT_CLASS } from './kinds'
	import EventCard from './EventCard.svelte'
	import LinkCard from './LinkCard.svelte'

	// What a like, repost, bookmark, quote or reply is about: a post that RSC has, always as it is now, or a page
	// elsewhere, which has a link card. Every word may be a stranger's: text only. A repost is shown large.
	// `mf`: in the microformats of the post. `brief` and `bare`: as for LinkCard.svelte. `yours`: that post is the reader's own.
	let { post, mf = false, brief = false, bare = false, removable = false, yours = false }: { post: TimelineEntry; mf?: boolean; brief?: boolean; bare?: boolean; removable?: boolean; yours?: boolean } = $props()
	const act = $derived(post.act)
	const item = $derived(act?.item ?? null)
	const small = $derived(brief || act?.does !== 'repost')
	const named = $derived(item?.picture && /^(https:\/\/|\/(?!\/))/.test(item.picture) ? item.picture : null)
	let failed = $state<string | null>(null)
	const picture = $derived(named !== failed ? named : null)
	const card = $derived(linkCard(post, page.data?.me)) // null also for a reader who wants none
	const event = $derived(item ? item.event : card?.event)
	const title = $derived(item ? item.title ?? item.text : card?.title)
</script>

{#if act?.gone}
	<p class="gone">a post that is no longer here</p>
{:else if act && isWeb(act.url)}
	{#if mf && act.answer}<data class="p-rsvp" value={act.answer} hidden></data>{/if}
	<div class={['about', mf && `${ACT_CLASS[act.does]} h-cite`]}>
		{#if mf}<a class="u-url p-name" href={act.url} hidden>{title || linkText(act.url)}</a>{/if}
		{#if yours}<span class="visually-hidden">Your post: </span>{/if}
		{#if event}
			<EventCard {event} title={title || linkText(act.url)} href={item ? `/post/${encodeURIComponent(item.id)}` : act.url} site={new URL(act.url).hostname.replace(/^www\./, '')} />
		{:else if item}
			<a class={['card', small && 'small']} href="/post/{encodeURIComponent(item.id)}">
				{#if picture}<img src={picture} alt="" loading="lazy" referrerpolicy="no-referrer" {@attach broken(() => (failed = picture))} />{/if}
				<span class="said">
					<span class="who">{yours ? 'You' : item.author}</span>
					{#if item.title}<strong>{item.title}</strong>{/if}
					{#if item.text && (!item.title || !small)}<span class="text">{item.text}</span>{/if}
				</span>
			</a>
		{:else if card}
			<LinkCard {post} {removable} {bare} brief={small} />
		{:else}
			<a class="address" href={act.url} rel="nofollow noopener">{linkText(act.url)}</a>
		{/if}
	</div>
{/if}

<style>
	.card { display: block; overflow: hidden; border-radius: var(--radius); background: var(--color-surface); color: var(--color-foreground); text-decoration: none; overflow-wrap: anywhere; }
	.card:hover :is(strong, .text) { color: var(--color-accent); }
	.card img { display: block; width: 100%; aspect-ratio: 1.91; object-fit: cover; background: var(--color-muted); }
	.said { display: grid; gap: 2px; padding: 12px var(--space-md) 14px; }
	.who { color: var(--color-secondary); font-size: var(--text-sm); }
	strong { line-height: 1.3; }
	.text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; overflow: hidden; }
	.small { display: flex; }
	.small img { flex: none; width: 96px; min-height: 78px; aspect-ratio: auto; }
	.small .said { flex: 1; align-self: center; min-width: 0; }
	.small .text { -webkit-line-clamp: 2; line-clamp: 2; }
	:global(:is(.cards, .rich)) .card { background: var(--color-background); }
	.gone { color: var(--color-secondary); font-style: italic; }
	.address { display: inline-flex; align-items: center; min-height: 44px; overflow-wrap: anywhere; }
</style>
