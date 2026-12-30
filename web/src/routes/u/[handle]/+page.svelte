<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import type { TimelineEntry } from '#lib/types.ts'
	import Avatar from '#lib/Avatar.svelte'
	import ReplyTree from '#lib/ReplyTree.svelte'
	import ReplyToggle from '#lib/ReplyToggle.svelte'
	import ProfileHeader from '#lib/ProfileHeader.svelte'
	import PostBody from '#lib/PostBody.svelte'
	import EditedMarker from '#lib/EditedMarker.svelte'
	import ReplyContext from '#lib/ReplyContext.svelte'
	import LinkCard from '#lib/LinkCard.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { answeredPage, fetchThread, replyTarget } from '#lib/wedge.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	// P3 (backlog): this page never got the v2 journal live stream (see the home
	// page's $effect) — snapshot-only, reload to refresh.
	const posts = $derived(data.timeline)

	// An author lens shows ONE card per conversation, not one per post: the
	// author's replies fold under their thread's top card (a visible stack)
	// instead of littering the top level as duplicate-looking cards. Top card
	// is the author's root when they own it, else their latest reply there.
	// Grouping is per loaded page (a sibling behind "Older posts" merges when
	// loaded); the conversation page stays the source of truth.
	type Group = { top: TimelineEntry; others: TimelineEntry[] }
	const groups = $derived.by((): Group[] => {
		const byThread = new Map<string, TimelineEntry[]>()
		for (const p of posts) {
			const key = p.threadRootId ?? p.id
			byThread.set(key, [...(byThread.get(key) ?? []), p])
		}
		return [...byThread.values()].map((members) => {
			const top = members.find((m) => !m.threadRootId) ?? members[0]
			return { top, others: members.filter((m) => m !== top).reverse() } // oldest-first when unfolded
		})
	})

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
	// Folded own-cards unfold locally — they're already loaded, no fetch.
	let stackOpen = $state<Record<string, boolean>>({})
</script>

<svelte:head>
	<title>{data.meta?.title ?? `@${data.handle} — ${data.site.name}`}</title>
	<!-- The only feed link here: the layout leaves out the site's own on this page. -->
	<link rel="alternate" type="application/rss+xml" title="@{data.handle}" href="/u/{data.handle}/feed.xml" />
</svelte:head>

<!-- One h-feed whose author is the header's h-card: feed readers, core's discoverFeed
     among them, look for posts in the page's only top-level item. -->
<div class="lens h-feed">
	<ProfileHeader
		handle={data.handle}
		displayName={data.displayName}
		profile={data.stats?.profile}
		picture={data.picture}
		following={data.following}
		error={form?.error}
		hasFeeds={!(data.isOwner && data.me?.isWaiting)}
	/>

	{#if data.stats && data.stats.kind === 'local'}
		<!-- Remote/aggregate authors are gated out entirely, not just the posts
		     cell: `posts` only ever counts LOCAL rows (always 0 for remote,
		     contradicting a full timeline above it — worse than no stat), and
		     `following` has no meaning for a remote/aggregate feed-as-user either
		     (it has no locally-tracked subscriptions of its own). `followers` IS
		     correct for a remote author, but hiding the whole row is the simpler,
		     safer call over half-showing a 3-column grid. -->
		<dl class="lens-stats">
			<div><dt class="k">Posts</dt><dd class="n">{data.stats.posts}</dd></div>
			<div><dt class="k">Following</dt><dd class="n">{data.stats.following}</dd></div>
			<div><dt class="k">Followers</dt><dd class="n">{data.stats.followers}</dd></div>
		</dl>
	{/if}

	{#if data.coreDown}<p class="notice" role="alert">Can't load this page right now — try again shortly.</p>{/if}

	<ul class="timeline">
		{#each groups as { top: post, others } (post.threadRootId ?? post.id)}
			{@const answers = replyTarget(post)}
			{@const page = answeredPage(post)}
			<li class="post h-entry" class:remote={post.source === 'remote'} class:stacked={others.length > 0}>
				<!-- the date permalink lives top-right like every byline, not in the action row -->
				<div class="byline">
					<Avatar author={post.author} />
					<!-- the page names the author once, above; readers want it on every post -->
					<a class="p-author h-card" href="/u/{post.author.handle}" hidden>{post.author.displayName}</a>
					<a class="permalink u-url" id="by-{post.id}" href="/post/{post.id}"><RelativeTime datetime={post.publishedAt} published /></a>
					<EditedMarker {post} mf />
				</div>
				{#if post.title}<h2 class="title p-name">{post.title}</h2>{/if}
				{#if page}<PageCard url={page} card={post.pageCard} mf />{:else if answers}<a class="u-in-reply-to" href={answers} hidden>in reply to</a>{/if}
				<PostBody {post} mf />
				<LinkCard {post} />
				{#if post.replyCount}
					<ReplyToggle
						count={post.replyCount}
						href="/post/{post.id}"
						expanded={!!expanded[post.id]}
						busy={!!loading[post.id]}
						aria-describedby="by-{post.id}"
						onactivate={() => toggleReplies(post.id)}
					/>
				{:else if others.length}
					<a
						class="wedge"
						class:light={!!stackOpen[post.id]}
						href="/post/{post.id}"
						role="button"
						aria-expanded={!!stackOpen[post.id]}
						onclick={(e) => {
							e.preventDefault()
							stackOpen[post.id] = !stackOpen[post.id]
						}}><span class="glyph" aria-hidden="true">▸</span>{stackOpen[post.id] ? 'Hide' : `${others.length} more in this conversation`}</a>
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
				{#if post.source === 'local' && data.me?.user.id === post.author.id}
					<a class="edit" href="/post/{post.id}/edit">Edit</a>
				{/if}
				{#if expanded[post.id]}
					<ReplyTree thread={expanded[post.id]} parentId={post.id} />
				{:else if stackOpen[post.id]}
					<ul class="replies">
						{#each others as p (p.id)}
							<li>
								<span class="k"><RelativeTime datetime={p.publishedAt} /></span>
								<div class="folded">
									{#if p.title}<h3 class="title">{p.title}</h3>{/if}
									<PostBody post={p} />
									<LinkCard post={p} />
									{#if p.source === 'local' && data.me?.user.id === p.author.id}
										<a class="edit" href="/post/{p.id}/edit">Edit</a>
									{/if}
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</li>
		{:else}
			<li class="timeline-empty">Nothing to show — @{data.handle} hasn't posted yet, or the timeline couldn't load.</li>
		{/each}
	</ul>

	{#if data.nextCursor}
		<a class="older" href="/u/{data.handle}?before={encodeURIComponent(data.nextCursor)}">Older posts</a>
	{/if}
</div>

<style>
	/* The other posts are grids with a gap; these are not. */
	.folded > :global(.page-card) { margin-block: var(--space-3); }
</style>
