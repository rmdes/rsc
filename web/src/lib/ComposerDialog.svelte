<script lang="ts">
	import { enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { goto, invalidateAll } from '$app/navigation'
	import { tick, untrack } from 'svelte'
	import DraftList from './DraftList.svelte'
	import Icon from './Icon.svelte'
	import AnswerPick from './AnswerPick.svelte'
	import EventChoice from './EventChoice.svelte'
	import NewFields from './NewFields.svelte'
	import PageCard from './PageCard.svelte'
	import PasteAddress from './PasteAddress.svelte'
	import SubscribeForm from './SubscribeForm.svelte'
	import TypePicker from './TypePicker.svelte'
	import type { LookedUp } from './api.ts'
	import { composer, lacks, unanswered, type Ask } from './composer.svelte.ts'
	import { drafts, keepDraft } from './drafts.svelte.ts'
	import { newDraft, zonesOf, type About, type Draft, type DraftPicture } from './drafts.ts'
	import { noWhen, takesAnswers, type Rsvp } from './events'
	import { LATER, isPage, typed } from './link'
	import { POST_TYPES, typesFor, type TypeName } from './post-types.ts'
	import { CUT, LOST } from './share.ts'
	import type { PictureLimits } from './types'

	// The "New" window: the type first, and it decides the fields. The page /new is the same without JavaScript.
	let { link, action, me, unknown = false }: {
		link: string // where the button leads without JavaScript
		action: string // for a post of one's own words: back to the timeline
		me: (NonNullable<Parameters<typeof typesFor>[0]> & { user: { id: string }; pictures?: PictureLimits | null }) | null
		unknown?: boolean // core did not say who this is, and nothing was known before
	} = $props()

	const uid = $props.id()
	const types = $derived(typesFor(me))
	let picked = $state<TypeName>('note')
	const type = $derived(types.includes(picked) ? picked : 'note')
	const t = $derived(POST_TYPES[type])

	let title = $state(''), content = $state(''), when = $state(noWhen())
	let error = $state(''), had = $state('') // had: where that leads
	let reading = $state(false)
	let to = $state('')
	type Found = Exclude<LookedUp, { kind: 'refused' }>
	let found = $state.raw<Found | null>(null)
	const unread = $derived(found?.kind === 'bare' && found.why === LATER)
	let here = $state.raw<About | null>(null) // a draft about a post here
	const event = $derived(type === 'reply' && found?.kind === 'card' && !!found.card.event)
	const answerable = $derived(event && found?.kind === 'card' && takesAnswers(found.card.event!)) // it still takes answers
	let goes = $state<Rsvp | ''>('')
	const url = $derived(found?.kind === 'card' ? found.card.url : found?.kind === 'bare' ? found.url : '')
	const target = $derived(!t.about ? null : here ? { post: here.post! } : !found ? null : found.kind === 'card' && found.card.id ? { card: found.card.id } : found.kind === 'post' ? { post: found.id } : { url })
	const asks = $derived(t.about && !found && !here)
	let copies = $state.raw<string[] | null>(null)

	// Every edit is kept in Drafts; dismissing the dialog can never lose writing.
	const keep = keepDraft(() => ({
		type, title, content, when: $state.snapshot(when), goes, copies, shared: undefined,
		about: here ?? { url: url || to.trim() || undefined, looked: unread ? undefined : (found ?? undefined), words: (found?.kind === 'card' && found.card.title) || undefined },
		...zonesOf(when, untrack(() => keep.draft))
	}))
	$effect(() => void (drafts.taken = (isOpen && keep.draft?.id) || ''))
	let sending = $state(false)
	const busy = $derived(reading || sending)
	let given = $state('') // a text that was shared, or that a link brought: it must not look like one's own
	let told = $state.raw<string[]>([]) // what became of a share on the way here
	let round = $state(0) // the form is made anew for each draft
	let pictures: DraftPicture[] = []
	let kept = $state.raw<{ pictures: DraftPicture[]; copies: string[] | null }>()
	let working = $state(0) // pictures still being made smaller: until then the form stays
	function pictured(list: DraftPicture[]) {
		pictures = list
		keep.soon(list)
	}
	function ticked(list: string[], byHand: boolean) {
		copies = list
		if (!byHand) keep.known({ copies: list })
	}

	let dialog = $state<HTMLDialogElement>()
	let ask = $state<HTMLFormElement>()
	// Carta measures its textarea with requestAnimationFrame at mount; inside a
	// CLOSED dialog (display:none) that measures 0 and the inline height sticks
	// at 0px — a dead, unclickable editor until the first keystroke. So the
	// composer only mounts while the dialog is open.
	let isOpen = $state(false)
	let pane = $state<'post' | 'drafts' | 'feed'>('post')

	// Post-mount flag (H4 rule): SSR and first client render both show only the link, then the window takes over.
	let enhanced = $state(false)
	$effect(() => void (enhanced = true))
	const waiting = $derived(drafts.works ? drafts.list.length : 0)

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

	function fill(d: Draft, list: DraftPicture[]) {
		picked = d.type
		;({ title, content, goes, copies } = d)
		when = { ...d.when }
		const { post, url = '', looked } = d.about
		here = post ? d.about : null
		to = url
		found = looked ?? (isPage(url) ? { kind: 'bare', url, why: LATER } : null)
		pictures = list
		kept = { pictures: list, copies }
		pane = 'post'
		given = ''
		told = []
		error = d.why ?? '' // why it did not go out, or is not whole
		had = d.link ?? ''
		round++
		keep.begin(d)
	}
	const start = (over: Partial<Draft> = {}) => fill(newDraft(me && !me.isAnonymous ? me.user.id : '', over), [])
	// Empty each time: what was begun is in Drafts. Only what is on its way, or what the device did not keep, is still here.
	const mayLeave = () => !busy && !working && keep.safe
	function open(asked: Exclude<Ask, { draft: string }> = {}, may = mayLeave()) {
		const fresh = may && !unknown
		if (fresh) start('list' in asked ? {} : { type: asked.type })
		if (fresh && 'text' in asked) content = given = asked.text ?? '' // after it began, so that it is kept in Drafts
		if (fresh && 'type' in asked) told = [asked.lost && LOST, asked.cut && CUT].filter((s) => !!s) as string[]
		drafts.note = ''
		if ('list' in asked && waiting) pane = 'drafts'
		const address = 'to' in asked && fresh ? asked.to : undefined
		isOpen = true
		tick().then(() => {
			if (!dialog?.open) dialog?.showModal()
			if (!address) return
			to = address
			tick().then(() => ask?.requestSubmit())
		})
	}
	// From an address. One that waits stays so: taken, it would not go out any more.
	async function reopen(id: string) {
		const may = await keep.leave(pictures, sure)
		open({}, may)
		if (!may) return
		const d = await drafts.find(id)
		if (!d || d.state === 'waiting') return
		if (busy || working || drafts.busy) composer.ask ??= { draft: id } // begun meanwhile: it comes after that
		else await bring(d)
	}
	$effect(() => {
		const asked = composer.ask
		if (!asked || !enhanced) return
		if (unknown || busy || working || ('draft' in asked && drafts.busy)) return untrack(() => { if (!isOpen) open() }) // what was asked comes after it
		composer.ask = null
		untrack(async () => ('draft' in asked ? reopen(asked.draft) : open(asked, 'list' in asked ? mayLeave() : await keep.leave(pictures, sure))))
	})
	const sure = () => confirm('This device could not keep what you are writing in New. Go on without it?')
	// Core says again who this is.
	$effect(() => {
		if (!unknown && isOpen && !keep.draft && !busy) untrack(() => start())
	})
	function pick(next: TypeName) {
		picked = next
		error = had = ''
	}
	// The button that was pressed is gone, or says nothing: on to what is new.
	const attend = (id: string) => tick().then(() => document.getElementById(`${uid}-${id}`)?.focus())
	function show(next: typeof pane) {
		keep.flush()
		pane = next
		error = had = ''
		attend('h')
	}
	function say(why: string) {
		error = why
		attend('why')
	}
	function closed() {
		if (dialog?.open) return // opened again already
		keep.flush()
		isOpen = false
		pane = 'post'
		error = had = ''
	}

	async function bring({ id }: Draft) {
		if (drafts.busy || busy) return
		if (working) return say('One moment, preparing your pictures…')
		if (!(await keep.leave(pictures, sure))) return
		error = had = ''
		try {
			const got = await drafts.take(id)
			if (!got) return say('It went out just now.')
			fill(got.draft, got.pictures)
			attend('h')
		} catch {
			say('That draft could not be opened. Try again.')
		}
	}
	async function remove({ id }: Draft) {
		if (drafts.busy || busy) return
		error = had = ''
		await keep.settled // or it would be written again
		try {
			if (id === keep.draft?.id) start()
			pane = 'drafts'
			if ((await drafts.remove(id)) === 'gone') return say('It went out just now.')
			if (waiting) attend('h')
			else show('post')
		} catch {
			say('That draft could not be deleted. Try again.')
		}
	}

	const look: SubmitFunction = ({ cancel }) => {
		if (busy) return cancel()
		reading = true
		error = ''
		return async ({ result }) => {
			reading = false
			const looked = result.type === 'success' ? (result.data?.looked as LookedUp) : null, address = typed(to.trim())
			if (looked?.kind === 'post' && type === 'reply') {
				here = { post: looked.id } // the form there goes on with the draft
				await tick()
				dialog?.close()
				await goto(`/post/${encodeURIComponent(looked.id)}#reply`)
			} else if (looked?.kind === 'refused') error = looked.why
			else if (looked || (unanswered(result) && isPage(address))) {
				found = looked ?? { kind: 'bare', url: address, why: LATER }
				goes = ''
			} else if (unanswered(result)) error = 'That is not a web address.'
			else error = result.type === 'failure' && typeof result.data?.error === 'string' ? result.data.error : 'Something went wrong'
			if (error || found) attend(error ? 'why' : 'found')
		}
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (busy || !keep.draft) return // a double tap would publish twice
		error = had = ''
		const missing = lacks({ type, title, content, goes, event, pictures: pictures.length })
		if (missing) return say(missing)
		sending = true
		await post()
	}
	async function post() {
		const own = !t.about, was = type, from = new URLSearchParams(action.split('?')[1]).get('tab')
		const out = await keep.send(pictures)
		sending = false // before the focus goes to what is said: nothing that rests can take it
		if ('why' in out) {
			if (here) here = keep.draft?.about ?? here // the response it answered may be gone
			if (isOpen) {
				had = out.link ?? ''
				return say(out.why)
			}
			return drafts.say(out)
		}
		dialog?.close()
		start() // or its pictures would stay in the closed window
		if ('waits' in out) return drafts.say(out)
		if (!out.sent) {
			await invalidateAll()
			return drafts.say(out, was)
		}
		// Back to the timeline it was opened on, with what the answer says of it.
		const said = new URL(out.sent.location, location.href).searchParams, back = new URLSearchParams([...(from ? [['tab', from]] : []), ...(out.sent.held ? [['held', '1']] : []), ...said.getAll('missed').map((n) => ['missed', n])])
		await goto(own ? `/?${back}` : out.sent.location, { refreshAll: true })
	}
</script>

{#snippet problem()}{#if error}<p id="{uid}-why" class="error" role="alert" tabindex="-1">{error}{#if had}{' '}<a href={had} onclick={() => dialog?.close()}>Look at it</a>{/if}</p>{/if}{/snippet}

<a class="btn new-post" href={link} aria-label={waiting ? `New, ${waiting} draft${waiting > 1 ? 's' : ''}` : 'New'} onclick={(e) => { if (enhanced) { e.preventDefault(); open() } }}><Icon name="plus" /><span class="words">New</span>{#if waiting}<span class="draft-dot"></span>{/if}</a>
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
				<h2 id="{uid}-h" tabindex="-1">{{ post: 'New', drafts: 'Drafts', feed: 'Add a feed' }[pane]}</h2>
				<div class="side">
					{#if pane !== 'post'}<button type="button" class="switch" onclick={() => { if (pane === 'drafts' && mayLeave()) start(); show('post') }}>New post</button>
					{:else}
						{#if waiting}<button type="button" class="switch" onclick={() => show('drafts')}>Drafts ({waiting})</button>{/if}
						{#if me && !me.isAnonymous}<button type="button" class="switch" onclick={() => show('feed')}>Add a feed</button>{/if}
					{/if}
					<button type="button" class="dialog-close" aria-label="Close" onclick={() => dialog?.close()}>×</button>
				</div>
			</header>
			{#if drafts.note && isOpen}<p class="notice" role="alert">{drafts.note}</p>{/if}
			{#if pane === 'drafts'}
				<div class="panel">
					{@render problem()}
					<div class="way" role="status">{#if drafts.busy}<p class="notice">It is on its way. One moment…</p>{/if}</div>
					<DraftList list={drafts.list} open={bring} {remove} leave={() => dialog?.close()} />
				</div>
			{/if}
			{#if unknown}
				<div class="panel">
					<p class="notice" role="alert">RSC does not answer, so it cannot tell who you are. You can write here as soon as it does.</p>
					<button type="button" class="again" onclick={() => invalidateAll()}>Try again</button>
				</div>
			{/if}
			<!-- It stays while another is shown: chosen pictures and ticks are kept. -->
			<div class="panel" hidden={unknown || pane !== 'post'} inert={sending} aria-busy={sending}>
				<TypePicker {types} {type} {pick} />
				{#each told as s (s)}<p class="notice" role="status">{s}</p>{/each}
				{#if pane === 'post'}{@render problem()}{/if}
				{#if asks}
					<form method="POST" action="/new?/look" class="ask" data-waits bind:this={ask} use:enhance={look}>
						<label for="{uid}-to">Address of the {type === 'rsvp' ? 'event' : 'page'}</label>
						<div class="row">
							<input id="{uid}-to" name="to" type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://" bind:value={to} required aria-invalid={error ? 'true' : undefined} aria-describedby="{error ? `${uid}-why ` : ''}{uid}-hint" />
							<PasteAddress input="{uid}-to" set={(a) => (to = a)} />
							<button disabled={busy}>{reading ? 'Reading…' : 'Next'}</button>
						</div>
						<p id="{uid}-hint" class="hint">RSC reads the page and shows you what it found. Nothing is published yet.{#if content.trim()}{' '}Your text is kept.{/if}</p>
					</form>
				{:else if t.about && here}
					<p class="here">{here.words ? '' : 'About '}<a href="/post/{encodeURIComponent(here.post!)}" onclick={() => dialog?.close()}>{here.words || 'a post on RSC'}</a></p>
					{#if type === 'rsvp'}<AnswerPick form="{uid}-form" bind:goes />{/if}
				{:else if t.about && found}
					<div class="answered" id="{uid}-found" role="group" aria-label="What RSC found" tabindex="-1">
						{#if type === 'rsvp' || event}
							{#if found.kind === 'post'}<p>RSC has that page as a post. <a href="/post/{encodeURIComponent(found.id)}" onclick={() => dialog?.close()}>Look at it</a></p>{/if}
							<EventChoice {found} {url} form="{uid}-form" always={type === 'rsvp'} bind:goes />
						{:else if found.kind === 'post'}<p>That is a post on RSC. <a href="/post/{encodeURIComponent(found.id)}" onclick={() => dialog?.close()}>Look at it</a></p>
						{:else}<PageCard {url} answers={type === 'reply'} card={found.kind === 'card' ? found.card : null} authorSrc={found.kind === 'card' ? found.authorPhoto : null} pictureSrc={found.kind === 'card' ? found.picture : null} />{/if}
						{#if found.kind === 'bare'}<p class="notice" role="status">{found.why}{#if !unread}{' '}You can still publish: the address is shown.{/if}</p>{/if}
						<button type="button" class="other" onclick={() => { found = null; error = '' }}>Use another address</button>
					</div>
				{/if}
				<!-- One form for all types, so that pictures and ticks stay when the type changes. -->
				{#key round}
					<form id="{uid}-form" method="POST" action={t.about ? '/new?/publish' : action} class="composer" hidden={asks} enctype={me?.pictures ? 'multipart/form-data' : undefined} data-waits onsubmit={submit}>
						{#if keep.draft?.shared}<p class="hint">This was shared to RSC.</p>
						{:else if given.trim() && content === given}<p class="hint">This text was shared to RSC.</p>{/if}
						<NewFields pictures={me?.pictures} {type} {target} {busy} event={answerable} {goes} {kept} {pictured} bind:working {ticked} shown={isOpen && !unknown && pane === 'post' && !asks} describedby={error ? `${uid}-why` : undefined} bind:title bind:content bind:when />
					</form>
				{/key}
			</div>
			{#if me && !me.isAnonymous}
				<div class="panel" hidden={pane !== 'feed'}>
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
	.again { align-self: start; }
	.side { display: flex; align-items: center; gap: var(--space-sm); }
	.switch, .other { min-height: 44px; padding: 0 var(--space-sm); border: 0; background: none; color: var(--color-accent); font-size: var(--text-sm); font-weight: 400; text-decoration: underline; }
	.other { justify-self: start; padding: 0; }
	.ask, .answered { display: grid; gap: var(--space-sm); }
	.ask label { font-size: var(--text-sm); font-weight: 700; }
	.row { display: flex; flex-wrap: wrap; gap: var(--space-sm); }
	.row input { flex: 1 1 9rem; min-width: 0; min-height: 48px; font-size: var(--text-md); }
	.hint { color: var(--color-secondary); font-size: var(--text-sm); }
	.way:not(:has(p)) { margin-bottom: calc(-1 * var(--space-md)); }
	.here { overflow-wrap: anywhere; }
	p { margin: 0; }
</style>
