<script lang="ts">
	import { afterNavigate, goto } from '$app/navigation'
	import { page } from '$app/state'
	import { onMount } from 'svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { composer } from '#lib/composer.svelte.ts'
	import { POST_TYPES, typeOf, typesFor } from '#lib/post-types.ts'
	import { listSaved, pathOnly, reached, shortTitle } from '#lib/saved.ts'
	import { CUT, isId } from '#lib/share.ts'
	import { getWho } from '#lib/who.ts'

	// What the service worker shows for a page that was never opened. It is kept without its query.
	const from = $derived(pathOnly(page.url.searchParams.get('from')))
	let heading = $state("You're offline")
	let kept = $state.raw<Awaited<ReturnType<typeof listSaved>>>()
	const site = $derived(page.data.site?.name ?? 'RSC')

	// A share, or New, without an answer (service-worker/rules.ts). Anybody can write such a link: it only fills in.
	const asked = $derived.by(() => {
		const q = page.url.searchParams, draft = q.get('draft'), type = typeOf(q.get('type')), { about } = POST_TYPES[type]
		if (isId(draft)) return { draft }
		return q.has('type') ? { type, to: (about && q.get('to')) || undefined, text: (!about && q.get('text')) || undefined, cut: (!about && !!q.get('text') && q.has('cut')) || undefined, lost: q.has('lost') || undefined } : null
	})
	const who = getWho()
	// While it is not known who this is, New waits by itself.
	// What a member may do in general, New offers even if this type is not there.
	const member = $derived(!!who().me && !who().me!.isAnonymous && !who().me!.isWaiting)
	const may = $derived(!!asked && (who().unknown || member || (!who().mustLogInToPost && typesFor(who().me).includes('draft' in asked ? 'photo' : asked.type))))
	const words = $derived(!asked || 'draft' in asked ? undefined : (asked.to ?? asked.text))
	// `to`, for page.url stays as it was: this runs again for the address without its query.
	afterNavigate(({ to }) => {
		if (!asked || !may || !to?.url.search) return
		composer.ask = asked
		void goto('/offline', { shallow: true, replace: true }) // once: a reload would open it again
	})

	onMount(() => {
		const look = async () => void (heading = !navigator.onLine ? "You're offline" : (await reached()) ? "You're connected" : 'RSC does not answer')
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
	{#if asked && !may}
		<p>{who().me?.isWaiting ? 'This comes with your approval.' : "Log in when you're connected to post this."}</p>
		{#if 'draft' in asked && (!who().me || who().me?.isAnonymous)}<p>Your pictures are in Drafts when you have logged in.</p>{/if}
		{#if words}
			{#if 'cut' in asked && asked.cut}<p class="notice" role="status">{CUT}</p>{/if}
			<div class="field">
				<label for="shared">Copy it before you leave this page.</label>
				<textarea id="shared" rows="4" readonly>{words}</textarea>
			</div>
		{/if}
	{/if}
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
