<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import ActsLine from '#lib/ActsLine.svelte'
	import Answered from '#lib/Answered.svelte'
	import NetworkAnswer from '#lib/NetworkAnswer.svelte'
	import Post from '#lib/Post.svelte'
	import ResponseReply from '#lib/ResponseReply.svelte'
	import Views from '#lib/Views.svelte'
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

	const ACTED = { quote: 'Quoted your post', rsvp: 'Answered your event', like: 'Liked your post', repost: 'Reposted your post', bookmark: 'Bookmarked your post' }
	const threads = openThreads()
	const mine = $derived(data.me?.user.avatar ? `/u/${encodeURIComponent(data.me.user.handle)}/avatar.jpg?v=${data.me.user.avatar}` : null)
</script>

<svelte:head><title>For you — {data.site.name}</title></svelte:head>

<div class="lens">
	<div class="page-head">
		<h1>For you</h1>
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

	<Views place="for-you">
		{#snippet children(view)}
			<ul class={['timeline', view]}>
				{#each data.entries as { why: kind, arrivedAt, yours, post, response, there, act, acts } (acts ? `${yours?.id}:${acts.does}` : (there?.key ?? (post ?? response)?.id))}
					{@const why = {
						isNew: arrivedAt > since,
						does: kind === 'act',
						text: kind === 'act' && act ? ACTED[act.does] : there ? `Answered on ${NETWORK_NAMES[there.network]}` : kind === 'event' ? (post?.event?.cancelled ? 'You answered this event, and it is cancelled' : 'You answered this event, and its date or place has changed') : kind === 'reply' ? 'Replied to you' : response ? 'Mentioned your post' : 'Mentioned you'
					}}
					{#snippet said()}
						{#if yours}<Answered answered={{ name: data.me?.user.displayName ?? '', from: null, handle: null, site: null, picture: mine, person: true, text: yours.text, url: `/post/${yours.id}`, gone: false }} start={yours.start} you said={acts ? 'Your post:' : undefined} />{/if}
					{/snippet}
					{@const written = yours ? said : undefined}
					{#if acts}
						<ActsLine {acts} {arrivedAt} isNew={why.isNew} {view} text={yours?.text ?? ''} own={said} />
					{:else if there}
						<NetworkAnswer answer={there} {view} {why} {written} />
					{:else if response}
						<ResponseReply {response} answerable={kind === 'reply'} {view} {why} {written} />
					{:else if post}
						<Post {post} {view} replies={threads.of(post)} {why} yours={!!act} {written} />
					{/if}
				{:else}
					{#if !data.coreDown}
						<li class="timeline-empty">Nothing here yet. When somebody mentions you, or answers or likes one of your posts, you find it here.</li>
					{/if}
				{/each}
			</ul>
		{/snippet}
	</Views>

	{#if data.nextCursor}
		<a class="older" href="/for-you?before={encodeURIComponent(data.nextCursor)}&since={encodeURIComponent(since)}&asOf={encodeURIComponent(data.asOf ?? '')}">Older posts</a>
	{/if}
</div>

<style>
	.page-head > :global(* + *) { margin-top: var(--space-md); }
</style>
