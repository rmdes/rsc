<script lang="ts">
	import { tick, untrack } from 'svelte'
	import { applyAction, enhance, type SubmitFunction } from '$app/forms'
	import { goto } from '$app/navigation'
	import EventChoice from '#lib/EventChoice.svelte'
	import NewFields from '#lib/NewFields.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import PasteAddress from '#lib/PasteAddress.svelte'
	import TypePicker from '#lib/TypePicker.svelte'
	import { noWhen, takesAnswers, whenIn, type Rsvp } from '#lib/events.ts'
	import { loadDraft, moveDraft, putBack, restoredText, saveDraft, shareKey, type Moved } from '#lib/draft.ts'
	import { bookmarklet } from '#lib/link.ts'
	import { POST_TYPES, typesFor, type TypeName } from '#lib/post-types.ts'
	import type { PageData, ActionData } from './$types'

	// The "New" window as a page (lib/ComposerDialog.svelte): without JavaScript, and for the bookmark.
	let { data, form }: { data: PageData; form: ActionData } = $props()

	// Only the answers of `publish` come to this page.
	const answer = $derived(form && 'content' in form ? form : null)
	// What was shared keeps its page while the type changes: by script in place, so that nothing is read again.
	let picked = $state<TypeName>()
	const type = $derived((data.shared && picked) || data.type)
	const mark = $derived(data.shared ? `&shared=1${data.text ? `&text=${encodeURIComponent(data.text)}` : ''}` : '')
	const t = $derived(POST_TYPES[type])
	const refused = $derived(data.looked?.kind === 'refused' ? data.looked : null)
	const found = $derived(data.looked?.kind === 'card' || data.looked?.kind === 'bare' ? data.looked : null)
	const event = $derived(type === 'reply' && found?.kind === 'card' && !!found.card.event)
	const answerable = $derived(event && found?.kind === 'card' && takesAnswers(found.card.event!))
	let goes = $state<Rsvp | ''>(untrack(() => answer?.answer) ?? '')
	const nowPost = $derived(data.looked?.kind === 'post' ? data.looked.id : null)
	const url = $derived(found?.kind === 'card' ? found.card.url : (found?.url ?? ''))
	const target = $derived(!t.about ? null : found?.kind === 'card' && found.card.id ? { card: found.card.id } : found ? { url } : nowPost && type !== 'reply' ? { post: nowPost } : null)
	const types = $derived(typesFor(data.me))
	const may = $derived(types.includes(type) || (t.about && data.who !== 'member')) // those are told what to do below
	const shown = $derived(may && (t.about ? data.who === 'member' && !!target : !data.mustLogInToPost))
	const here = (to: TypeName) => `/new?type=${to}${data.to ? `&to=${encodeURIComponent(data.to)}` : ''}${mark}`

	const next = $derived(!(answer?.again || data.again) || !found ? '' : found.kind === 'card' ? 'Look at the card, then publish.' : 'You can still publish: the address is shown.')

	// One draft for this tab, whatever the type and address; what was shared has one of its own, for its address.
	// A refused text comes back, and goes first.
	const draft = untrack(() => (data.shared ? shareKey(data.to, data.text) : 'reply-page'))
	let left = $state(false) // posted, or on the way to another address: not saved here again
	const refusedText = untrack(() => answer?.content)
	const given = untrack(() => data.text) ?? ''
	let content = $state(refusedText ?? given)
	let title = $state(untrack(() => answer?.title) ?? '')
	let when = $state(untrack(() => answer?.when) ?? noWhen())
	// Set once mounted: without JavaScript there is no draft, and the bookmark could do nothing.
	let js = $state(false)
	$effect(() => {
		// Once: what is read in here must not run it again with every letter.
		untrack(() => {
			content = restoredText(draft, content, refusedText, 'tab', given)
			const kept = loadDraft(draft, 'tab')
			title ||= kept.title ?? ''
			if (!answer) when = whenIn((k) => kept[k] || when[k as 'day'])
		})
		js = true
	})
	$effect(() => {
		if (js && draft && !left) saveDraft(draft, { content, title, ...when }, 'tab')
	})
	// The layout forgets a draft that was sent, once the post is out: this form gives no answer here.
	let sending = $state(false), broke = $state(false)
	const sent = (event: SubmitEvent) => {
		if (sending) return event.preventDefault() // a double click would publish twice
		sending = true
		saveDraft(draft, { content, title, ...when, sent: '1' }, 'tab')
	}
	// "Use another address": the words go along. Its page may be stopped, and this one stays.
	let went: Moved | null = null
	const moved = (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
		const to = shareKey(String(new FormData(event.currentTarget).get('to')).trim())
		went = moveDraft(draft, to, { content, title }, went)
		left = !!went
	}
	// Back may show this very page again, as it was when left.
	const again = (event: PageTransitionEvent) => {
		if (!event.persisted) return
		sending = false
		if (!went) return
		;({ content = '', title = '' } = loadDraft(went.to, 'tab')) // the words come back, if they are not out yet
		if (draft) saveDraft(went.to, {}, 'tab') // else they would stand nowhere but in the field
		went = null
		left = false
	}
	// What was refused is no longer true of another type, or while it is sent again.
	let past = $state(false)
	const pick = (to: TypeName) => {
		if (sending) return
		picked = to
		past = true
		broke = false
	}
	// After a share the confirmation takes the place of this page: one step back then leads to the app one came from.
	const publish: SubmitFunction = ({ cancel }) => {
		if (sending) return cancel()
		sending = past = true
		broke = false
		return async ({ result }) => {
			if (result.type === 'redirect') {
				left = true
				saveDraft(draft, {}, 'tab')
				putBack(went)
				return goto(result.location, { replace: true })
			}
			sending = false
			// The page has to be read anew, which only a real load does. The words come back from the draft.
			if (result.type === 'failure' && result.data?.again) return location.replace(`${here(type)}&again=1`)
			// applyAction would put the error page here, and chosen pictures would be gone.
			if (result.type === 'error') broke = true
			else {
				await applyAction(result)
				past = false
			}
			await tick()
			document.getElementById(broke ? 'new-broke' : 'new-error')?.focus()
		}
	}
	// Without a form there is no field to show them in.
	const kept = $derived(answer || data.again || (nowPost && type === 'reply') ? [title, content].filter((s) => s.trim()).join('\n\n') : '')

	let told = $state(false)
</script>

<svelte:window onpageshow={again} />
<svelte:head><title>New {type === 'rsvp' ? t.label : t.label.toLowerCase()} — {data.site.name}</title></svelte:head>

<div class="lens talk">
	<header class="page-head"><h1>New</h1></header>

	<div class="page">
		<TypePicker {types} {type} href={here} pick={js && data.shared ? pick : undefined} />
		{#if data.again && !answer}<p class="notice" role="status">That page had to be read again. {next}</p>{/if}
		{#if broke}<p id="new-broke" class="error" role="alert" tabindex="-1">RSC did not answer. Look whether your post is there before you try again.</p>{/if}
		{#if data.cut}<p class="notice" role="status">The text was too long to be shared. Only the beginning is here.</p>{/if}
		{#if answer?.error && !past}<p id="new-error" class="error" role="alert" tabindex="-1">{answer.error} {next}{#if 'had' in answer && answer.had}<a href="/post/{encodeURIComponent(String(answer.had))}">Look at it</a>{/if}</p>{/if}
		{#if kept && !shown}
			<!-- The session or the server went away: no form here, but the text must not be lost. -->
			<div class="field">
				<label for="kept">Your text, not published. Copy it before you leave this page.</label>
				<textarea id="kept" rows="6" readonly>{kept}</textarea>
			</div>
		{/if}

		{#if !t.about && data.mustLogInToPost}
			<p><a class="btn" href="/login">Log in</a></p>
		{:else if !may}
			<p>{data.me?.isWaiting ? 'This comes with your approval.' : 'Register to do that.'}</p>
			{#if !data.me?.isWaiting}<p><a class="btn" href="/register">Register</a></p>{/if}
		{:else if data.who === 'out'}
			{#if data.back}
				<p>Log in first. This page then opens again.</p>
				<p><a class="btn" href="/login">Log in</a></p>
			{:else}
				<p>Log in first, then open this page again.</p>
				<p><a class="btn" href="/login" target="_blank" rel="noopener">Log in in a new tab</a></p>
			{/if}
		{:else if data.who === 'down'}
			{#if !answer?.error}<p class="notice" role="alert">The server could not be reached. Try again in a moment.</p>{/if}
			<p><a class="btn" href={here(type)} data-sveltekit-reload>Try again</a></p>
		{:else if data.who === 'guest'}
			<p>Register to answer pages on other sites.{#if data.back}{' '}Or log in: this page then opens again.{/if}</p>
			<p class="ways"><a class="btn" href="/register">Register</a>{#if data.back}<a class="btn" href="/login">Log in</a>{/if}</p>
		{:else if nowPost && type === 'reply'}
			<p>RSC has that page as a post now. <a href="/post/{encodeURIComponent(nowPost)}#reply">Reply to it there</a></p>
		{:else if !t.about || target}
			{#if target}
				<div class="answered">
					{#if type === 'rsvp' || event}
						{#if nowPost}<p>RSC has that page as a post. <a href="/post/{encodeURIComponent(nowPost)}">Look at it</a></p>{/if}
						<EventChoice found={data.looked} {url} form="new-form" always={type === 'rsvp'} bind:goes />
						{#if found?.kind === 'bare'}<p class="notice" role="status">{found.why} You can still answer: the address is shown.</p>{/if}
					{:else if found?.kind === 'card'}
						<PageCard {url} answers={type === 'reply'} card={found.card} authorSrc={found.authorPhoto} pictureSrc={found.picture} />
					{:else if found}
						<PageCard {url} answers={type === 'reply'} />
						<p class="notice" role="status">{found.why} You can still publish: the address is shown.</p>
					{:else if nowPost}
						<p>RSC has that page as a post. <a href="/post/{encodeURIComponent(nowPost)}">Look at it</a></p>
					{/if}
				</div>
				<!-- On a phone below the form, by its order. -->
				<p class="after">
					<a href="/new?type={type}{mark}">Use another address</a>
					{#if found?.kind === 'card'}<span class="hint">RSC read this page once. The card stays as you see it here.</span>{/if}
				</p>
			{/if}

			<!-- By script only what was shared (publish, above). Else after a refusal load has to run again, or the page keeps a card that is gone. -->
			<form id="new-form" method="POST" action="?type={type}{data.to ? `&to=${encodeURIComponent(data.to)}` : ''}{mark}&/publish" class={['composer', t.about && 'close']} enctype={data.me?.pictures ? 'multipart/form-data' : undefined} onsubmit={data.shared ? undefined : sent} {@attach data.shared ? enhance(publish) : undefined}>
				{#if given.trim() && content === given}<p class="hint">This text was shared to RSC.</p>{/if}
				<NewFields {type} {target} event={answerable} {goes} pictures={data.me?.pictures} busy={data.shared && sending} describedby={answer?.error && !past ? 'new-error' : undefined} bind:title bind:content bind:when />
				{#if type === 'reply' || type === 'rsvp'}<p class="hint">If {URL.parse(url)?.hostname} takes webmentions, RSC tells it about your {type === 'rsvp' || (answerable && goes) ? 'answer' : 'reply'}.</p>{/if}
			</form>
		{:else}
			{#if js && content.trim()}<p class="notice confirm">Your unfinished text is kept. It is there again when RSC has read the page.</p>{/if}
			<!-- Reload: only a real page load reads the page, see load. -->
			<form method="GET" action="/new" data-sveltekit-reload class="ask" onsubmit={data.shared ? moved : undefined}>
				<input type="hidden" name="type" value={type} />
				{#if data.shared}<input type="hidden" name="shared" value="1" />{/if}
				<div class="row">
					<div class="address">
						<label for="to" class="name">Address of the {type === 'rsvp' ? 'event' : 'page'}</label>
						<input id="to" name="to" type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://" value={data.to} required aria-invalid={refused ? 'true' : undefined} aria-describedby={refused ? 'to-why to-hint' : 'to-hint'} />
					</div>
					<PasteAddress input="to" set={(a) => ((document.getElementById('to') as HTMLInputElement).value = a)} />
					<button>Read the page</button>
				</div>
				{#if refused}<p id="to-why" class="error" role="alert">{refused.why}</p>{/if}
				<p id="to-hint" class="hint">RSC reads the page and shows you what it found. Nothing is published yet.</p>
			</form>

			{#if js && type === 'reply'}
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
	.page .after { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-md); margin-top: calc(var(--space-3) - var(--space-lg) - var(--space-sm)); font-size: var(--text-sm); }
	.after a { padding-block: var(--space-3); }
	.btn { text-decoration: none; }
	.ways { display: flex; flex-wrap: wrap; gap: var(--space-3); }
	.row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--space-3); }
	.address { display: grid; flex: 1 1 20rem; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0; }
	.address input { min-height: 44px; font-size: var(--text-md); }
	.btn, .row :global(button) { min-height: 44px; padding-inline: 18px; font-size: var(--text-sm); }
	section { display: grid; justify-items: start; gap: var(--space-3); border-top: 1px solid var(--color-border); padding-top: var(--space-md); }
	section h2 { font-size: var(--text-xl); }
	.bookmark { display: inline-flex; align-items: center; min-height: 44px; padding-inline: var(--space-md); border-radius: var(--radius-pill); background: var(--color-surface); color: var(--color-foreground); font-weight: 700; text-decoration: none; }
	.bookmark:hover { background: var(--color-wash); }
	/* Nothing to drag to there. */
	@media (hover: none) { section { display: none; } }
	@media (max-width: 767px) {
		.lens h1 { font-size: var(--text-2xl); }
		.lens .page-head { padding-block: var(--space-sm); }
		.lens .page-head h1 { margin: 0; }
		.page { gap: var(--space-3); padding-top: 0; }
		.page .after { order: 1; margin-top: 0; }
		.after .hint { display: none; }
		.close { gap: var(--space-sm); }
	}
</style>
