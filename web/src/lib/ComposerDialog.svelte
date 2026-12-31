<script lang="ts">
	import { applyAction, enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { goto } from '$app/navigation'
	import { tick, untrack } from 'svelte'
	import Icon from './Icon.svelte'
	import EventChoice from './EventChoice.svelte'
	import NewFields from './NewFields.svelte'
	import PageCard from './PageCard.svelte'
	import PasteAddress from './PasteAddress.svelte'
	import SubscribeForm from './SubscribeForm.svelte'
	import TypePicker from './TypePicker.svelte'
	import type { LookedUp } from './api.ts'
	import { noWhen, takesAnswers, whenIn, type Rsvp } from './events'
	import { loadDraft, restoredText, saveDraft } from './draft'
	import { POST_TYPES, typesFor, type TypeName } from './post-types.ts'

	// The "New" window: the type first, and it decides the fields. The page /new is the same without JavaScript.
	let { link, action, me }: {
		link: string // where the button leads without JavaScript
		action: string // for a post of one's own words: back to the timeline
		me: Parameters<typeof typesFor>[0]
	} = $props()

	const uid = $props.id()
	const types = $derived(typesFor(me))
	let picked = $state<TypeName>('note')
	const type = $derived(types.includes(picked) ? picked : 'note')
	const t = $derived(POST_TYPES[type])

	let title = $state(''), content = $state(''), when = $state(noWhen())
	let error = $state(''), had = $state('')
	let busy = $state(false)
	let to = $state('')
	type Found = Exclude<LookedUp, { kind: 'refused' }>
	let found = $state<Found | null>(null)
	const event = $derived(type === 'reply' && found?.kind === 'card' && !!found.card.event)
	const answerable = $derived(event && found?.kind === 'card' && takesAnswers(found.card.event!)) // it still takes answers
	let goes = $state<Rsvp | ''>('')
	const url = $derived(found?.kind === 'card' ? found.card.url : found?.kind === 'bare' ? found.url : '')
	const target = $derived(!found || !t.about ? null : found.kind === 'card' && found.card.id ? { card: found.card.id } : found.kind === 'post' ? { post: found.id } : { url })

	let dialog = $state<HTMLDialogElement>()
	// Carta measures its textarea with requestAnimationFrame at mount; inside a
	// CLOSED dialog (display:none) that measures 0 and the inline height sticks
	// at 0px — a dead, unclickable editor until the first keystroke. So the
	// composer only mounts while the dialog is open.
	let isOpen = $state(false)
	let feed = $state(false) // "Add a feed" instead of a post

	// Post-mount flag (H4 rule): SSR and first client render both show only the link, then the window takes over.
	// Restoring the draft happens in the same effect so the window never renders un-seeded fields.
	let enhanced = $state(false)
	$effect(() => {
		content = restoredText('compose', untrack(() => content), undefined)
		const draft = loadDraft('compose')
		title = draft.title ?? ''
		when = whenIn((k) => draft[k])
		enhanced = true
	})
	// Every edit persists; dismissing the dialog can never lose writing.
	$effect(() => {
		if (enhanced) saveDraft('compose', { content, title, ...when })
	})
	const hasDraft = $derived(!!content.trim() || !!title.trim())

	// The size somebody dragged the window to, which the browser writes into its style, stays for the next time.
	const SIZE = 'rsc:new-size'
	$effect(() => {
		const el = dialog
		if (!el) return
		try {
			;[el.style.width, el.style.height] = (localStorage.getItem(SIZE) ?? ',').split(',')
		} catch {
			// no storage: the usual size
		}
		const seen = new ResizeObserver(() => {
			if (!el.style.width && !el.style.height) return
			try {
				localStorage.setItem(SIZE, `${el.style.width},${el.style.height}`)
			} catch {
				// as above
			}
		})
		seen.observe(el)
		return () => seen.disconnect()
	})

	// Only a press that began beside the window closes it: dragging its corner, or selecting text, may end there.
	let beside = false
	function pressed(e: PointerEvent) {
		const r = dialog!.getBoundingClientRect()
		beside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
	}

	function open() {
		isOpen = true
		dialog?.showModal()
	}
	function pick(next: TypeName) {
		picked = next
		error = had = ''
	}
	// The button that was pressed is gone, or says nothing: on to what is new.
	const attend = (id: string) => tick().then(() => document.getElementById(`${uid}-${id}`)?.focus())
	function closed() {
		isOpen = feed = false
		error = had = ''
	}
	const failed = (data: Record<string, unknown> | undefined) => (typeof data?.error === 'string' ? data.error : 'Something went wrong')

	const look: SubmitFunction = ({ cancel }) => {
		if (busy) return cancel()
		busy = true
		error = ''
		return async ({ result }) => {
			busy = false
			const looked = result.type === 'success' ? (result.data?.looked as LookedUp) : null
			if (looked?.kind === 'post' && type === 'reply') {
				dialog?.close()
				await goto(`/post/${encodeURIComponent(looked.id)}#reply`)
			} else if (looked?.kind === 'refused') error = looked.why
			else if (looked) {
				found = looked
				goes = ''
			}
			else error = failed(result.type === 'failure' ? result.data : undefined)
			if (error || found) attend(error ? 'why' : 'found')
		}
	}

	const submit: SubmitFunction = ({ formElement, cancel }) => {
		if (busy) return cancel() // a double tap would publish twice
		busy = true
		error = had = ''
		return async ({ result }) => {
			busy = false
			if (result.type === 'redirect') {
				// Confirmed success: only now does the draft die.
				content = title = to = ''
				when = noWhen()
				found = null
				picked = 'note'
				formElement.reset() // the pictures, and the copies' form id
				dialog?.close()
				await applyAction(result)
				return
			}
			const data = result.type === 'failure' ? result.data : undefined
			error = failed(data)
			had = typeof data?.had === 'string' ? data.had : ''
			if (data?.again) found = null
			attend('why')
		}
	}
</script>

<a class="btn new-post" href={link} aria-label={hasDraft ? 'New, with a draft' : 'New'} onclick={(e) => { if (enhanced) { e.preventDefault(); open() } }}><Icon name="plus" /><span class="words">New</span>{#if hasDraft}<span class="draft-dot"></span>{/if}</a>
{#if enhanced}
	<!-- Click-on-backdrop closes; Esc is the native keyboard equivalent. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<dialog
		bind:this={dialog}
		class="composer-dialog"
		aria-labelledby="{uid}-h"
		onpointerdown={pressed}
		onclick={(e) => {
			if (e.target === dialog && beside) dialog?.close()
		}}
		onclose={closed}
	>
		<div class="composer-dialog-body">
			<header>
				<h2 id="{uid}-h">{feed ? 'Add a feed' : 'New'}</h2>
				<div class="side">
					{#if me && !me.isAnonymous}<button type="button" class="switch" onclick={() => (feed = !feed)}>{feed ? 'New post' : 'Add a feed'}</button>{/if}
					<button type="button" class="dialog-close" aria-label="Close" onclick={() => dialog?.close()}>×</button>
				</div>
			</header>
			<!-- Both stay while one is hidden: chosen pictures and ticks are kept. -->
			<div class="panel" hidden={feed}>
				<TypePicker {types} {type} {pick} />
				{#if error}<p id="{uid}-why" class="error" role="alert" tabindex="-1">{error}{#if had}{' '}<a href="/post/{encodeURIComponent(had)}" onclick={() => dialog?.close()}>Look at it</a>{/if}</p>{/if}
				{#if t.about && !found}
					<form method="POST" action="/new?/look" class="ask" use:enhance={look}>
						<label for="{uid}-to">Address of the {type === 'rsvp' ? 'event' : 'page'}</label>
						<div class="row">
							<input id="{uid}-to" name="to" type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://" bind:value={to} required aria-invalid={error ? 'true' : undefined} aria-describedby="{error ? `${uid}-why ` : ''}{uid}-hint" />
							<PasteAddress input="{uid}-to" set={(a) => (to = a)} />
							<button disabled={busy}>{busy ? 'Reading…' : 'Next'}</button>
						</div>
						<p id="{uid}-hint" class="hint">RSC reads the page and shows you what it found. Nothing is published yet.{#if content.trim()}{' '}Your text is kept.{/if}</p>
					</form>
				{:else if t.about && found}
					<div class="answered" id="{uid}-found" role="group" aria-label="What RSC found" tabindex="-1">
						{#if type === 'rsvp' || event}
							{#if found.kind === 'post'}<p>RSC has that page as a post. <a href="/post/{encodeURIComponent(found.id)}" onclick={() => dialog?.close()}>Look at it</a></p>{/if}
							<EventChoice {found} {url} form="{uid}-form" always={type === 'rsvp'} bind:goes />
						{:else if found.kind === 'post'}<p>That is a post on RSC. <a href="/post/{encodeURIComponent(found.id)}" onclick={() => dialog?.close()}>Look at it</a></p>
						{:else}<PageCard {url} answers={type === 'reply'} card={found.kind === 'card' ? found.card : null} authorSrc={found.kind === 'card' ? found.authorPhoto : null} pictureSrc={found.kind === 'card' ? found.picture : null} />{/if}
						{#if found.kind === 'bare'}<p class="notice" role="status">{found.why} You can still publish: the address is shown.</p>{/if}
						<button type="button" class="other" onclick={() => { found = null; error = '' }}>Use another address</button>
					</div>
				{/if}
				<!-- One form for all types, so that pictures and ticks stay when the type changes. -->
				<form id="{uid}-form" method="POST" action={t.about ? '/new?/publish' : action} class="composer" hidden={t.about && !found} enctype={me?.pictures ? 'multipart/form-data' : undefined} use:enhance={submit}>
					<NewFields {type} {target} {busy} event={answerable} {goes} shown={isOpen && !feed && !(t.about && !found)} describedby={error ? `${uid}-why` : undefined} bind:title bind:content bind:when />
				</form>
			</div>
			{#if me && !me.isAnonymous}
				<div class="panel" hidden={!feed}>
					<!-- A plain form: the front page shows what RSC found, or the list of feeds to choose from. -->
					<SubscribeForm id="{uid}-feed-url" action="/?/subscribe" labelled />
				</div>
			{/if}
		</div>
	</dialog>
{/if}

<style>
	.panel { display: flex; flex: 1; flex-direction: column; gap: var(--space-md); }
	[hidden] { display: none; }
	.side { display: flex; align-items: center; gap: var(--space-sm); }
	.switch, .other { min-height: 44px; padding: 0 var(--space-sm); border: 0; background: none; color: var(--color-accent); font-size: var(--text-sm); font-weight: 400; text-decoration: underline; }
	.other { justify-self: start; padding: 0; }
	.ask, .answered { display: grid; gap: var(--space-sm); }
	.ask label { font-size: var(--text-sm); font-weight: 700; }
	.row { display: flex; flex-wrap: wrap; gap: var(--space-sm); }
	.row input { flex: 1 1 9rem; min-width: 0; min-height: 48px; font-size: var(--text-md); }
	.hint { color: var(--color-secondary); font-size: var(--text-sm); }
	p { margin: 0; }
</style>
