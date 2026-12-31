<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import type { TimelineEntry } from '#lib/types.ts'
	import AppLinks from '#lib/AppLinks.svelte'
	import Post from '#lib/Post.svelte'
	import ProfileHeader from '#lib/ProfileHeader.svelte'
	import PostBody from '#lib/PostBody.svelte'
	import LinkCard from '#lib/LinkCard.svelte'
	import CopiesLine from '#lib/CopiesLine.svelte'
	import Views from '#lib/Views.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { openThreads } from '#lib/threads.svelte.ts'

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

	const threads = openThreads()
	// Folded own-cards unfold locally — they're already loaded, no fetch.
	let stackOpen = $state<Record<string, boolean>>({})
</script>

<svelte:head>
	<title>{data.meta?.title ?? `@${data.handle} — ${data.site.name}`}</title>
	<!-- The only feed link here: the layout leaves out the site's own on this page. -->
	<link rel="alternate" type="application/rss+xml" title="@{data.handle}" href="/u/{data.handle}/feed.xml" />
</svelte:head>
{#if data.stats?.kind === 'local'}<AppLinks />{/if}

<!-- The person, whose page this is, and beside them the feed of their posts. A site that logs somebody in with this
     address, or shows who answered, looks for a person here, not for a list that holds one. -->
<div class="lens">
	<ProfileHeader
		handle={data.handle}
		displayName={data.displayName}
		profile={data.stats?.profile}
		picture={data.picture}
		following={data.following}
		error={form?.error}
		hasFeeds={!(data.isOwner && data.me?.isWaiting)}
	/>
	<div class="h-feed">
	{#if data.displayName}<a class="p-author h-card" href="/u/{data.handle}" hidden>{data.displayName}</a>{/if}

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

	<Views place="pages">
		{#snippet children(view)}
		{@const cards = view === 'cards' || view === 'rich'}
	<ul class={['timeline', view]}>
		{#each groups as { top: post, others } (post.threadRootId ?? post.id)}
			{@const replies = threads.of(post)}
			<Post {post} at="own" {view} mf="entry" me={data.me} {replies}>
				{#snippet more()}
					{#if !replies && others.length}
						<a
							href="/post/{post.id}"
							role={cards ? undefined : 'button'}
							aria-expanded={cards ? undefined : !!stackOpen[post.id]}
							onclick={(e) => {
								if (cards) return
								e.preventDefault()
								stackOpen[post.id] = !stackOpen[post.id]
							}}>{stackOpen[post.id] ? 'Hide' : `${others.length} more in this conversation`}</a>
					{/if}
				{/snippet}
				{#if stackOpen[post.id] && !replies?.thread && !cards}
					<ul class="replies stack">
						{#each others as p (p.id)}
							<li>
								<span class="reply-context"><RelativeTime datetime={p.publishedAt} /></span>
									{#if p.title}<h3 class="title">{p.title}</h3>{/if}
									<PostBody post={p} />
									<LinkCard post={p} />
									<CopiesLine post={p} />
									{#if p.source === 'local' && data.me?.user.id === p.author.id}
										<a class="edit" href="/post/{p.id}/edit">Edit</a>
									{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</Post>
		{:else}
			<li class="timeline-empty">Nothing to show — @{data.handle} hasn't posted yet, or the timeline couldn't load.</li>
		{/each}
	</ul>
		{/snippet}
	</Views>

	{#if data.nextCursor}
		<a class="older" href="/u/{data.handle}?before={encodeURIComponent(data.nextCursor)}">Older posts</a>
	{/if}
	</div>
</div>
