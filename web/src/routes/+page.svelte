<script lang="ts">
	import AppLinks from '#lib/AppLinks.svelte'
	import Channels from '#lib/Channels.svelte'
	import { channelHref, FOLLOWING } from '#lib/channels.ts'
	import type { PageData, ActionData } from './$types'
	import type { TimelineEntry } from '#lib/types.ts'
	import HeldPictures from '#lib/HeldPictures.svelte'
	import FeedChoices from '#lib/FeedChoices.svelte'
	import SubscribeForm from '#lib/SubscribeForm.svelte'
	import SubscribeOutcomes from '#lib/SubscribeOutcomes.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import Post from '#lib/Post.svelte'
	import Icon from '#lib/Icon.svelte'
	import Views from '#lib/Views.svelte'
	import LeftCopies from '#lib/LeftCopies.svelte'
	import MissedCopies from '#lib/MissedCopies.svelte'
	import { applyLiveEvent, type LiveEvent } from '#lib/logical-live.ts'
	import { openThreads } from '#lib/threads.svelte.ts'
	import { enhance } from '$app/forms'
	import { invalidate, invalidateAll } from '$app/navigation'
	import { isQuiet, keepEvent } from '#lib/lens.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const chosen = $derived(data.following?.chosen ?? null)
	// The address of this list, for its forms and its next page.
	const here = $derived(data.tab === 'personal' ? channelHref(chosen) : `/?tab=${data.tab}`)

	let live = $state<TimelineEntry[]>([])
	let edited = $state<Record<string, TimelineEntry>>({})
	// v2 remove is durable: entries land here so `posts` filters them out.
	let removed = $state<Set<string>>(new Set())
	// Another list: nothing that came into the one before.
	let was: string | undefined
	$effect.pre(() => {
		if (was !== undefined && was !== here) {
			live = []
			edited = {}
			removed = new Set()
		}
		was = here
	})
	// After one's own post the stream can be faster than the page's data, which then has it too.
	const pageIds = $derived(new Set(data.timeline.map((p) => p.id)))
	const posts = $derived([...live.filter((p) => !pageIds.has(p.id)), ...data.timeline].filter((p) => !removed.has(p.id)).map((p) => (edited[p.id] ? { ...edited[p.id], numbers: p.numbers, unread: p.unread } : p))) // the stream has neither

	// The logical-v2 durable stream (spec §5.7). The proxy translates journal
	// frames into upsert/remove/reset events carrying render-shape data; the
	// reducer inserts at immutable order, excludes river replies, and applies the
	// idempotent replyCounts overlay. Reset discards event-derived state and
	// refetches SSR — which mints a fresh journalCursor, so the effect re-runs and
	// reconnects from the new snapshot. Reads of posts/pageIds/tab happen inside
	// the async handler, so they are NOT effect dependencies (no reconnect churn).
	// ponytail: no hidden-tab visibility gate here (one connection per river page);
	// add it back if many-hidden-tab connection starvation resurfaces under v2.
	// Something came for Following: the numbers, and in a channel its posts, are read again. Not at each post, and only for somebody who looks.
	let asked = 0
	let soon: ReturnType<typeof setTimeout> | undefined
	function readSoon() {
		if (soon || !data.following) return
		soon = setTimeout(async () => {
			if (document.visibilityState === 'hidden') await new Promise((seen) => document.addEventListener('visibilitychange', seen, { once: true }))
			asked = Date.now()
			soon = undefined
			void invalidate(FOLLOWING)
		}, Math.max(1000, asked + 30_000 - Date.now()))
	}
	$effect(() => () => clearTimeout(soon))

	$effect(() => {
		// Only with a valid snapshot cursor: a discarded (fail-closed) river yields
		// none, so the stream stays closed until a reload gets a valid envelope —
		// avoiding a reset↔refetch loop against a broken core.
		if (!data.isFirstPage || !data.journalCursor) return
		const es = new EventSource(`/stream?last=${encodeURIComponent(data.journalCursor)}`)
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
					kind === 'upsert' && !isQuiet(d as TimelineEntry, data.tab)
						? { kind: 'upsert', entry: d as TimelineEntry, rootReplyCount: d.rootReplyCount, threadRootId: d.threadRootId }
						: { kind: 'remove', id: d.id as string, rootReplyCount: d.rootReplyCount, threadRootId: d.threadRootId }
				// The stream carries everything, so each tab keeps only its own.
				if (ev.kind === 'upsert' && data.following && keepEvent(ev.entry, 'personal') && !ev.entry.inReplyToPostId) readSoon()
				// What is in a channel only core knows.
				const keep = ev.kind === 'upsert' ? !chosen && keepEvent(ev.entry, data.tab) : true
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

	// Open threads: post id → its flat thread snapshot. Root-only rivers never
	// show a resolved reply as its own card, so there is nothing to hide — we
	// iterate `posts` directly. Threads are snapshot-only; reload repairs.
	const threads = openThreads()
</script>

<svelte:head><title>{data.site.name}</title></svelte:head>
<!-- Some people type only the address of the site. -->
<AppLinks />

<main class="wide">
	<h1 class="visually-hidden">{data.tabLabels[data.tab]}</h1>

	{#if data.coreDown}
		<p class="notice" role="alert">Can't load this page right now — try again shortly.</p>
	{/if}

	{#if data.addedFeed}
		<p class="notice confirm" role="status">Now following <strong>@{data.addedFeed}</strong>.</p>
	{:else if data.subscribed === 'added'}
		<p class="notice confirm" role="status">Subscribed — new items will appear in this timeline.</p>
	{:else if data.subscribed === 'pending'}
		<!-- Core's own neutral wording. The page never infers why. -->
		<p class="notice" role="status">This source is awaiting review.</p>
	{/if}

	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
	{#if form?.answer}<FeedChoices answer={form.answer} url={form.url} commandId={data.subscribeCommandId} action="{here}&/subscribePicked" channels={'channel' in form && form.channel ? [String(form.channel)] : []} />{/if}
	{#if form?.outcomes}<SubscribeOutcomes outcomes={form.outcomes} />{/if}
	<LeftCopies left={form && 'left' in form ? form.left : data.left} />
	<MissedCopies missed={data.missedCopies} />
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
						{#if p.title}<strong>{p.title}</strong>{/if}
						<pre class="held-text" tabindex="0" role="region" aria-label="Your waiting post {i + 1}">{p.content}</pre>
						<HeldPictures pictures={p.pictures} />
						{#if p.inReplyToId}<a class="source" href="/post/{p.inReplyToId}">in reply to</a>{/if}
						<form method="POST" action="{here}&/deleteHeld" class="unfollow-form" use:enhance>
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

	{#if chosen && posts.length === 0}
		<p class="notice">Nothing here yet. {#if chosen === 'people'}<a href="/u/{data.me?.user.handle}/following">Follow people</a>{:else}<a href="/u/{data.me?.user.handle}/feeds?select=some">Put feeds into this channel</a>{/if}.</p>
	{:else if data.tab === 'personal' && posts.length === 0 && !data.coreDown}
		<p class="notice">Your timeline is empty — <a href="/u/{data.me?.user.handle}/following">follow people</a> or <a href="/u/{data.me?.user.handle}/feeds">subscribe to feeds</a> to fill it.</p>
	{/if}

	{#if data.following}<Channels {...data.following} manage="/u/{data.me?.user.handle}/channels" />{/if}
	<Views place={data.tab}>
		{#snippet beside()}
			<details class="add-feed" open={!!form?.url}>
				<summary><Icon name="feed" /><span>Add a feed</span></summary>
				<div>
					{#if data.me && !data.me.isAnonymous}
						<SubscribeForm id="sub-url" action="{here}&/subscribe" commandId={data.subscribeCommandId} url={form?.url} channels={data.following?.channels.filter((c) => c.kind !== 'people')} channel={form && 'channel' in form && form.channel ? String(form.channel) : chosen && chosen !== 'people' ? chosen : ''} />
					{:else}
						<p class="auth-note"><a href="/register">Register</a> to add feeds.</p>
					{/if}
				</div>
			</details>
		{/snippet}
		{#snippet children(view)}
			<!-- Other sites read this list as a feed, so nothing else on the page may be an item. -->
			<ul class={['timeline h-feed', view]}>
				{#each posts as post (post.id)}
					<Post {post} {view} why={data.tab === 'personal' && post.byTag ? { text: 'You follow', tag: post.byTag, isNew: false } : null} mf="entry" me={data.me} remove="{here}&/deletePost" replies={threads.of(post)} />
				{/each}
			</ul>
		{/snippet}
	</Views>

	{#if data.nextCursor}
		<a class="older" href="{here}&before={encodeURIComponent(data.nextCursor)}">Older posts</a>
	{/if}
</main>

<style>
	.held { max-width: var(--column); margin: 0 0 var(--space-xl); padding: var(--space-md); border-radius: var(--radius-lg); background: var(--color-surface); }
	.held ul { list-style: none; margin: var(--space-md) 0 0; padding: 0; display: grid; gap: var(--space-md); }
	.held li { display: grid; gap: var(--space-sm); }
	.held .source { color: var(--color-accent); font-size: var(--text-xs); }
	.held summary { padding: var(--space-3) 0; }
	.held button { min-height: 44px; margin-top: var(--space-sm); }
</style>
