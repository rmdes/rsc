<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import Post from '#lib/Post.svelte'
	import ReplyTree from '#lib/ReplyTree.svelte'
	import Responders from '#lib/Responders.svelte'
	import Said from '#lib/Said.svelte'
	import ThreadPlaceholder from '#lib/ThreadPlaceholder.svelte'
	import AnswerForm from '#lib/AnswerForm.svelte'
	import ReplyContext from '#lib/ReplyContext.svelte'
	import CopyTrouble from '#lib/CopyTrouble.svelte'
	import LeftCopies from '#lib/LeftCopies.svelte'
	import MissedCopies from '#lib/MissedCopies.svelte'
	import Going from '#lib/Going.svelte'
	import { NETWORK_NAMES } from '#lib/networks.ts'
	import { isWordless } from '#lib/kinds.ts'
	import { getWho } from '#lib/who.ts'
	import { isWeb, linkText } from '#lib/link.ts'
	import { tick } from 'svelte'
	import { goto, invalidateAll } from '$app/navigation'
	import { drafts, wordsOf, type Outcome } from '#lib/drafts.svelte.ts'
	import { marksOf } from '#lib/drafts.ts'
	import { aboutWords, excerpt } from '#lib/excerpt.ts'
	import { markShown } from '#lib/read.svelte.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const who = getWho(() => data)
	// Without JavaScript a refused reply comes back with its text.
	const refused = $derived(form && 'content' in form && typeof form.content === 'string' ? form.content : undefined)
	let waiting = $state.raw<{ id: string; post: string; said: string }>() // the last one, in Drafts
	async function answered(out: Exclude<Outcome, { why: string }>, id: string) {
		if ('waits' in out) {
			waiting = { id, post: data.postId, said: wordsOf(out) }
			return void tick().then(() => document.getElementById('reply-waits')?.focus())
		}
		waiting = undefined
		const marks = out.sent ? marksOf(out.sent) : ''
		// It waits for review, a copy did not go out, or it answered one response: the address says so.
		if (marks || data.answerTo || data.answerThere) await goto(`/post/${encodeURIComponent(data.postId)}${marks}`, { refreshAll: true, reset: !!marks })
		else await invalidateAll()
		// The button was disabled while it was sent, which took the focus away.
		if (!marks) document.querySelector<HTMLElement>('#reply .end button')?.focus({ preventScroll: true })
	}
	// Somebody may have closed it before choosing "Reply" on a response.
	let replyOpen = $state(true)
	$effect(() => {
		if (data.answerTo || data.answerThere) replyOpen = true
	})
	$effect(() => markShown(data.postId))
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
	const moderates = $derived<'member' | 'admin' | null>(!data.me || data.me.isAnonymous || !viewed ? null : viewed.author.id === data.me.user.id ? 'member' : data.me.isAdmin ? 'admin' : null)
	const there = $derived(data.there ? { answers: data.there.answers, postId: data.postId, moderates } : undefined)
	const count = $derived(posts.filter((p) => !p.placeholder).length - 1 + data.responses.replies.length + (data.there?.answers.length ?? 0))
	const words = $derived(data.answerTo ? aboutWords('reply', data.answerTo.authorName, excerpt(data.answerTo)) : data.answerThere ? aboutWords('reply', data.answerThere.name, data.answerThere.text) : viewed && aboutWords('reply', viewed.author.displayName, viewed.title ?? excerpt(viewed)))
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

{#snippet rows()}<Responders rows={data.rows} />{/snippet}

{#snippet below()}
	{#if data.goes && viewed?.event}<Going goes={data.goes} cancelled={viewed.event.cancelled} />{/if}
	{@render own()}
{/snippet}

<div class="lens talk">
	<h1>{viewed?.event && isRoot ? 'Event' : 'Conversation'}</h1>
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
	<Said answer={(form && 'there' in form && form.there) || null} at="list" />

	<ul class="timeline">
		{#if root?.placeholder}
			<!-- D11: the conversation's root is an unavailable ancestor — render a
			     neutral marker and its live replies. -->
			<li class="post placeholder">
				<ThreadPlaceholder />
				<ReplyTree thread={posts} responses={data.responses} {there} parentId={root.id} openAll={true} highlightId={data.postId} {own} {rows} />
			</li>
		{:else if root}
			<!-- Another site reads the first h-entry of this page as the page's post, so only
			     the post that was asked for is one. -->
			<Post post={root} at="page" mf={isRoot ? 'entry' : null} here={isRoot} me={data.me} remove="?/deletePost" removable={isRoot} context={false} notes={isRoot ? below : undefined}>
				{#if isRoot}{@render rows()}{#if count}<h2 class="count">{count} {count === 1 ? 'reply' : 'replies'}</h2>{/if}{/if}
				<ReplyTree thread={posts} responses={data.responses} {there} parentId={root.id} openAll={true} highlightId={data.postId} below={isRoot} {own} {rows} />
			</Post>
		{/if}
	</ul>

	{#if posts.length > 0 && !viewed?.placeholder && !(viewed && isWordless(viewed))}
		<!-- Nothing to reply to once a post is deleted: its thread is empty, or it is
		     a placeholder that only holds its replies together, nor to a like without words (the server refuses). -->
		{#if who().mustLogInToPost}
			<p class="auth-note" id="reply">Guest posting is off here. <a href="/login">Log in</a> to reply.</p>
		{:else}
			<details class="panel" id="reply" bind:open={replyOpen}>
				<summary>Reply</summary>
				{#if waiting?.post === data.postId && drafts.waits(waiting.id)}<p id="reply-waits" class="notice" role="status" tabindex="-1">{waiting.said}</p>{/if}
				{#key data.postId}
					<AnswerForm id={data.postId} kind="reply" action={replyAction} {refused} {words} answers={data.answerTo?.id} answerThere={data.answerTo ? undefined : data.answerThere?.key} done={answered}>
						{#snippet above()}
							{#if data.answerTo}
								<p class="reply-context">Answering {named(data.answerTo)} <a class="cancel" href="/post/{data.postId}#reply">Cancel</a></p>
							{:else if data.answerThere}
								<p class="reply-context">Answering {data.answerThere.name} on {NETWORK_NAMES[data.answerThere.network]} <a class="cancel" href="/post/{data.postId}#reply">Cancel</a></p>
							{/if}
						{/snippet}
					</AnswerForm>
				{/key}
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
	.count { margin: var(--space-lg) 0 0; font-size: var(--text-lg); }
	.cancel {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
	}
</style>
