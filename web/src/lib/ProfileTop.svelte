<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ProfileTop } from './server/profile.ts'
	import type { Outcome } from './server/subscribe-picked.ts'
	import Blogrolls from './Blogrolls.svelte'
	import ProfileHeader from './ProfileHeader.svelte'
	import ProfileTabs from './ProfileTabs.svelte'
	import SubscribeOutcomes from './SubscribeOutcomes.svelte'

	// The pages Following, Feeds and Channels: who it is, the tabs, and what an action answered. top is missing while core is down.
	let { top, handle, on, title, isWaiting = false, form, children }: {
		top?: ProfileTop
		handle: string
		on: 'following' | 'feeds' | 'channels'
		title: string
		isWaiting?: boolean
		form: { error?: string; done?: string; outcomes?: Outcome[] } | null
		children: Snippet
	} = $props()
</script>

<svelte:head><title>@{handle}: {title}</title></svelte:head>
<div class="lens">
	{#if top}
		<Blogrolls {handle} channels={top.stats.channels} />
		<ProfileHeader short {handle} displayName={top.displayName} profile={top.stats.profile} picture={top.picture} following={top.following} followers={top.stats.followers} hasFeeds={!(top.isOwner && isWaiting)} />
		<ProfileTabs {handle} stats={top.stats} {on} hasChannels={top.isOwner && top.isMember} />
	{:else}
		<h1>@{handle}</h1>
		<p class="notice" role="alert">Can't load this page right now. Try again shortly.</p>
	{/if}
	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
	{#if form?.outcomes}<SubscribeOutcomes outcomes={form.outcomes} />{/if}
	{#if form?.done}<p class="notice confirm" role="status">{form.done}</p>{/if}
	{#if top}{@render children()}{/if}
</div>
