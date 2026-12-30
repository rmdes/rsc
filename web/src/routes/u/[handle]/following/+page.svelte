<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import type { TimelineEntry } from '#lib/types.ts'
	import ReplyTree from '#lib/ReplyTree.svelte'
	import ReplyToggle from '#lib/ReplyToggle.svelte'
	import FeedIcon from '#lib/FeedIcon.svelte'
	import Avatar from '#lib/Avatar.svelte'
	import PersonName from '#lib/PersonName.svelte'
	import PostBody from '#lib/PostBody.svelte'
	import ReplyContext from '#lib/ReplyContext.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { answeredPage, fetchThread } from '#lib/wedge.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const emptyNote = $derived(data.isOwner ? "You're not following anything yet — subscribe above." : `@${data.handle} isn't following anything yet.`)
	// P3 (backlog): this page never got the v2 journal live stream (see the home
	// page's $effect) — snapshot-only, reload to refresh.
	const posts = $derived(data.timeline)

	let expanded = $state<Record<string, TimelineEntry[]>>({})
	let loading = $state<Record<string, boolean>>({})
	async function toggleReplies(id: string) {
		if (expanded[id]) {
			delete expanded[id]
			return
		}
		if (loading[id]) return
		loading[id] = true
		try {
			expanded[id] = await fetchThread(id)
		} catch {
			// Leave it closed; the href is still a live link to the conversation.
		} finally {
			delete loading[id]
		}
	}
</script>

<svelte:head><title>@{data.handle} following — RSC</title></svelte:head>

<div class="lens">
	<div>
		<h1>@{data.handle} — following</h1>
		<!-- Both answer 404 while the owner waits for approval. -->
		{#if !(data.isOwner && data.me?.isWaiting)}
			<p class="subnav"><a href="/u/{data.handle}">author lens</a> · <a href="/u/{data.handle}/following.opml">export OPML</a></p>
		{/if}
	</div>

	{#if data.coreDown}<p class="notice" role="alert">Can't load this page right now — try again shortly.</p>{/if}
	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
	{#if form?.ok && form.result}
		{@const r = form.result}
		<!-- unavailable and not-subscribable are one indistinguishable outcome. -->
		<p class="notice confirm" role="status">Imported: {r.localFollowed} followed, {r.active} subscribed, {r.pending} awaiting review, {r.unavailable + r.notSubscribable} unavailable, {r.capSkipped} over your subscription cap.</p>
	{/if}

	{#if !data.isOwner}
		<p class="auth-note">Follow buttons here act as you, not as @{data.handle}.</p>
	{/if}

	{#if data.isOwner}
		<details class="panel">
			<summary>Subscribe to a feed</summary>
			<form method="POST" action="/?/subscribe" class="add-remote">
				<label class="visually-hidden" for="sub-url">Feed URL</label>
				<input id="sub-url" name="url" type="url" placeholder="https://their-site.com/feed.xml" required />
				<input type="hidden" name="commandId" value={data.commandIds?.subscribe} />
				<button>Subscribe</button>
			</form>
		</details>
		<details class="panel" open>
			<summary>Follow someone</summary>
			<form method="POST" action="?/follow" class="follow-form">
				<label class="visually-hidden" for="follow-target">Handle to follow</label>
				<input id="follow-target" name="target" placeholder="handle to follow" required />
				<button>Follow</button>
			</form>
		</details>

		{#if data.me && !data.me.isAnonymous}
			<details class="panel">
				<summary>Import OPML</summary>
				<form method="POST" action="?/import" enctype="multipart/form-data" class="import-form">
					<label class="visually-hidden" for="import-opml">OPML file to import</label>
					<input id="import-opml" type="file" name="opml" accept=".opml,.xml,text/xml" required />
					<input type="hidden" name="commandId" value={data.commandIds?.import} />
					<button>Import OPML</button>
				</form>
			</details>
		{:else}
			<p class="auth-note">Register to add feeds.</p>
		{/if}
	{/if}

	<section>
		<h2>{data.isOwner ? 'Your subscriptions' : `@${data.handle} follows`}</h2>
		{#if (data.rows ?? []).length === 0}
			<p class="timeline-empty">{emptyNote}</p>
		{:else}
			<table class="table table-records">
				<thead>
					<tr><th>Label</th><th>Kind</th><th>State</th><th>Action</th></tr>
				</thead>
				<tbody>
					{#each data.rows ?? [] as row (row.kind === 'local' ? row.handle : row.sourceId)}
						<tr>
							<td data-label="Label">{#if row.kind === 'local'}<PersonName handle={row.handle} />{:else}<a href={row.url} rel="noreferrer">{row.label}</a>{/if}</td>
							<td data-label="Kind">{row.kind === 'local' ? 'local' : 'source'}</td>
							<td data-label="State">{row.kind === 'source' && row.pending ? 'awaiting review' : '—'}</td>
							<td data-label="Action">
								{#if row.kind === 'local'}
									<form method="POST" action={data.isOwner ? '?/unfollow' : '?/follow'} class="unfollow-form" class:follow-row={!data.isOwner}>
										<input type="hidden" name="target" value={row.handle} />
										<button>{data.isOwner ? 'Unfollow' : 'Follow'}</button>
									</form>
								{:else if data.isOwner}
									<form method="POST" action="?/unsubscribe" class="unfollow-form">
										<input type="hidden" name="sourceId" value={row.sourceId} />
										<input type="hidden" name="commandId" value={row.commandId} />
										<button>Unsubscribe</button>
									</form>
								{:else}
									—
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>

	<section>
		<h2>Timeline</h2>
		<ul class="timeline">
			{#each posts as post (post.id)}
				{@const page = answeredPage(post)}
				<li class="post" class:remote={post.source === 'remote'}>
					<div class="byline">
						<Avatar author={post.author} />
						<strong>{post.author.displayName}</strong>
						{#if post.publisherId}
							<a class="handle" id="by-{post.id}" href="/p/{encodeURIComponent(post.publisherId)}">{post.author.displayName}</a>
						{:else if post.author.handle}
							<PersonName class="handle" id="by-{post.id}" handle={post.author.handle} />
						{/if}
						<span class="kind">{post.source}</span>
						<a class="permalink" href="/post/{post.id}"><RelativeTime datetime={post.publishedAt} /></a>
						<FeedIcon author={post.author} sourceFeedUrl={post.sourceFeedUrl} />
					</div>
					{#if post.title}<h3 class="title">{post.title}</h3>{/if}
					{#if page}<PageCard url={page} card={post.pageCard} />{/if}
					<PostBody {post} />
					{#if post.replyCount}
						<ReplyToggle
							count={post.replyCount}
							href="/post/{post.id}"
							expanded={!!expanded[post.id]}
							busy={!!loading[post.id]}
							aria-describedby="by-{post.id}"
							onactivate={() => toggleReplies(post.id)}
						/>
					{/if}
					{#if !(post.replyCount || post.threadRootId || post.inReplyToPostId)}
						<a class="source" href="/post/{post.id}">Reply</a>
					{/if}
					{#if !post.inReplyToPostId && post.replyContextAuthor}
						<ReplyContext author={post.replyContextAuthor} snippet={post.replyContextSnippet} url={post.inReplyTo?.startsWith('http') ? post.inReplyTo : null} />
					{:else if post.inReplyTo && !post.inReplyToPostId && post.inReplyTo.startsWith('http')}
						<a class="source" href={post.inReplyTo} rel="noreferrer">in reply to ↗</a>
					{/if}
					{#if post.source === 'remote' && post.url}<a href={post.url} rel="noreferrer">source</a>{/if}
					{#if expanded[post.id]}
						<ReplyTree thread={expanded[post.id]} parentId={post.id} />
					{/if}
				</li>
			{:else}
				<li class="timeline-empty">Nothing to show — posts from the people you follow will appear as they arrive, or the timeline couldn't load.</li>
			{/each}
		</ul>

		{#if data.nextCursor}
			<a class="older" href="/u/{data.handle}/following?before={encodeURIComponent(data.nextCursor)}">Older posts</a>
		{/if}
	</section>
</div>
