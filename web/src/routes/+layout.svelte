<script lang="ts">
	import '../app.css';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutData } from './$types';
	import { tick } from 'svelte';
	import ComposerDialog from '#lib/ComposerDialog.svelte'
	import SubscribeForm from '#lib/SubscribeForm.svelte'
	import AccountMenu from '#lib/AccountMenu.svelte'
	import { TABS } from '#lib/tabs.ts'
	import MetaTags from '#lib/MetaTags.svelte'
	import { page, updated } from '$app/state'
	import { afterNavigate, goto } from '$app/navigation'
	import { loadDraft, saveDraft } from '#lib/draft.ts'

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	// Core counts what is new up to 100.
	const upTo99 = (n: number | null | undefined) => (n ? (n > 99 ? '99+' : String(n)) : null);
	const forYouNew = $derived(upTo99(data.me?.forYouNew));
	const waiting = $derived(upTo99(data.me?.waitingResponses));

	// This layout persists across SvelteKit's client-side navigation, so a
	// native <details>'s open/closed state otherwise survives a route change —
	// close it whenever the actual page changes (a river link was clicked).
	// Keyed on pathname+search, not the full href: opening the mobile composer
	// only changes the #compose hash on the SAME page and must not close this.
	let menuOpen = $state(false);
	const routeKey = $derived(page.url.pathname + page.url.search);
	$effect(() => {
		routeKey;
		menuOpen = false;
	});

	// A reply to a web page was published (reply/+page.server.ts). Anybody can write a link with
	// the mark, so only a draft that was sent goes.
	afterNavigate(({ to }) => {
		if (!to?.url.searchParams.has('replied')) return;
		if (loadDraft('reply-page', 'tab').sent) saveDraft('reply-page', {}, 'tab');
		const url = new URL(to.url);
		url.searchParams.delete('replied');
		goto(url, { shallow: true, replace: true });
	});

	// The New Post link's href="#compose" is a no-JS fallback (the browser's
	// native fragment-reveal algorithm auto-expands an ancestor <details> —
	// but that's inconsistently supported and was the "sometimes it just
	// doesn't open" bug). With JS available, open the menu explicitly instead.
	async function openComposer(e: MouseEvent) {
		e.preventDefault();
		menuOpen = true;
		await tick();
		document.getElementById('compose')?.scrollIntoView({ block: 'start' });
	}
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<!-- Feed autodiscovery: a reader given ANY page of this site finds the
	     all-users firehose. Not on an author's page: readers take the first link, this
	     head comes before the page's own, and the author's feed is the one meant. -->
	{#if page.route.id !== '/u/[handle]'}
		<link rel="alternate" type="application/rss+xml" title="All posts" href="/users/rss.xml" />
	{/if}
</svelte:head>

<MetaTags meta={page.data.meta} site={data.site} url={page.url} />

<nav class="nav" aria-label="Main">
	<a class="nav-brand" href="/">RSC</a>
	<div class="nav-tabs">
		{#each TABS as t (t)}
			<a href="/?tab={t}" aria-current={page.url.pathname === '/' && data.tab === t ? 'page' : undefined}>{data.tabLabels[t]}</a>
		{/each}
		{#if data.me && !data.me.isAnonymous}
			<a href="/for-you" aria-current={page.url.pathname === '/for-you' ? 'page' : undefined} aria-label={forYouNew ? `for you, ${forYouNew} new` : undefined}
				>for you{#if forYouNew}<span class="nav-count">{forYouNew}</span>{/if}</a>
			<!-- Only while some wait: the account menu has it always. -->
			{#if waiting}
				<a href="/settings/interactions" aria-current={page.url.pathname === '/settings/interactions' ? 'page' : undefined} aria-label={`interactions, ${waiting} waiting`}
					>interactions<span class="nav-count">{waiting}</span></a>
			{/if}
		{/if}
	</div>
	{#if page.url.pathname === '/'}
		<!-- Mobile-only shortcut: below 768px there's no persistently-visible
		     composer to jump to, so this opens the mobile menu's own #compose
		     group directly (see openComposer above). Hidden by CSS at 768px+,
		     where the .tools sidebar composer is already on-screen — see
		     .nav .new-post-mobile in app.css. -->
		<a class="spacer btn new-post-mobile" href="#compose" onclick={openComposer}>New post</a>
	{/if}
	<AccountMenu me={data.me} accounts={data.accounts} registrationOpen={data.registrationOpen} />

	{#if page.url.pathname === '/'}
		<details class="nav-menu" bind:open={menuOpen}>
			<summary class="nav-menu-toggle">Menu</summary>

			<div class="nav-menu-panel">
				<div class="nav-menu-group" id="compose">
					<h6>New post</h6>
					{#if data.mustLogInToPost}
						<p class="auth-note">Guest posting is off here. <a href="/login">Log in</a> to post.</p>
					{:else}
						<ComposerDialog action="?tab={data.tab}&/compose" pictures={data.me?.pictures} />
					{/if}
					{#if data.me && !data.me.isAnonymous}
						<div class="nav-menu-list"><a href="/reply">Reply to a web page</a></div>
					{/if}
				</div>
				<div class="nav-menu-group">
					<h6>Subscribe to a feed</h6>
					{#if data.me && !data.me.isAnonymous}
						<SubscribeForm id="menu-sub-url" action="?tab={data.tab}&/subscribe" commandId={data.subscribeCommandId} url={page.form?.url} />
					{:else}
						<p class="auth-note">Register to add feeds.</p>
					{/if}
				</div>
			</div>
		</details>
	{/if}
</nav>

<!-- A page left open keeps the version it was loaded with. SvelteKit looks for a newer one on every
     load, when the tab is looked at again, and once an hour. It never reloads by itself: somebody may
     be writing. -->
<div class="update" role="status">
	{#if updated.current}<p>RSC was updated. <button type="button" onclick={() => location.reload()}>Reload</button> to get the new version.</p>{/if}
</div>

{@render children()}

<footer class="site-footer">
	<a href="/about">About</a>
	<a href="/users/rss.xml">Feed</a>
	<a href="https://github.com/rmdes/rsc">Source</a>
</footer>
