<script lang="ts">
	import { untrack } from 'svelte'
	import MarkdownComposer from '#lib/MarkdownComposer.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import { bookmarklet } from '#lib/link.ts'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const refused = $derived(data.looked?.kind === 'refused' ? data.looked : null)
	const found = $derived(data.looked && data.looked.kind !== 'refused' ? data.looked : null)
	const url = $derived(found?.kind === 'card' ? found.card.url : (found?.url ?? ''))

	// A refused reply comes back with its text.
	let content = $state(untrack(() => form?.content ?? ''))

	// Set once mounted: without JavaScript the bookmark could do nothing.
	let js = $state(false)
	$effect(() => {
		js = true
	})
</script>

<svelte:head><title>Reply to a web page — {data.site.name}</title></svelte:head>

<div class="lens">
	<header class="page-head">
		<span class="kicker">Reply</span>
		<h1>Reply to a web page</h1>
	</header>

	<div class="page">
		{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
		{#if form?.content && !found}
			<!-- The session or the server went away: no form here, but the text must not be lost. -->
			<div class="field">
				<label for="kept">Your reply, not published. Copy it before you leave this page.</label>
				<textarea id="kept" rows="6" readonly>{form.content}</textarea>
			</div>
		{/if}

		{#if data.who === 'out'}
			<p>Log in first, then open this page again.</p>
			<p><a class="btn" href="/login" target="_blank" rel="noopener">Log in in a new tab</a></p>
		{:else if data.who === 'guest'}
			<p>Register to reply to pages on other sites.</p>
			<p><a class="btn" href="/register">Register</a></p>
		{:else if found}
			<div class="answered">
				{#if found.kind === 'card'}
					<PageCard {url} card={found.card} authorSrc={found.authorPhoto} pictureSrc={found.picture} />
				{:else}
					<PageCard {url} />
					<p class="notice" role="status">{found.why} You can still publish: the address is shown.</p>
				{/if}
				<p class="after">
					<a href="/reply">Use another address</a>
					{#if found.kind === 'card'}<span class="hint">RSC read this page once. The card stays as you see it here.</span>{/if}
				</p>
			</div>

			<!-- No use:enhance: after a refusal load has to run again, or the page keeps a card that is gone. -->
			<form method="POST" action="?to={encodeURIComponent(data.to)}&/publish" class="composer">
				{#if found.kind === 'card'}<input type="hidden" name="card" value={found.card.id} />{:else}<input type="hidden" name="url" value={url} />{/if}
				<div class="write" role="group" aria-labelledby="your-reply">
					<span id="your-reply" class="name">Your reply</span>
					<MarkdownComposer placeholder="write a reply" bind:value={content} />
				</div>
				<div class="send">
					<button>Publish reply</button>
					<p class="hint">If {URL.parse(url)?.hostname} takes webmentions, RSC tells it about your reply.</p>
				</div>
			</form>
		{:else}
			<!-- Reload: only a real page load reads the page, see load. -->
			<form method="GET" action="/reply" data-sveltekit-reload class="ask">
				<div class="row">
					<div class="address">
						<label for="to" class="name">Address of the page</label>
						<input id="to" name="to" type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://" value={data.to} required aria-invalid={refused ? 'true' : undefined} aria-describedby={refused ? 'to-why to-hint' : 'to-hint'} />
					</div>
					<button>Read the page</button>
				</div>
				{#if refused}<p id="to-why" class="error" role="alert">{refused.why}</p>{/if}
				<p id="to-hint" class="hint">RSC reads the page and shows you what it found. Nothing is published yet.</p>
			</form>

			{#if js}
				<section>
					<h2>Reply from any page you are reading</h2>
					<p class="hint">Drag this button to your bookmarks bar. Click it on any page, and you arrive here with that page filled in.</p>
					<a class="bookmark" href={bookmarklet(data.origin)} onclick={(e) => e.preventDefault()}>Reply on RSC</a>
				</section>
			{/if}
		{/if}
	</div>
</div>

<style>
	.lens h1 { font-size: 2.625rem; }
	.page { display: grid; grid-template-columns: minmax(0, 47.5rem); gap: var(--space-lg); padding-block: var(--space-lg) var(--space-xl); }
	.page p { margin: 0; }
	.name { font-size: 0.875rem; font-weight: 600; }
	.hint { color: var(--color-secondary); font-size: 0.875rem; }
	.answered, .ask { display: grid; gap: var(--space-3); }
	.page .after { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-md); margin-top: calc(-1 * var(--space-sm)); font-size: 0.875rem; }
	.after a { padding-block: var(--space-3); }
	.btn { text-decoration: none; }
	.row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--space-3); }
	.address { flex: 1 1 20rem; min-width: 0; }
	.address, .write { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
	.address input { min-height: 44px; font-size: 1rem; }
	.btn, .row button, .send button { min-height: 44px; padding-inline: 18px; font-size: 0.9375rem; }
	.send { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3) 20px; margin-top: var(--space-sm); }
	section { display: grid; justify-items: start; gap: var(--space-3); border-top: 2px solid var(--color-divider); padding-top: var(--space-md); }
	section h2 { font-size: 1.25rem; }
	.bookmark { display: inline-flex; align-items: center; min-height: 44px; padding-inline: var(--space-md); border: 1px solid var(--color-foreground); color: var(--color-foreground); font-weight: var(--font-heading-weight); text-decoration: none; }
	.bookmark:hover { background: color-mix(in srgb, var(--color-foreground) 7%, transparent); }
	@media (max-width: 767px) { .lens h1 { font-size: 1.875rem; } }
</style>
