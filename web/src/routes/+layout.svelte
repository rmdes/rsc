<script lang="ts">
	import '../app.css';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutData } from './$types';
	import ComposerDialog from '#lib/ComposerDialog.svelte'
	import AccountMenu from '#lib/AccountMenu.svelte'
	import { TABS } from '#lib/tabs.ts'
	import { barColours } from '#lib/look.ts'
	import Offline from '#lib/Offline.svelte'
	import Player from '#lib/Player.svelte'
	import MetaTags from '#lib/MetaTags.svelte'
	import { lastKnown } from '#lib/known.ts'
	import { page } from '$app/state'
	import { afterNavigate, goto } from '$app/navigation'
	import { loadDraft, saveDraft } from '#lib/draft.ts'

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	// For writing: whoever it was before, while core does not answer.
	const known = lastKnown<Pick<LayoutData, 'me' | 'mustLogInToPost' | 'copies'>>();
	const who = $derived(known(data.meUnknown, { me: data.me, mustLogInToPost: data.mustLogInToPost, copies: data.copies }));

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

	// Connected sites, by the addresses of their members' feeds. Only the timeline loads them.
	const sites = $derived([...new Set(((page.data.peers ?? []) as { feedUrl?: string | null }[]).flatMap((p) => URL.parse(p.feedUrl ?? '')?.host ?? []))]);
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<link rel="manifest" href="/manifest.webmanifest" />
	<!-- An iPhone takes these before what the manifest says. -->
	<link rel="apple-touch-icon" href={data.appIcon} />
	<meta name="apple-mobile-web-app-title" content={data.site.name} />
	{#each barColours(data.look) as colour, i (i)}<meta name="theme-color" content={colour} media="(prefers-color-scheme: {i ? 'dark' : 'light'})" />{/each}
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
			<a href="/?tab={t}" title={data.tabSubtitles[t]} aria-current={page.url.pathname === '/' && data.tab === t ? 'page' : undefined}>{data.tabLabels[t]}</a>
		{/each}
		{#if data.me && !data.me.isAnonymous}
			<a href="/for-you" aria-current={page.url.pathname === '/for-you' ? 'page' : undefined} aria-label={forYouNew ? `For you, ${forYouNew} new` : undefined}
				>For you{#if forYouNew}<span class="nav-count">{forYouNew}</span>{/if}</a>
			<!-- Only while some wait: the account menu has it always. -->
			{#if waiting}
				<a href="/settings/interactions" aria-current={page.url.pathname === '/settings/interactions' ? 'page' : undefined} aria-label={`Interactions, ${waiting} waiting`}
					>Interactions<span class="nav-count">{waiting}</span></a>
			{/if}
		{/if}
	</div>
	{#if !who?.mustLogInToPost}
		<!-- Write, reply to a web page, subscribe. Without JavaScript the link leads to the plain forms of the
		     timeline page. -->
		<ComposerDialog link="/new" action="/?tab={data.tab}&/compose" me={who?.me ?? null} copies={who?.copies} unknown={!who} />
	{/if}
	<AccountMenu me={data.me} accounts={data.accounts} registrationOpen={data.registrationOpen} />
</nav>

<Offline member={!who ? null : who.me && !who.me.isAnonymous ? who.me.user.id : ''} writes={!who?.mustLogInToPost} />

{@render children()}

<Player />

<footer class="site-footer">
	<a href="/about">About</a>
	<a href="/users/rss.xml">All posts as a feed</a>
	<a href="https://github.com/rmdes/rsc">Source</a>
	{#if sites.length}
		<span class="sites">Connected sites: {#each sites as host (host)}<a href="https://{host}/" rel="noreferrer">{host}</a>{/each}</span>
	{/if}
</footer>
