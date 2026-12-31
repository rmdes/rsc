<script lang="ts">
	import '../app.css';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutData } from './$types';
	import ComposerDialog from '#lib/ComposerDialog.svelte'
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

	// A reply to a web page was published (reply/+page.server.ts). Anybody can write a link with
	// the mark, so only a draft that was sent goes.
	afterNavigate(({ to }) => {
		if (!to?.url.searchParams.has('replied')) return;
		if (loadDraft('reply-page', 'tab').sent) saveDraft('reply-page', {}, 'tab');
		const url = new URL(to.url);
		url.searchParams.delete('replied');
		goto(url, { shallow: true, replace: true });
	});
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
	<a class="nav-brand" href="/">{data.site.name}</a>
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
	<!-- Phones only, on every page: write, reply to a web page, subscribe. Without JavaScript it
	     leads to the front page's rail, which shows itself when addressed (.tools:target, app.css). -->
	{#if !data.mustLogInToPost}
		<ComposerDialog link="/#compose" action="/?tab={data.tab}&/compose" pictures={data.me?.pictures} member={!!data.me && !data.me.isAnonymous} />
	{/if}
	<AccountMenu me={data.me} accounts={data.accounts} registrationOpen={data.registrationOpen} />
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
