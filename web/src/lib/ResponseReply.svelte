<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ThreadReply } from './types'
	import Avatar from './Avatar.svelte'
	import PostBody from './PostBody.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import { isWeb, linkText } from './link'

	// A reply from another site, by webmention. It has no page here: "source" is the original.
	// `mf`: inside the page's main entry, so in its microformats. `children`: its answers.
	// `head`: what stands above it. `answerable`: a mention has no Reply.
	let { response, mf = false, answerable = true, head, children }: { response: ThreadReply; mf?: boolean; answerable?: boolean; head?: Snippet; children?: Snippet } = $props()
	// The letter, never a picture from the sender's site.
	const author = $derived({ id: '', handle: '', displayName: response.authorName, kind: 'remote' as const })
</script>

<li class={['post remote', mf && 'u-comment h-cite']}>
	{@render head?.()}
	<div class="byline">
		<span class={['byline-author', mf && 'p-author h-card']}>
			<Avatar {author} />
			{#if isWeb(response.authorUrl)}
				<strong><a class={['who', mf && 'p-name u-url']} href={response.authorUrl} rel="nofollow noopener">{response.authorName}</a></strong>
			{:else}
				<strong class={[mf && 'p-name']}>{response.authorName}</strong>
			{/if}
		</span>
		<span class="source-host">from {linkText(`https://${response.site}`)}</span>
		<span class="date"><RelativeTime datetime={response.publishedAt} published={mf} /></span>
	</div>
	<PostBody post={response} {mf} />
	<div class="actions">
		{#if answerable}<a class="source" href="/post/{response.postId}?to={encodeURIComponent(response.id)}#reply">Reply</a>{/if}
		{#if isWeb(response.page)}<a class={['source', mf && 'u-url']} href={response.page} rel="nofollow noopener">source</a>{/if}
	</div>
	{@render children?.()}
</li>

<style>
	/* It has no page here on which to read the rest. Not its answers: those are posts. */
	li > :global(.body) {
		max-height: none;
	}
	.who {
		color: inherit;
	}
	.date {
		margin-left: auto;
	}
</style>
