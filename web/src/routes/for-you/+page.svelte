<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import Avatar from '#lib/Avatar.svelte'
	import EditedMarker from '#lib/EditedMarker.svelte'
	import FeedIcon from '#lib/FeedIcon.svelte'
	import NetworkAnswer from '#lib/NetworkAnswer.svelte'
	import LinkCard from '#lib/LinkCard.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import PersonName from '#lib/PersonName.svelte'
	import PostBody from '#lib/PostBody.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import ReplyContext from '#lib/ReplyContext.svelte'
	import ReplyToggle from '#lib/ReplyToggle.svelte'
	import ReplyTree from '#lib/ReplyTree.svelte'
	import ResponseReply from '#lib/ResponseReply.svelte'
	import { answeredPage } from '#lib/wedge.ts'
	import { NETWORK_NAMES } from '#lib/networks.ts'
	import { openThreads } from '#lib/threads.svelte.ts'
	import { afterNavigate, invalidate } from '$app/navigation'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	// What was new when the page was opened stays marked while it is open: this component
	// stays between its pages, and coming back to the first one is no new visit.
	let opened: string | undefined
	const since = $derived((opened ??= data.since) ?? '')

	let left = false
	$effect(() => () => void (left = true))

	// Shown, not only loaded: now it counts as seen, and the number in the menu goes. In a
	// background tab that is when somebody first looks at it.
	afterNavigate(async () => {
		if (!data.isFirstPage || !data.unseen || !data.asOf) return
		if (document.visibilityState === 'hidden') await new Promise((shown) => document.addEventListener('visibilitychange', shown, { once: true }))
		if (left) return
		const body = new FormData()
		body.set('asOf', data.asOf)
		try {
			await fetch('/for-you?/seen', { method: 'POST', headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }, body })
			await invalidate('app:me')
		} catch {
			// The number stays; the next visit tries again.
		}
	})

	const threads = openThreads()
</script>

<svelte:head><title>For you — {data.site.name}</title></svelte:head>

<div class="lens">
	<div class="page-head">
		<h1>For you</h1>
		<p>Posts that mention you and replies to yours, from here and from other websites.</p>
		{#if data.coreDown}<p class="notice" role="alert">Can't load this page right now — try again shortly.</p>{/if}
		{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
		{#if data.unseen}
			<noscript>
				<form method="POST" action="?/seen">
					<input type="hidden" name="asOf" value={data.asOf} />
					<button>Mark all as seen</button>
				</form>
			</noscript>
		{/if}
	</div>

	<ul class="timeline">
		{#each data.entries as { why, arrivedAt, yours, post, response, there } (there?.key ?? (post ?? response)?.id)}
			{#snippet reason()}
				<div class="why">
					{#if arrivedAt > since}<span class="new-mark">new</span>{/if}
					<span>{there ? `${there.name} answered on ${NETWORK_NAMES[there.network]}` : why === 'reply' ? 'Replied to you' : response ? 'Mentioned your post' : 'Mentioned you'}</span>
				</div>
			{/snippet}
			{#snippet written()}
				{#if yours}
					<p class="yours">{#if yours.text}You wrote: <a href="/post/{yours.id}">{yours.text}</a>{:else}To <a href="/post/{yours.id}">your post without text</a>{/if}</p>
				{/if}
			{/snippet}
			{#if there}
				<NetworkAnswer answer={there} postId={there.postId}>
					{#snippet head()}{@render reason()}{@render written()}{/snippet}
				</NetworkAnswer>
			{:else if response}
				<ResponseReply {response} answerable={why === 'reply'}>
					{#snippet head()}{@render reason()}{@render written()}{/snippet}
				</ResponseReply>
			{:else if post}
				{@const page = answeredPage(post)}
				<li class={['post', post.source === 'remote' && 'remote']}>
					{@render reason()}
					<div class="byline">
						<span class="kind">{post.source}</span>
						{#if post.source === 'remote' && post.url}<span class="source-host">{URL.parse(post.url)?.hostname}</span>{/if}
						<a class="permalink" href="/post/{post.id}"><RelativeTime datetime={post.publishedAt} /></a>
						<EditedMarker {post} />
						<FeedIcon author={post.author} />
					</div>
					<div class="byline-name">
						<Avatar author={post.author} />
						<strong>{post.author.displayName}</strong>
						{#if post.publisherId}
							<a class="handle" id="by-{post.id}" href="/p/{encodeURIComponent(post.publisherId)}">{post.author.displayName}</a>
						{:else if post.author.handle}
							<PersonName class="handle" id="by-{post.id}" handle={post.author.handle} />
						{/if}
					</div>
					{@render written()}
					{#if post.title}<h2 class="title">{post.title}</h2>{/if}
					{#if page}<PageCard url={page} card={post.pageCard} />{/if}
					<PostBody {post} />
					<LinkCard {post} />
					<div class="actions">
						{#if post.replyCount}
							<ReplyToggle
								count={post.replyCount}
								href="/post/{post.id}"
								expanded={!!threads.open[post.id]}
								busy={!!threads.loading[post.id]}
								aria-describedby="by-{post.id}"
								onactivate={() => threads.toggle(post.id)}
							/>
						{/if}
						<a class="source" href="/post/{post.id}">Reply</a>
						<ReplyContext {post} />
						{#if post.source === 'remote' && post.url}<a class="source" href={post.url} rel="noreferrer">{URL.parse(post.url)?.hostname ?? 'source'}</a>{/if}
					</div>
					{#if threads.open[post.id]}
						<ReplyTree thread={threads.open[post.id]} parentId={post.id} />
					{/if}
				</li>
			{/if}
		{:else}
			{#if !data.coreDown}
				<li class="timeline-empty">Nothing here yet. When somebody mentions you or answers one of your posts, you find it here.</li>
			{/if}
		{/each}
	</ul>

	{#if data.nextCursor}
		<a class="older" href="/for-you?before={encodeURIComponent(data.nextCursor)}&since={encodeURIComponent(since)}&asOf={encodeURIComponent(data.asOf ?? '')}">Older posts</a>
	{/if}
</div>

<style>
	.page-head p { margin-block: var(--space-sm); }
	.why {
		display: flex;
		align-items: center;
		gap: var(--space-sm);
		margin-bottom: var(--space-sm);
		color: var(--color-secondary);
		font-size: 0.875rem;
	}
	.yours {
		padding-left: var(--space-3);
		border-left: 2px solid var(--color-divider);
		color: var(--color-secondary);
		font-size: 0.9375rem;
		overflow-wrap: anywhere;
	}
	.yours a { color: inherit; }
</style>
