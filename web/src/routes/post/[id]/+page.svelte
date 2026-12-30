<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import Avatar from '#lib/Avatar.svelte'
	import ReplyTree from '#lib/ReplyTree.svelte'
	import ResponseLines from '#lib/ResponseLines.svelte'
	import ThreadPlaceholder from '#lib/ThreadPlaceholder.svelte'
	import PersonName from '#lib/PersonName.svelte'
	import PostBody from '#lib/PostBody.svelte'
	import MarkdownComposer from '#lib/MarkdownComposer.svelte'
	import PictureFields from '#lib/PictureFields.svelte'
	import CopyTicks from '#lib/CopyTicks.svelte'
	import EditedMarker from '#lib/EditedMarker.svelte'
	import ReplyContext from '#lib/ReplyContext.svelte'
	import LinkCard from '#lib/LinkCard.svelte'
	import CopiesLine from '#lib/CopiesLine.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import RemovePost from '#lib/RemovePost.svelte'
	import CopyTrouble from '#lib/CopyTrouble.svelte'
	import LeftCopies from '#lib/LeftCopies.svelte'
	import MissedCopies from '#lib/MissedCopies.svelte'
	import FromNetworks from '#lib/FromNetworks.svelte'
	import { NETWORK_NAMES } from '#lib/networks.ts'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { isWeb, linkText } from '#lib/link.ts'
	import { answeredPage, replyTarget } from '#lib/wedge.ts'
	import { untrack } from 'svelte'
	import { enhance } from '$app/forms'
	import { invalidateAll } from '$app/navigation'
	import type { SubmitFunction } from '$app/forms'
	import { restoredText, saveDraft } from '#lib/draft.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	// Reply draft, keyed per post: navigating away and back resumes the reply.
	// Cleared only on confirmed submit success.
	const draftKey = $derived(`reply:${data.postId}`)
	// Without JavaScript a refused reply comes back with its text.
	const refused = () => untrack(() => (form && 'content' in form && typeof form.content === 'string' ? form.content : undefined))
	let content = $state(refused() ?? '')
	let replyError = $state('')
	let restored = $state(false)
	$effect(() => {
		// Later runs are for another post: what the field holds then belongs to the last one.
		const now = untrack(() => (restored ? (refused() ?? '') : content))
		content = restoredText(draftKey, now, refused())
		restored = true
	})
	$effect(() => {
		if (restored) saveDraft(draftKey, { content })
	})
	const submitReply: SubmitFunction = ({ formElement }) =>
		async ({ result, update }) => {
			if (result.type === 'failure') {
				replyError = typeof result.data?.error === 'string' ? result.data.error : 'Something went wrong'
				// The response is gone: read the thread anew, which leaves the ordinary form.
				if (result.status === 409) await invalidateAll()
			} else if (result.type === 'error') {
				replyError = 'Something went wrong'
			} else {
				replyError = ''
				content = ''
				formElement.reset() // the pictures too
			}
			await update()
		}
	// Somebody may have closed it before choosing "Reply" on a response.
	let replyOpen = $state(true)
	$effect(() => {
		if (data.answerTo || data.answerThere) replyOpen = true
	})
	// P3 (backlog): this page never got the v2 journal live stream (see the home
	// page's $effect) — snapshot-only, reload to refresh.
	const posts = $derived(data.thread)

	// The reading view is the TREE: the root card, then every reply nested
	// under its parent (same ReplyTree as the timeline's wedge, fully unfolded).
	const root = $derived(posts.find((p) => p.id === data.rootId))
	const isRoot = $derived(data.rootId === data.postId)

	// "Replying to" is the way up, one step at a time (rss.chat, 7/10/26):
	// when the viewed post is a reply, link its parent's page.
	const viewed = $derived(posts.find((p) => p.id === data.postId))
	const parent = $derived(
		viewed?.inReplyToPostId ? posts.find((p) => p.id === viewed.inReplyToPostId) : undefined
	)
	// The author decides as a member, also when that is an administrator: the admin's own page is for everybody.
	const moderates = $derived(!data.me || data.me.isAnonymous || !viewed ? null : viewed.author.id === data.me.user.id ? 'member' : data.me.isAdmin ? 'admin' : null)
	const replyAction = $derived(data.answerTo ? `?to=${encodeURIComponent(data.answerTo.id)}&/reply` : data.answerThere ? `?answer=${encodeURIComponent(data.answerThere.key)}&/reply` : '?/reply')
	// "Jane (jane.example)": anybody can claim a name, so the site stands beside it.
	const named = (r: { authorName: string; site: string }) => `${r.authorName} (${linkText(`https://${r.site}`)})`
</script>

<svelte:head>
	<title>{data.meta?.title ?? 'Conversation'}</title>
	{#if data.webmentionEndpoint}<link rel="webmention" href={data.webmentionEndpoint} />{/if}
</svelte:head>

<!-- Only for its author: copies on other networks that did not go out. -->
{#snippet own()}
	{#each data.missed ?? [] as text (text)}<p class="field-hint">{text}</p>{/each}
	{#each data.troubles ?? [] as copy (copy.network)}<CopyTrouble {copy} action="?/copy" />{/each}
{/snippet}

<div class="lens">
	<h1>Conversation</h1>
	{#if data.answering && isWeb(data.answering.page)}
		<p class="subnav">Replying to <a href={data.answering.page} rel="nofollow noopener">{named(data.answering)}</a></p>
	{:else if parent}
		<p class="subnav">Replying to <a href="/post/{parent.id}">@{parent.author.handle}</a></p>
	{:else if viewed && !viewed.inReplyToPostId && viewed.replyContextAuthor}
		<p class="subnav"><ReplyContext post={viewed} /></p>
	{:else if viewed?.inReplyTo && !viewed.inReplyToPostId && viewed.inReplyTo.startsWith('http')}
		<p class="subnav">Replying to <a href={viewed.inReplyTo} rel="noreferrer">↗ {viewed.inReplyTo}</a></p>
	{/if}

	<MissedCopies missed={data.missedCopies} />
	{#if data.heldFlash}<p class="notice confirm" role="status">Your post is waiting for review. Only you can see it.</p>{/if}
	{#if form && 'error' in form}<p class="error" role="alert">{form.error}</p>{/if}
	{#if form && 'cardRemoved' in form}<p class="notice confirm" role="status">Card removed.</p>{/if}
	{#if form && 'copy' in form}<p class="notice confirm" role="status">{form.copy}</p>{/if}
	{#if form && 'left' in form}<LeftCopies left={form.left} />{/if}

	<ul class="timeline">
		{#if root?.placeholder}
			<!-- D11: the conversation's root is an unavailable ancestor — render a
			     neutral marker and its live replies. -->
			<li class="post placeholder">
				<ThreadPlaceholder />
				<ReplyTree thread={posts} responses={data.responses} parentId={root.id} openAll={true} highlightId={data.postId} {own} />
			</li>
		{:else if root}
			<!-- Another site reads the first h-entry of this page as the page's post, so only
			     the post that was asked for is one. -->
			{@const answers = isRoot ? replyTarget(root) : null}
			{@const page = answeredPage(root)}
			<li class={['post', isRoot && 'h-entry']} class:remote={root.source === 'remote'} class:highlight={isRoot}>
				<div class="byline">
					<span class={['byline-author', isRoot && 'p-author h-card']}>
						<Avatar author={root.author} />
						<strong class:p-name={isRoot}>{root.author.displayName}</strong>
						{#if root.publisherId}
							<a class="handle" class:u-url={isRoot} href="/p/{encodeURIComponent(root.publisherId)}">{root.author.displayName}</a>
						{:else if root.author.handle}
							<PersonName class={['handle', isRoot && 'u-url']} handle={root.author.handle} />
						{/if}
					</span>
					<span class="kind">{root.source}</span>
					<a class="permalink" class:u-url={isRoot} href="/post/{root.id}"><RelativeTime datetime={root.publishedAt} published={isRoot} /></a>
					<EditedMarker post={root} mf={isRoot} />
					{#if isRoot}<span class="here">You are here</span>{/if}
				</div>
				{#if root.title}<h2 class="title" class:p-name={isRoot}>{root.title}</h2>{/if}
				{#if page}<PageCard url={page} card={root.pageCard} mf={isRoot} />{:else if answers}<a class="u-in-reply-to" href={answers} hidden>in reply to</a>{/if}
				<PostBody post={root} mf={isRoot} />
				<LinkCard post={root} removable={isRoot} />
				<CopiesLine post={root} mf={isRoot} />
				{#if isRoot}{@render own()}{/if}
				{#if root.source === 'remote' && root.url}<a class="source" href={root.url} rel="noreferrer">source</a>{/if}
				{#if root.source === 'local' && data.me?.user.id === root.author.id}
					<a class="edit" href="/post/{root.id}/edit">Edit</a>
				{/if}
				<RemovePost post={root} me={data.me} action="?/deletePost" />
				<ResponseLines responses={data.responses} postId={root.id} />
				<ReplyTree thread={posts} responses={data.responses} parentId={root.id} openAll={true} highlightId={data.postId} below={isRoot} {own} />
			</li>
		{/if}
	</ul>

	<FromNetworks from={data.there} postId={data.postId} {moderates} said={form && 'there' in form ? form.there : null} />

	{#if posts.length > 0 && !viewed?.placeholder}
		<!-- Nothing to reply to once a post is deleted: its thread is empty, or it is
		     a placeholder that only holds its replies together (the server refuses). -->
		{#if data.mustLogInToPost}
			<p class="auth-note" id="reply">Guest posting is off here. <a href="/login">Log in</a> to reply.</p>
		{:else}
			<details class="panel" id="reply" bind:open={replyOpen}>
				<summary>Reply</summary>
				{#if replyError}<p class="error" role="alert">{replyError}</p>{/if}
				<form method="POST" action={replyAction} class="composer" enctype={data.me?.pictures ? 'multipart/form-data' : undefined} use:enhance={submitReply}>
					{#if data.answerTo}
						<p class="reply-context">Answering {named(data.answerTo)} <a class="cancel" href="/post/{data.postId}#reply">Cancel</a></p>
						<input type="hidden" name="answers" value={data.answerTo.id} />
					{:else if data.answerThere}
						<p class="reply-context">Answering {data.answerThere.name} on {NETWORK_NAMES[data.answerThere.network]} <a class="cancel" href="/post/{data.postId}#reply">Cancel</a></p>
						<input type="hidden" name="answerThere" value={data.answerThere.key} />
					{/if}
					<MarkdownComposer placeholder="write a reply" bind:value={content} />
					{#if data.me?.pictures}<PictureFields limits={data.me.pictures} />{/if}
					<CopyTicks />
					<button>Reply</button>
				</form>
			</details>
		{/if}
	{/if}

	{#if data.webmentionEndpoint}
		<!-- For sites that cannot send webmentions. A plain form: core answers it, not SvelteKit. -->
		<details class="panel">
			<summary>Answered on your own site?</summary>
			<form method="POST" action={data.webmentionEndpoint} class="composer">
				<div class="field">
					<label for="wm-source">The address of your answer. It must link to this post.</label>
					<input id="wm-source" name="source" type="url" placeholder="https://your-site.com/answer" required />
				</div>
				<input type="hidden" name="target" value={new URL(`post/${data.postId}`, data.webmentionEndpoint).href} />
				<button>Send</button>
			</form>
		</details>
	{/if}
</div>

<style>
	.cancel {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
	}
</style>
