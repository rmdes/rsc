<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import type { TimelineEntry } from '#lib/types.ts'
	import Avatar from '#lib/Avatar.svelte'
	import ComposerDialog from '#lib/ComposerDialog.svelte'
	import ReplyTree from '#lib/ReplyTree.svelte'
	import ReplyToggle from '#lib/ReplyToggle.svelte'
	import HeldPictures from '#lib/HeldPictures.svelte'
	import FeedChoices from '#lib/FeedChoices.svelte'
	import SubscribeOutcomes from '#lib/SubscribeOutcomes.svelte'
	import FeedIcon from '#lib/FeedIcon.svelte'
	import PersonName from '#lib/PersonName.svelte'
	import PostBody from '#lib/PostBody.svelte'
	import EditedMarker from '#lib/EditedMarker.svelte'
	import ReplyContext from '#lib/ReplyContext.svelte'
	import LinkCard from '#lib/LinkCard.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { applyLiveEvent, type LiveEvent } from '#lib/logical-live.ts'
	import { answeredPage, fetchThread, replyTarget } from '#lib/wedge.ts'
	import { isWeb } from '#lib/link.ts'
	import { enhance } from '$app/forms'
	import { invalidateAll } from '$app/navigation'
	import { confirmSubmit } from '#lib/confirm.ts'
	import { keepEvent, type Lens } from '#lib/lens.ts'
	import { AUDIT_CATEGORIES } from '#lib/logical-types.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	let live = $state<TimelineEntry[]>([])
	let edited = $state<Record<string, TimelineEntry>>({})
	// v2 remove is durable: entries land here so `posts` filters them out.
	let removed = $state<Set<string>>(new Set())
	const pageIds = $derived(new Set(data.timeline.map((p) => p.id)))
	const posts = $derived([...live, ...data.timeline].filter((p) => !removed.has(p.id)).map((p) => edited[p.id] ?? p))

	// Public river is lensless; the stream is a firehose, so every other tab
	// filters incoming SSE events client-side (same pattern as author/thread pages).
	const lens = $derived.by((): Lens | null => {
		if (data.tab === 'local') return { kind: 'source', source: 'local' }
		if (data.tab === 'federated') return { kind: 'feedType', feedType: 'instance' }
		if (data.tab === 'personal') return { kind: 'followed' }
		return null
	})

	// The logical-v2 durable stream (spec §5.7). The proxy translates journal
	// frames into upsert/remove/reset events carrying render-shape data; the
	// reducer inserts at immutable order, excludes river replies, and applies the
	// idempotent replyCounts overlay. Reset discards event-derived state and
	// refetches SSR — which mints a fresh journalCursor, so the effect re-runs and
	// reconnects from the new snapshot. Reads of posts/pageIds/lens happen inside
	// the async handler, so they are NOT effect dependencies (no reconnect churn).
	// ponytail: no hidden-tab visibility gate here (one connection per river page);
	// add it back if many-hidden-tab connection starvation resurfaces under v2.
	$effect(() => {
		// Only with a valid snapshot cursor: a discarded (fail-closed) river yields
		// none, so the stream stays closed until a reload gets a valid envelope —
		// avoiding a reset↔refetch loop against a broken core.
		if (!data.isFirstPage || !data.journalCursor) return
		const es = new EventSource(`/stream?v2=1&last=${encodeURIComponent(data.journalCursor)}`)
		// A barrier reset (governance/moderation/reconciliation changed ordinary
		// visibility) closes the stream and forces a fresh snapshot. Coalesce a
		// burst of resets onto ONE cooled-down refetch: otherwise each reset fires
		// an immediate full invalidateAll, and a cluster (e.g. approving several
		// federation sources, or a reconciliation pass) storms the page with
		// back-to-back reloads that also serialize with the user's own navigation.
		let resetCooldown: ReturnType<typeof setTimeout> | null = null
		const onFrame = (kind: 'upsert' | 'remove') => (e: Event) => {
			const msg = e as MessageEvent
			try {
				const d = JSON.parse(msg.data)
				const ev: LiveEvent =
					kind === 'upsert'
						? { kind: 'upsert', entry: d as TimelineEntry, rootReplyCount: d.rootReplyCount, threadRootId: d.threadRootId }
						: { kind: 'remove', id: d.id as string, rootReplyCount: d.rootReplyCount, threadRootId: d.threadRootId }
				const keep = ev.kind === 'upsert' ? !lens || keepEvent(ev.entry, lens) : true
				const r = applyLiveEvent({ live, edited, removed }, ev, { posts, pageIds, keep })
				live = r.live
				edited = r.edited
				removed = r.removed
			} catch {
				// ignore a malformed frame; a genuine contract break arrives as `reset`
			}
		}
		es.addEventListener('upsert', onFrame('upsert'))
		es.addEventListener('remove', onFrame('remove'))
		es.addEventListener('reset', () => {
			es.close()
			live = []
			edited = {}
			removed = new Set()
			// Coalesce: if a refetch is already scheduled, let it stand; otherwise
			// schedule one after a short cooldown. Bounds reloads to ~1/s under a
			// reset burst instead of one per reset.
			if (resetCooldown) return
			resetCooldown = setTimeout(() => {
				resetCooldown = null
				invalidateAll()
			}, 1000)
		})
		return () => {
			if (resetCooldown) clearTimeout(resetCooldown)
			es.close()
		}
	})

	// Group Textcasting peers by instance host: "which Textcasting authors is this instance hosting..."
	const peerHosts = $derived.by(() => {
		const counts = new Map<string, number>()
		for (const p of data.peers ?? []) {
			const host = p.feedUrl ? URL.parse(p.feedUrl)?.host : null
			if (host) counts.set(host, (counts.get(host) ?? 0) + 1)
		}
		return [...counts.entries()].map(([host, feeds]) => ({ host, feeds }))
	})

	// Open threads: post id → its flat thread snapshot. Root-only rivers never
	// show a resolved reply as its own card, so there is nothing to hide — we
	// iterate `posts` directly. Threads are snapshot-only; reload repairs.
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

<svelte:head><title>{data.site.name}</title></svelte:head>

<div class="shell">
	<aside class="tools" id="compose-desktop">
		{#if data.mustLogInToPost}
			<p class="auth-note">Guest posting is off here. <a href="/login">Log in</a> to post.</p>
		{:else}
			<ComposerDialog
				draftKey="compose"
				action="?tab={data.tab}&/compose"
				title="New post"
				submitLabel="Post"
				placeholder="what's happening?"
				pictures={data.me?.pictures}
			/>
		{/if}

		{#if data.me && !data.me.isAnonymous}
			<a class="reply-page" href="/reply">Reply to a web page</a>
			<details class="panel" open={!!form?.url}>
				<summary>Subscribe to a feed</summary>
				<form method="POST" action="?tab={data.tab}&/subscribe" class="add-remote">
					<label class="visually-hidden" for="sub-url">Address of a site or a feed</label>
					<input id="sub-url" name="url" value={form?.url ?? ''} type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="their-site.com" required />
					<!-- v2 derives the kind from the feed itself; the id makes a no-JS
					     resubmit replay the same command instead of subscribing twice. -->
					<input type="hidden" name="commandId" value={data.subscribeCommandId} />
					<button>Subscribe</button>
				</form>
			</details>
		{:else}
			<p class="auth-note">Register to add feeds.</p>
		{/if}
	</aside>

	<main>
		<h1 class="visually-hidden">Timeline</h1>

		<div class="page-head">
			<span class="kicker">{data.tabLabels[data.tab]} river</span>
			<h2>{data.tabSubtitles[data.tab]}</h2>
		</div>

		{#if data.coreDown}
			<p class="notice" role="alert">Can't load this page right now — try again shortly.</p>
		{/if}

		{#if data.addedFeed}
			<p class="notice confirm" role="status">Now following <strong>@{data.addedFeed}</strong>.</p>
		{:else if data.subscribed === 'added'}
			<p class="notice confirm" role="status">Subscribed — new items will appear in this river.</p>
		{:else if data.subscribed === 'pending'}
			<!-- Core's own neutral wording. The page never infers why. -->
			<p class="notice" role="status">This source is awaiting review.</p>
		{/if}

		{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
		{#if form?.answer}<FeedChoices answer={form.answer} url={form.url} commandId={data.subscribeCommandId} action="?tab={data.tab}&/subscribePicked" />{/if}
		{#if form?.outcomes}<SubscribeOutcomes outcomes={form.outcomes} />{/if}
		{#if data.heldFlash}<p class="notice confirm" role="status">Your post is waiting for review. Only you can see it.</p>{/if}
		{#if data.held?.length}
			<section class="held" aria-labelledby="held-h">
				<h3 id="held-h" class="label">Waiting for review</h3>
				<p class="field-hint">An admin approves new people once. Then these are published. Until then only you can see them.</p>
				<ul>
					{#each data.held as p, i (p.id)}
						<li>
							{#if p.page}<PageCard url={p.page.url} card={p.page.card} authorSrc={p.page.authorPhoto} pictureSrc={p.page.picture} />{/if}
							<!-- Plain text, never markdown: rendering unvetted posts here could block the
							     server, load a stranger's images, or hide where a link goes. -->
							<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrolls, so the keyboard must reach it) -->
							<pre class="held-text" tabindex="0" role="region" aria-label="Your waiting post {i + 1}">{p.content}</pre>
							<HeldPictures pictures={p.pictures} />
							{#if p.inReplyToId}<a class="source" href="/post/{p.inReplyToId}">in reply to</a>{/if}
							<form method="POST" action="?tab={data.tab}&/deleteHeld" class="unfollow-form" use:enhance>
								<input type="hidden" name="id" value={p.id} />
								<details class="confirm-gate">
									<summary class="danger-link">Delete</summary>
									<p class="field-hint">Delete this waiting post? This can't be undone.</p>
									<button type="submit" aria-label="Confirm delete your waiting post {i + 1}">Confirm delete</button>
								</details>
							</form>
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if data.tab === 'personal' && posts.length === 0 && !data.coreDown}
			<p class="notice">Your following river is empty — <a href="/u/{data.me?.user.handle}/following">follow people and feeds</a> to fill it.</p>
		{/if}

		<!-- Other sites read this list as a feed, so nothing else on the page may be an item. -->
		<ul class="timeline h-feed">
			{#each posts as post (post.id)}
				{@const answers = replyTarget(post)}
				{@const page = answeredPage(post)}
				<li class="post h-entry" class:remote={post.source === 'remote'}>
					<div class="byline">
						<span class="kind">{post.source}</span>
						{#if post.source === 'remote' && post.url}<span class="source-host">{URL.parse(post.url)?.hostname}</span>{/if}
						<a class={['permalink', post.source === 'local' && 'u-url']} href="/post/{post.id}"><RelativeTime datetime={post.publishedAt} published /></a>
						<EditedMarker {post} mf />
						<FeedIcon author={post.author} sourceFeedUrl={post.sourceFeedUrl} />
					</div>
					<div class="byline-name p-author h-card">
						<Avatar author={post.author} />
						<strong class="p-name">{post.author.displayName}</strong>
						{#if post.publisherId}
							<a class="handle u-url" id="by-{post.id}" href="/p/{encodeURIComponent(post.publisherId)}">{post.author.displayName}</a>
						{:else if post.author.handle}
							<PersonName class="handle u-url" id="by-{post.id}" handle={post.author.handle} />
						{/if}
					</div>
					{#if post.title}<h2 class="title p-name">{post.title}</h2>{/if}
					{#if page}<PageCard url={page} card={post.pageCard} mf />{:else if answers}<a class="u-in-reply-to" href={answers} hidden>in reply to</a>{/if}
					<PostBody {post} mf />
					<LinkCard {post} />
					<div class="actions">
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
						{#if post.source === 'remote' && isWeb(post.url)}<a class="source u-url" href={post.url} rel="noreferrer">{URL.parse(post.url)?.hostname ?? 'source'}</a>{/if}
						{#if post.source === 'local' && data.me?.user.id === post.author.id}
							<a class="edit" href="/post/{post.id}/edit">Edit</a>
						{/if}
						{#if post.source === 'local' && post.author.id === data.me?.user.id}
							<!-- Author's own removal: core's DELETE /posts/:id takes no body. -->
							<form method="POST" action="?tab={data.tab}&/deletePost" use:enhance={confirmSubmit('Remove this post? This can\'t be undone.')}>
								<input type="hidden" name="id" value={post.id} />
								<button class="danger-link" type="submit">Remove</button>
							</form>
						{:else if post.source === 'local' && data.me?.isAdmin}
							<!-- Admin removing someone else's post: core's DELETE /admin/posts/:id
							     REQUIRES {category, note?} — same moderation-category pattern as
							     admin/items/[id]'s Hide/Restore forms. -->
							<form method="POST" action="?tab={data.tab}&/deletePost" class="remove-admin" use:enhance={confirmSubmit('Remove this post? This can\'t be undone.')}>
								<input type="hidden" name="id" value={post.id} />
								<input type="hidden" name="asAdmin" value="1" />
								<label class="visually-hidden" for="remove-cat-{post.id}">Moderation category</label>
								<select id="remove-cat-{post.id}" name="category" required>
									{#each AUDIT_CATEGORIES as c (c)}<option value={c}>{c.replace(/_/g, ' ')}</option>{/each}
								</select>
								<label class="visually-hidden" for="remove-note-{post.id}">Note (optional)</label>
								<input id="remove-note-{post.id}" name="note" placeholder="note (optional)" />
								<button class="danger-link" type="submit">Remove</button>
							</form>
						{/if}
					</div>
					{#if expanded[post.id]}
						<ReplyTree thread={expanded[post.id]} parentId={post.id} />
					{/if}
				</li>
			{/each}
		</ul>

		{#if data.nextCursor}
			<a class="older" href="/?tab={data.tab}&before={encodeURIComponent(data.nextCursor)}">Older posts</a>
		{/if}
	</main>

	<aside class="meta">
		<details class="panel" open>
			<summary>About</summary>
			<p>
				RSC — Really Simple Conversations — is a feeds-native social timeline: people who post here
				and people who post on their own site are equal citizens. Everything travels as RSS — posts,
				replies, whole conversations — so following, threading, and federation work with nothing but
				open feeds.
			</p>
			<p>
				Inspired by Dave Winer's
				<a href="https://textcasting.org" rel="noreferrer">Textcasting</a> and
				<a href="https://github.com/scripting/rss.chat" rel="noreferrer">rss.chat</a>.
			</p>
			<p><a href="https://github.com/rmdes/rsc" rel="noreferrer">Source &amp; docs</a></p>
		</details>

		<details class="panel" open>
			<summary>Feed</summary>
			<p class="feed-widget">
				<a class="feed-badge" href="/users/rss.xml" target="_blank" rel="noreferrer" aria-label="All posts — RSS feed">
					<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
						<circle cx="2.5" cy="13.5" r="2" />
						<path d="M0 6.5v2.5a7 7 0 0 1 7 7h2.5A9.5 9.5 0 0 0 0 6.5z" />
						<path d="M0 1v2.5A12.5 12.5 0 0 1 12.5 16H15A15 15 0 0 0 0 1z" />
					</svg>
				</a>
				<a href="/users/rss.xml" target="_blank" rel="noreferrer">All posts · RSS</a>
			</p>
		</details>

		{#if peerHosts.length}
			<details class="panel" open>
				<summary>Connected instances</summary>
				<!-- Approved federation instances only (v2 governance plane) —
				     instances that thread and interop with us. -->
				<ul class="peer-list">
					{#each peerHosts as p (p.host)}
						<li>
							<a href="https://{p.host}/" rel="noreferrer">{p.host}</a>
							<span class="badge-kind">{p.feeds} {p.feeds === 1 ? 'feed' : 'feeds'}</span>
						</li>
					{/each}
				</ul>
			</details>
		{/if}
	</aside>
</div>

<style>
	/* Closer to the composer than to the next section, and 44px to hit. */
	.reply-page { margin-block: calc(-1 * var(--space-md)); padding-block: 11px; font-size: 0.875rem; }
	.held { border-top: 2px solid var(--color-divider); padding-top: var(--space-md); margin-bottom: var(--space-lg); }
	.held ul { list-style: none; margin: var(--space-md) 0 0; padding: 0; display: grid; gap: var(--space-md); }
	.held li { display: grid; gap: var(--space-sm); }
	.held .source { color: var(--color-accent-text); font-size: 0.8125rem; }
	.held summary { padding: var(--space-3) 0; }
	.held button { min-height: 44px; margin-top: var(--space-sm); }
</style>
