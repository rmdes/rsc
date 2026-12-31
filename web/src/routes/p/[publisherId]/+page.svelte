<script lang="ts">
	import type { PageData } from './$types'
	import Post from '#lib/Post.svelte'
	import Views from '#lib/Views.svelte'
	import { openThreads } from '#lib/threads.svelte.ts'

	let { data }: { data: PageData } = $props()
	const threads = openThreads()
	// Publisher activity is snapshot-only (no live stream, no follow, no feed
	// subscribe — the safe canonical feed URL is a plain external link). The
	// name is presentation evidence, never identity; Svelte HTML-escapes it.
</script>

<svelte:head><title>{data.meta?.title ?? data.publisher.displayName}</title></svelte:head>

<div class="lens">
	<div>
		<h1>{data.publisher.displayName}</h1>
		<p class="subnav">
			<a href={data.publisher.canonicalFeedUrl} target="_blank" rel="noreferrer">Its feed</a>
		</p>
	</div>

	<Views place="pages">
		{#snippet children(view)}
	<ul class={['timeline', view]}>
		{#each data.timeline as post (post.id)}
			<Post {post} {view} at="own" replies={threads.of(post)} />
		{:else}
			<li class="timeline-empty">No posts from this publisher yet.</li>
		{/each}
	</ul>
		{/snippet}
	</Views>

	{#if data.nextCursor}
		<a class="older" href="/p/{encodeURIComponent(data.publisher.id)}?before={encodeURIComponent(data.nextCursor)}">Older posts</a>
	{/if}
</div>
