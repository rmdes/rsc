<script lang="ts">
	import { page } from '$app/state'
	import { onMount } from 'svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { listSaved, pathOnly, reached, shortTitle } from '#lib/saved.ts'

	// What the service worker shows for a page that was never opened. It is kept without its query.
	const from = $derived(pathOnly(page.url.searchParams.get('from')))
	let connected = $state(false)
	let kept = $state.raw<Awaited<ReturnType<typeof listSaved>>>()
	const heading = $derived(connected ? "You're connected" : "You're offline")
	const site = $derived(page.data.site?.name ?? 'RSC')

	onMount(() => {
		const look = async () => void (connected = navigator.onLine && (await reached()))
		void look()
		void listSaved().then((all) => (kept = all))
		const all = ['online', 'offline', 'visibilitychange']
		for (const e of all) addEventListener(e, look)
		return () => all.forEach((e) => removeEventListener(e, look))
	})
</script>

<svelte:head>
	<title>{heading} — {site}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="lens">
	<header class="page-head">
		<h1>{heading}</h1>
		<p>
			{#if from}<a href={from}>Try again</a>{/if}
			<a href="/">Back to the timeline</a>
		</p>
	</header>
	{#if kept}
		<h2>What you can read</h2>
		{#if kept.length}
			<ul>
				{#each kept as { href, title, at } (href)}
					<li><a {href}>{shortTitle(href, title, site, page.data.tabLabels)}</a> <span><RelativeTime datetime={at} /></span></li>
				{/each}
			</ul>
		{:else}
			<p>Nothing is kept yet. Pages you open are kept here.</p>
		{/if}
	{/if}
</div>

<style>
	p { display: flex; flex-wrap: wrap; gap: 0 var(--space-lg); }
	p a { align-content: center; min-height: 44px; }
	ul { max-width: 41rem; margin: 0; padding: 0; list-style: none; }
	li { display: flex; align-items: center; gap: var(--space-md); border-top: 1px solid var(--color-border); }
	li a { flex: 1; min-width: 0; min-height: 44px; align-content: center; padding-block: var(--space-sm); overflow-wrap: anywhere; }
	li span { flex: none; color: var(--color-secondary); font-size: var(--text-sm); }
</style>
