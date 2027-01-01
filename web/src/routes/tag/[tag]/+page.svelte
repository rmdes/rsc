<script lang="ts">
	import { enhance } from '$app/forms'
	import Icon from '#lib/Icon.svelte'
	import Post from '#lib/Post.svelte'
	import Views from '#lib/Views.svelte'
	import { openThreads } from '#lib/threads.svelte.ts'
	import type { ActionData, PageData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const threads = openThreads()
	const here = $derived(`/tag/${encodeURIComponent(data.tag)}`), feed = $derived(`${here}/feed.xml${data.query}`)
</script>

<svelte:head>
	<title>{data.meta.title}</title>
	<link rel="alternate" type="application/rss+xml" title="#{data.tag}" href={feed} />
</svelte:head>

<div class="lens">
	<div class="head">
		<div>
			<h1>#{data.tag}</h1>
			<p class="subnav">{#if data.from}Only from <a href={data.from.page}>{data.from.name}</a> · <a href={here}>Show all</a>{:else}All public posts here{/if}</p>
		</div>
		{#if data.follows !== null}
			<form method="POST" action={data.query || undefined} use:enhance>
				<input type="hidden" name="on" value={data.follows ? '0' : '1'} />
				<button class:outline={data.follows}>{#if data.follows}Following<span class="visually-hidden">. Press to stop</span>{:else}Follow{/if}</button>
			</form>
		{:else if !data.me || data.me.isAnonymous}
			<a class="btn" href={data.me ? '/register' : '/login'}>Follow<span class="visually-hidden">: {data.me ? 'register' : 'log in'} first</span></a>
		{/if}
	</div>
	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}

	<Views place="pages">
		{#snippet beside()}<a class="feed" href={feed}><Icon name="feed" /><span>Feed</span></a>{/snippet}
		{#snippet children(view)}
			<ul class={['timeline', view]}>
				{#each data.timeline as post (post.id)}
					<Post {post} {view} mf="entry" me={data.me} replies={threads.of(post)} />
				{:else}
					<li class="timeline-empty">No posts with this tag{data.from ? ` from ${data.from.name}` : ''} yet.</li>
				{/each}
			</ul>
		{/snippet}
	</Views>

	{#if data.nextCursor}
		<a class="older" href="{here}{data.query}{data.query ? '&' : '?'}before={encodeURIComponent(data.nextCursor)}">Older posts</a>
	{/if}
</div>

<style>
	.head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-md); margin-bottom: var(--space-3); }
	h1 { margin: 0; overflow-wrap: anywhere; }
	.subnav { margin: 0; }
	.btn { text-decoration: none; }
	.head :is(button, .btn) { flex: none; min-height: 44px; }
	.feed { display: inline-flex; margin-left: auto; align-items: center; gap: 6px; min-height: 44px; padding-inline: var(--space-sm); font-size: var(--text-sm); font-weight: 700; text-decoration: none; }
	@media (max-width: 767px) { .feed span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } }
</style>
