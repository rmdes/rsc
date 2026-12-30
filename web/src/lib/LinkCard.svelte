<script lang="ts">
	import type { TimelineEntry } from './types'
	import { enhance } from '$app/forms'
	import { page } from '$app/state'
	import { confirmSubmit, reloadAfter } from './confirm'
	import { isWeb } from './link'
	import { answeredPage } from './wedge'
	import PageCard from './PageCard.svelte'

	// The page a post points to, below its text. Whether the member wants these is asked here,
	// so that the page, live updates and opened threads all obey. RSC read that page, the
	// author did not write this: no microformats. `removable`: only where ?/removeCard exists.
	let { post, removable = false }: { post: TimelineEntry; removable?: boolean } = $props()

	const me = $derived(page.data?.me)
	const card = $derived(post.linkCard && isWeb(post.linkCard.url) && !answeredPage(post) && me?.linkCards !== false ? post.linkCard : null)
</script>

{#if card}
	<PageCard
		kind={card.kind}
		url={card.url}
		card={{ ...card, id: null, author: null, authorPhoto: false, picture: card.picture !== null }}
		pictureSrc={card.picture && `/link-card/${encodeURIComponent(post.id)}/picture.jpg?v=${encodeURIComponent(card.picture)}`}
	/>
	{#if removable && post.source === 'local' && me?.user.id === post.author.id}
		<form method="POST" action="?/removeCard" use:enhance={confirmSubmit('Remove the card from this post? It stays away, also after an edit.', reloadAfter)}>
			<input type="hidden" name="id" value={post.id} />
			<button class="danger-link" type="submit">Remove card</button>
		</form>
	{:else if removable && me?.isAdmin}
		<a class="danger-link" href="/admin/items/{encodeURIComponent(post.id)}">Remove card</a>
	{/if}
{/if}
