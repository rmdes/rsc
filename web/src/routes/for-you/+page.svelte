<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import ActsLine from '#lib/ActsLine.svelte'
	import AnswerList from '#lib/AnswerList.svelte'
	import Answered from '#lib/Answered.svelte'
	import From from '#lib/From.svelte'
	import NetworkAnswer from '#lib/NetworkAnswer.svelte'
	import Post from '#lib/Post.svelte'
	import ResponseList from '#lib/ResponseList.svelte'
	import ResponseReply from '#lib/ResponseReply.svelte'
	import Said from '#lib/Said.svelte'
	import Views from '#lib/Views.svelte'
	import { ownPicture } from '#lib/link.ts'
	import { NETWORK_NAMES, approveThere } from '#lib/networks.ts'
	import type { ResponsesAnswer } from '#lib/responses.ts'
	import { openThreads } from '#lib/threads.svelte.ts'
	import { afterNavigate, invalidate } from '$app/navigation'
	import { untrack } from 'svelte'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	// What was new when the page was opened stays marked while it is open: this component
	// stays between its pages, and coming back to the first one is no new visit.
	let opened: string | undefined
	const since = $derived((opened ??= data.since) ?? '')

	let left = false
	$effect(() => () => void (left = true))

	// What came of a button in the part on top.
	const acted = $derived(form?.at ? (form as ResponsesAnswer) : null)
	const answer = $derived(acted ?? form?.there ?? null)

	// Shown, not only loaded: now it counts as seen, and the number in the menu goes. In a
	// background tab that is when somebody first looks at it.
	const fresh = $derived(data.isFirstPage && data.unseen ? data.asOf : null)
	let sent: string | null = null
	async function see() {
		if (!fresh) return
		if (document.visibilityState === 'hidden') await new Promise((shown) => document.addEventListener('visibilitychange', shown, { once: true }))
		if (left || !fresh || fresh === sent) return
		const body = new FormData()
		body.set('asOf', (sent = fresh))
		try {
			await fetch('/for-you?/seen', { method: 'POST', headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }, body })
			await invalidate('app:me')
		} catch {
			sent = null // the number stays; the next visit tries again
		}
	}
	afterNavigate(see)
	// What was approved moves into this page, which is being looked at, and that is no navigation. Of two in quick
	// succession the second may be answered before the page has it, so this goes by what is new too.
	$effect(() => {
		if (answer?.done && fresh) untrack(see)
	})

	const ACTED = { quote: 'Quoted your post', rsvp: 'Answered your event', like: 'Liked your post', repost: 'Reposted your post', bookmark: 'Bookmarked your post' }
	const threads = openThreads()
	const mine = $derived(ownPicture(data.me?.user))
</script>

<svelte:head><title>For you — {data.site.name}</title></svelte:head>

<div class="lens">
	<div class="page-head">
		<h1>For you</h1>
		{#if data.coreDown}<p class="notice" role="alert">Can't load this page right now — try again shortly.</p>{/if}
		<Said {answer} at="list" />
		{#if form?.error && !acted}<p class="error" role="alert">{form.error}</p>{/if}
		{#if data.unseen}
			<noscript>
				<form method="POST" action="?/seen">
					<input type="hidden" name="asOf" value={data.asOf} />
					<button>Mark all as seen</button>
				</form>
			</noscript>
		{/if}
	</div>

	{#if data.waits}
		{@const { web, there, thereMode, count, reach } = data.waits}
		{@const both = web.length > 0 && there.length > 0}
		<section class="waits" aria-labelledby="waits">
			<h2 id="waits">Waiting for your OK ({count})</h2>
			{#if both}<h3><From /></h3>{/if}
			{#if web.length}<ResponseList items={web} nextCursor={null} at={{ state: 'waiting' }} answer={acted} {reach} bare />{/if}
			{#if both}<h3><From there /></h3>{/if}
			{#if there.length}
				<p class="field-hint">{approveThere(thereMode, 'under Settings, Moderation')}</p>
				<AnswerList items={there} state="waiting" action="?/answer" />
			{/if}
			{#if count > web.length + there.length}<a class="all" href="/settings/moderation?state=waiting">All {count} that wait</a>{/if}
		</section>
	{/if}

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
	.waits { margin-bottom: var(--space-xl); border-radius: var(--radius-lg); background: var(--color-surface); padding: var(--space-md); }
	.waits h2 { margin-top: 0; font-size: var(--text-xl); }
	.waits h3 { --ground: var(--color-surface); margin: var(--space-md) 0 0; font-size: var(--text-lg); }
	.waits h3 ~ h3 { border-top: 1px solid var(--color-border); padding-top: var(--space-md); }
	.all { display: inline-block; line-height: 44px; color: var(--color-accent); }
</style>
