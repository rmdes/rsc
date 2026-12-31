<script lang="ts">
	import { untrack } from 'svelte'
	import PictureFields from '#lib/PictureFields.svelte'
	import CopyTicks from '#lib/CopyTicks.svelte'
	import MarkdownComposer from '#lib/MarkdownComposer.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import { restoredText, saveDraft } from '#lib/draft.ts'
	import { bookmarklet } from '#lib/link.ts'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const refused = $derived(data.looked?.kind === 'refused' ? data.looked : null)
	const found = $derived(data.looked?.kind === 'card' || data.looked?.kind === 'bare' ? data.looked : null)
	const nowPost = $derived(data.looked?.kind === 'post' ? data.looked.id : null)
	const url = $derived(found?.kind === 'card' ? found.card.url : (found?.url ?? ''))

	const next = $derived(!form?.again || !found ? '' : found.kind === 'card' ? 'Look at the card, then publish.' : 'You can still publish: the address is shown.')

	// One draft for this tab, whatever the address. A refused reply comes back with its text, which goes first.
	const refusedText = untrack(() => form?.content)
	let content = $state(refusedText ?? '')
	// Set once mounted: without JavaScript there is no draft, and the bookmark could do nothing.
	let js = $state(false)
	$effect(() => {
		content = restoredText('reply-page', untrack(() => content), refusedText, 'tab')
		js = true
	})
	$effect(() => {
		if (js) saveDraft('reply-page', { content }, 'tab')
	})
	// The layout forgets a draft that was sent, once the reply is published: this form gives no answer here.
	let sending = false
	const sent = (event: SubmitEvent) => {
		if (sending) return event.preventDefault() // a double click would publish twice
		sending = true
		saveDraft('reply-page', { content, sent: '1' }, 'tab')
	}

	let told = $state(false)
</script>

<!-- Back may show this very page again, as it was when sent. -->
<svelte:window onpageshow={() => (sending = false)} />
<svelte:head><title>Reply to a web page — {data.site.name}</title></svelte:head>

<div class="lens talk">
	<header class="page-head">
		<span class="kicker">Reply</span>
		<h1>Reply to a web page</h1>
	</header>

	<div class="page">
		{#if form?.error}<p id="reply-error" class="error" role="alert">{form.error} {next}</p>{/if}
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
		{:else if data.who === 'down'}
			{#if !form?.error}<p class="notice" role="alert">The server could not be reached. Try again in a moment.</p>{/if}
			<p><a class="btn" href="/reply?to={encodeURIComponent(data.to)}" data-sveltekit-reload>Try again</a></p>
		{:else if data.who === 'guest'}
			<p>Register to reply to pages on other sites.</p>
			<p><a class="btn" href="/register">Register</a></p>
		{:else if nowPost}
			<p>RSC has that page as a post now. <a href="/post/{encodeURIComponent(nowPost)}#reply">Reply to it there</a></p>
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
			<form method="POST" action="?to={encodeURIComponent(data.to)}&/publish" class="composer" enctype={data.me?.pictures ? 'multipart/form-data' : undefined} onsubmit={sent}>
				{#if found.kind === 'card'}<input type="hidden" name="card" value={found.card.id} />{:else}<input type="hidden" name="url" value={url} />{/if}
				<div class="write">
					<span id="your-reply" class="name">Your reply</span>
					<MarkdownComposer placeholder="write a reply" labelledby="your-reply" describedby={form?.error ? 'reply-error' : undefined} bind:value={content} />
				</div>
				{#if data.me?.pictures}<PictureFields limits={data.me.pictures} />{/if}
				<CopyTicks />
				<div class="send">
					<button>Publish reply</button>
					<p class="hint">If {URL.parse(url)?.hostname} takes webmentions, RSC tells it about your reply.</p>
				</div>
			</form>
		{:else}
			{#if js && content.trim()}<p class="notice confirm">Your unfinished reply is kept. It is there again when RSC has read the page.</p>{/if}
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
					<a class="bookmark" href={bookmarklet(data.origin)} onclick={(e) => { e.preventDefault(); told = true }}>Reply on RSC</a>
					<p class="hint" role="status">{told ? 'This works from your bookmarks bar. Drag it there, or bookmark this link from its context menu.' : ''}</p>
				</section>
			{/if}
		{/if}
	</div>
</div>

<style>
	.lens h1 { font-size: var(--text-3xl); }
	.page { display: grid; grid-template-columns: minmax(0, 47.5rem); gap: var(--space-lg); padding-block: var(--space-lg) var(--space-xl); }
	.page p { margin: 0; }
	.name { font-size: var(--text-sm); font-weight: 700; }
	.hint { color: var(--color-secondary); font-size: var(--text-sm); }
	.answered, .ask { display: grid; gap: var(--space-3); }
	.page .after { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-md); margin-top: calc(-1 * var(--space-sm)); font-size: var(--text-sm); }
	.after a { padding-block: var(--space-3); }
	.btn { text-decoration: none; }
	.row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--space-3); }
	.address { flex: 1 1 20rem; min-width: 0; }
	.address, .write { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
	.address input { min-height: 44px; font-size: var(--text-md); }
	.btn, .row button, .send button { min-height: 44px; padding-inline: 18px; font-size: var(--text-sm); }
	.send { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3) 20px; margin-top: var(--space-sm); }
	section { display: grid; justify-items: start; gap: var(--space-3); border-top: 1px solid var(--color-border); padding-top: var(--space-md); }
	section h2 { font-size: var(--text-xl); }
	.bookmark { display: inline-flex; align-items: center; min-height: 44px; padding-inline: var(--space-md); border-radius: var(--radius-pill); background: var(--color-surface); color: var(--color-foreground); font-weight: 700; text-decoration: none; }
	.bookmark:hover { background: var(--color-wash); }
	/* Nothing to drag to there. */
	@media (hover: none) { section { display: none; } }
	@media (max-width: 767px) { .lens h1 { font-size: var(--text-2xl); } }
</style>
