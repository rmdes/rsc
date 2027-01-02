<script lang="ts">
	import { tick, untrack } from 'svelte'
	import { goto, invalidateAll } from '$app/navigation'
	import EventChoice from '#lib/EventChoice.svelte'
	import NewFields from '#lib/NewFields.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import PasteAddress from '#lib/PasteAddress.svelte'
	import TypePicker from '#lib/TypePicker.svelte'
	import { composer, lacks } from '#lib/composer.svelte.ts'
	import { besideNew, drafts, keepDraft, wordsOf } from '#lib/drafts.svelte.ts'
	import { newDraft, restoredText, zonesOf, type Draft, type DraftPicture } from '#lib/drafts.ts'
	import { noWhen, takesAnswers, whenIn, type Rsvp } from '#lib/events.ts'
	import { LATER, bookmarklet, unasked } from '#lib/link.ts'
	import { POST_TYPES, typesFor, type TypeName } from '#lib/post-types.ts'
	import { CUT, LOST, shareKey } from '#lib/share.ts'
	import { getWho } from '#lib/who.ts'
	import type { PageData, ActionData } from './$types'

	// The "New" window as a page (lib/ComposerDialog.svelte): without JavaScript, for the bookmark, and for what is shared.
	let { data, form }: { data: PageData; form: ActionData } = $props()

	const who = getWho(() => data)
	const me = $derived(who().me)
	const unknown = $derived(!!who().unknown) // by itself: with each navigation who() is another object
	// Core is away, but it is known who this is: on with the address alone.
	const as = $derived(data.who === 'down' && !data.me && me && !me.isAnonymous ? 'member' : data.who)
	const looked = $derived(data.looked ?? (as !== data.who ? unasked(data.to) : null))
	// Only the answers of `publish` come to this page.
	const answer = $derived(form && 'content' in form ? form : null)
	// What was shared keeps its page while the type changes: by script in place, so that nothing is read again.
	let picked = $state<TypeName>()
	const type = $derived((data.shared && picked) || data.type)
	const mark = $derived(data.shared ? `&shared=1${data.draft ? `&draft=${data.draft}` : ''}${data.text ? `&text=${encodeURIComponent(data.text)}` : ''}` : '')
	const t = $derived(POST_TYPES[type])
	const refused = $derived(looked?.kind === 'refused' ? looked : null)
	const found = $derived(looked?.kind === 'card' || looked?.kind === 'bare' ? looked : null)
	const unread = $derived(found?.kind === 'bare' && found.why === LATER)
	const event = $derived(type === 'reply' && found?.kind === 'card' && !!found.card.event)
	const answerable = $derived(event && found?.kind === 'card' && takesAnswers(found.card.event!))
	let goes = $state<Rsvp | ''>(untrack(() => answer?.answer) ?? '')
	const nowPost = $derived(looked?.kind === 'post' ? looked.id : null)
	const url = $derived(found?.kind === 'card' ? found.card.url : (found?.url ?? ''))
	const target = $derived(!t.about ? null : found?.kind === 'card' && found.card.id ? { card: found.card.id } : found ? { url } : nowPost && type !== 'reply' ? { post: nowPost } : null)
	const asks = $derived(t.about && !target)
	const types = $derived(typesFor(me))
	const may = $derived(types.includes(type) || (t.about && as !== 'member')) // those are told what to do below
	const shown = $derived(may && (t.about ? as === 'member' && !!target : !who().mustLogInToPost))
	// Photos that the worker made a draft of: its id is in the address. Logging in comes before the question who may.
	const first = $derived(!!data.draft && (as === 'out' || as === 'down'))
	const here = (to: TypeName) => `/new?type=${to}${data.to ? `&to=${encodeURIComponent(data.to)}` : ''}${mark}`

	const next = $derived(!answer?.again || !found ? '' : found.kind === 'card' ? 'Look at the card, then publish.' : 'You can still publish: the address is shown.')

	// A refused text comes back, and goes first.
	let back = untrack(() => answer)
	const given = untrack(() => data.text) ?? ''
	let content = $state(untrack(() => back?.content) ?? given)
	let title = $state(untrack(() => answer?.title) ?? '')
	let when = $state(untrack(() => answer?.when) ?? noWhen())
	let copies = $state.raw<string[] | null>(null)
	let error = $state(''), had = $state('') // had: where that leads
	let past = $state(false) // what was refused without JavaScript is no longer true of another type, or once it is sent again
	let sending = $state(false)
	let over = $state.raw<{ said: string; draft: string }>() // in place of the form: it waits, or is out, which the line on top says

	let round = $state(0) // the form is made anew for a draft with pictures or ticks
	const keep = keepDraft(() => {
		void round
		return {
			type, title, content, when: $state.snapshot(when), goes, copies, shared: data.shared || undefined,
			about: { url: url || data.to || undefined, looked: looked && looked.kind !== 'refused' && !unread ? looked : undefined, words: (found?.kind === 'card' && found.card.title) || undefined },
			...zonesOf(when, untrack(() => keep.draft))
		}
	})
	let pictures: DraftPicture[] = []
	function pictured(list: DraftPicture[]) {
		pictures = list
		keep.soon(list)
	}
	// What the fields begin with, whenever they are made: they go while the page asks for an address.
	const kept = { get pictures() { return pictures }, get copies() { return copies } }
	let chosen = false // by hand, before the draft was there
	function ticked(list: string[], byHand: boolean) {
		copies = list
		if (byHand) chosen = true
		else keep.known({ copies: list })
	}

	// Which draft this tab has here, for a reload: one whatever the type and address, and what was shared has one of its
	// own for its address. The words go along to another address, whose own draft then stays in the list.
	const HERE = 'rsc:here:'
	const placeOf = (to: string) => HERE + (data.draft && !to ? `share:draft:${data.draft}` : (data.shared && shareKey(to, data.text)) || 'new')
	const place = $derived(placeOf(data.to))
	const worded = () => !!(content.trim() || title.trim() || pictures.length)
	function hold(at: string, always = false) {
		try {
			if (keep.draft && (always || worded() || !sessionStorage.getItem(at))) sessionStorage.setItem(at, keep.draft.id)
		} catch {} // no storage: a reload begins anew
	}
	// but: the place that stays.
	function release(id: string, but = '') {
		try {
			for (const k of Object.keys(sessionStorage)) if (k !== but && k.startsWith(HERE) && sessionStorage.getItem(k) === id) sessionStorage.removeItem(k)
		} catch {}
	}

	// Set once mounted: without JavaScript there is no draft, and the bookmark could do nothing.
	let js = $state(false)
	let gone = false
	const ours = (d: Draft) => d.about.url === (url || data.to || undefined) && !d.about.post
	// again: this page had it, and takes it back only if it is still for this page. text: what is there without it. or: if that one waits or is gone.
	async function open(id: string | null, again = false, text = given, or: string | null = null) {
		const member = me && !me.isAnonymous ? me.user.id : ''
		const fresh = newDraft(member, { type }), fits = (d: Draft) => !again || (d.type === type && ours(d))
		let got = await drafts.openHere(id, fresh, fits)
		if (or && got.draft === fresh) got = await drafts.openHere(or, fresh, fits)
		if (gone) return
		const { draft: d, pictures: list } = got, there = d !== fresh
		if (there) text = given
		content ||= text
		const now = { title, content, when: $state.snapshot(when), goes }, all = [...list, ...pictures], own = pictures.length > 0
		const same = ours(d)
		title = d.title
		goes = same ? d.goes : '' // that was for another event
		content = d.content || text // what was only shared is no edit
		when = { ...d.when }
		if (!chosen && d.copies) ({ copies } = d)
		error ||= d.why ?? '' // why it did not go out the last time
		had ||= d.link ?? ''
		keep.begin(d)
		if (there && (d.type !== type || !same)) keep.known({ type: d.type, about: d.about }) // it came along to here, which is an edit
		// Typed meanwhile, or refused without JavaScript.
		content = restoredText(now.content, d.content, back?.content, text)
		title = now.title || d.title
		when = back ? now.when : whenIn((k) => d.when[k as 'day'] || now.when[k as 'day'])
		goes ||= now.goes
		pictures = all
		if (own) keep.soon(all)
		if (there) round++
		hold(place, true)
		release(d.id, place)
	}
	function clear() {
		keep.flush()
		pictures = []
		keep.drop()
		content = title = goes = error = had = ''
		when = noWhen()
		copies = back = null
		chosen = false
		round++
	}
	besideNew(keep, clear, (id) => (opened = open(id, true, '')))
	let opened: Promise<void>
	$effect(() => void (js = true))
	const waits = $derived(js && unknown) // without JavaScript the form is there, and its answer says what is the matter
	$effect(() => {
		if (unknown) return
		opened = untrack(() => {
			let id: string | null = null
			try {
				id = sessionStorage.getItem(place)
			} catch {}
			return data.draft ? open(data.draft, false, given, id) : open(id)
		})
	})
	$effect(() => () => {
		gone = true
		keep.flush()
	})
	// "Use another address" and another type are links: this page stays, and goes on with the draft or begins one.
	$effect(() => {
		void type
		const at = place
		untrack(() => {
			if (!over) return hold(at)
			over = undefined
			clear()
			opened = open(null, true, '')
		})
	})

	const pick = (to: TypeName) => {
		if (sending) return
		picked = to
		past = true
		error = had = ''
	}
	const attend = (id: string) => void tick().then(() => document.getElementById(id)?.focus())
	function say(why: string) {
		error = why
		attend('new-error')
	}
	async function publish(e: SubmitEvent) {
		e.preventDefault()
		if (sending || unknown) return // a double click would publish twice
		sending = past = true
		error = had = drafts.note = ''
		drafts.went = [] // the line on top would speak of another post
		try {
			await opened
			const missing = lacks({ type, title, content, goes, event, pictures: pictures.length }), draft = keep.draft?.id, was = type
			if (missing || !draft) return say(missing)
			const out = await keep.send(pictures)
			if (!('why' in out)) release(draft)
			if (gone) return drafts.say(out, was)
			if ('why' in out) {
				had = out.link ?? ''
				return say(out.why)
			}
			// After a share the confirmation takes the place of this page: one step back then leads to the app one came from.
			if ('sent' in out && out.sent) return await goto(out.sent.location, { refreshAll: true, replace: data.shared })
			if ('sent' in out) drafts.sayOut(type)
			over = { said: 'waits' in out ? wordsOf(out) : '', draft }
			attend('new-over')
		} finally {
			sending = false
		}
	}
	// Without a form there is no field to show them in.
	const copied = $derived(answer || (nowPost && type === 'reply') ? [title, content].filter((s) => s.trim()).join('\n\n') : '')

	let told = $state(false)
</script>

<!-- Back may show this very page again, as it was when left: the draft may have gone on elsewhere. -->
<svelte:window onpageshow={(e) => { if (!e.persisted || !keep.draft || !keep.safe) return; const { id } = keep.draft; clear(); opened = open(id, true) }} />
<svelte:head><title>New {type === 'rsvp' ? t.label : t.label.toLowerCase()} — {data.site.name}</title></svelte:head>

<div class="lens talk">
	<header class="page-head">
		<h1>New</h1>
		{#if js && drafts.works && drafts.list.length && !who().mustLogInToPost}<button type="button" class="drafts" onclick={() => (composer.ask = { list: true })}>Drafts ({drafts.list.length})</button>{/if}
	</header>

	{#if over}
		<div class="page">{#if drafts.waits(over.draft)}<p id="new-over" class="notice confirm" role="status" tabindex="-1">{over.said}</p>{:else}<p><a id="new-over" class="btn" href="/new" data-sveltekit-reload>New post</a></p>{/if}</div>
	{:else}
	{#if waits}
		<div class="page">
			<p class="notice" role="alert">RSC does not answer, so it cannot tell who you are. You can write here as soon as it does.</p>
			<p><button type="button" onclick={() => invalidateAll()}>Try again</button></p>
		</div>
	{/if}
	<div class="page" hidden={waits} inert={sending} aria-busy={sending}>
		<TypePicker {types} {type} href={here} pick={js && data.shared ? pick : undefined} />
		{#if data.cut}<p class="notice" role="status">{CUT}</p>{/if}
		{#if data.lost}<p class="notice" role="status">{LOST}</p>{/if}
		{#if error}<p id="new-error" class="error" role="alert" tabindex="-1">{error}{#if had}{' '}<a href={had}>Look at it</a>{/if}</p>
		{:else if answer?.error && !past}<p id="new-error" class="error" role="alert" tabindex="-1">{answer.error} {next}{#if 'had' in answer && answer.had}<a href="/post/{encodeURIComponent(String(answer.had))}">Look at it</a>{/if}</p>{/if}
		{#if copied && !shown}
			<!-- The session or the server went away: no form here, but the text must not be lost. -->
			<div class="field">
				<label for="kept">Your text, not published. Copy it before you leave this page.</label>
				<textarea id="kept" rows="6" readonly>{copied}</textarea>
			</div>
		{/if}

		{#if !first && !t.about && who().mustLogInToPost}
			<p><a class="btn" href="/login">Log in</a></p>
		{:else if !first && !may}
			<p>{me?.isWaiting ? 'This comes with your approval.' : 'Register to do that.'}</p>
			{#if !me?.isWaiting}<p><a class="btn" href="/register">Register</a></p>{/if}
		{:else if as === 'out'}
			{#if data.back}
				<p>Log in first. This page then opens again.</p>
				<p><a class="btn" href="/login">Log in</a></p>
			{:else}
				<p>Log in first, then open this page again.</p>
				<p><a class="btn" href="/login" target="_blank" rel="noopener">Log in in a new tab</a></p>
			{/if}
		{:else if as === 'down'}
			{#if !answer?.error}<p class="notice" role="alert">The server could not be reached. Try again in a moment.</p>{/if}
			<p><a class="btn" href={here(type)} data-sveltekit-reload>Try again</a></p>
		{:else if t.about && as === 'guest'}
			<p>Register to answer pages on other sites.{#if data.back}{' '}Or log in: this page then opens again.{/if}</p>
			<p class="ways"><a class="btn" href="/register">Register</a>{#if data.back}<a class="btn" href="/login">Log in</a>{/if}</p>
		{:else if nowPost && type === 'reply'}
			<p>RSC has that page as a post now. <a href="/post/{encodeURIComponent(nowPost)}#reply">Reply to it there</a></p>
		{:else}
			{#if target}
				<div class="answered">
					{#if type === 'rsvp' || event}
						{#if nowPost}<p>RSC has that page as a post. <a href="/post/{encodeURIComponent(nowPost)}">Look at it</a></p>{/if}
						<EventChoice found={looked} {url} form="new-form" always={type === 'rsvp'} bind:goes />
						{#if found?.kind === 'bare'}<p class="notice" role="status">{found.why}{#if !unread}{' '}You can still answer: the address is shown.{/if}</p>{/if}
					{:else if found?.kind === 'card'}
						<PageCard {url} answers={type === 'reply'} card={found.card} authorSrc={found.authorPhoto} pictureSrc={found.picture} />
					{:else if found}
						<PageCard {url} answers={type === 'reply'} />
						<p class="notice" role="status">{found.why}{#if !unread}{' '}You can still publish: the address is shown.{/if}</p>
					{:else if nowPost}
						<p>RSC has that page as a post. <a href="/post/{encodeURIComponent(nowPost)}">Look at it</a></p>
					{/if}
				</div>
				<!-- On a phone below the form, by its order. -->
				<p class="after">
					<a href="/new?type={type}{mark}">Use another address</a>
					{#if found?.kind === 'card'}<span class="hint">RSC read this page once. The card stays as you see it here.</span>{/if}
				</p>
			{:else if t.about}
				{#if js && content.trim()}<p class="notice confirm">Your unfinished text is kept. It is there again when RSC has read the page.</p>{/if}
				<!-- Reload: only a real page load reads the page, see load. -->
				<form method="GET" action="/new" data-sveltekit-reload class="ask" onsubmit={(e) => hold(placeOf(String(new FormData(e.currentTarget).get('to')).trim()))}>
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

			<!-- By script it stays while the page asks for an address: pictures and ticks are kept. -->
			{#if js || !asks}
				<form id="new-form" method="POST" action="?type={type}{data.to ? `&to=${encodeURIComponent(data.to)}` : ''}{mark}&/publish" class={['composer', t.about && 'close']} hidden={asks} enctype={me?.pictures ? 'multipart/form-data' : undefined} data-waits onsubmit={publish}>
					{#if data.draft && keep.draft?.id === data.draft}<p class="hint">This was shared to RSC.</p>{/if}
					{#if given.trim() && content === given}<p class="hint">This text was shared to RSC.</p>{/if}
					{#key round}
						<NewFields shown={!asks && !waits} {type} {target} event={answerable} {goes} {kept} {pictured} {ticked} pictures={me?.pictures} busy={sending} describedby={error || (answer?.error && !past) ? 'new-error' : undefined} bind:title bind:content bind:when />
					{/key}
					{#if target && (type === 'reply' || type === 'rsvp')}<p class="hint">If {URL.parse(url)?.hostname} takes webmentions, RSC tells it about your {type === 'rsvp' || (answerable && goes) ? 'answer' : 'reply'}.</p>{/if}
				</form>
			{/if}
		{/if}
	</div>
	{/if}
</div>

<style>
	.lens h1 { font-size: var(--text-3xl); }
	.page-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 var(--space-md); }
	.drafts { min-height: 44px; padding: 0; border: 0; background: none; color: var(--color-accent); font-size: var(--text-sm); font-weight: 400; text-decoration: underline; }
	.page { display: grid; grid-template-columns: minmax(0, 47.5rem); gap: var(--space-lg); padding-block: var(--space-lg) var(--space-xl); }
	.page[hidden] { display: none; }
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
