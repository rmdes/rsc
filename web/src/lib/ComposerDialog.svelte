<script lang="ts">
	import { enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { untrack } from 'svelte'
	import MarkdownComposer from './MarkdownComposer.svelte'
	import PictureFields from './PictureFields.svelte'
	import CopyTicks from './CopyTicks.svelte'
	import ReplyToPage from './ReplyToPage.svelte'
	import SubscribeForm from './SubscribeForm.svelte'
	import type { PictureLimits } from './types'
	import { restoredText, saveDraft } from './draft'

	let {
		action,
		pictures = null,
		member = false,
		link = null
	}: {
		action: string
		pictures?: PictureLimits | null // null: no pictures, as for guests
		member?: boolean // registered: may also reply to a web page, and subscribe
		link?: string | null // the + of the phone opens it, not a button; where it leads without JavaScript
	} = $props()

	// Two of these stand on the page (desktop rail, phone header); each needs
	// its own dialog-title id.
	const uid = $props.id()

	let content = $state('')
	let error = $state('')
	let dialog = $state<HTMLDialogElement>()
	// Carta measures its textarea with requestAnimationFrame at mount; inside a
	// CLOSED dialog (display:none) that measures 0 and the inline height sticks
	// at 0px — a dead, unclickable editor until the first keystroke. So the
	// composer only mounts while the dialog is open.
	let isOpen = $state(false)
	const TABS = { post: 'Post', page: 'Reply', feed: 'Subscribe' }
	let tab = $state<keyof typeof TABS>('post')

	// Post-mount flag (H4 rule): SSR and first client render both show the
	// plain <details> form — the no-JS baseline — then this flips and the
	// button+dialog take over. Restoring the draft happens in the same effect
	// so the enhanced branch never renders un-seeded fields.
	let enhanced = $state(false)
	$effect(() => {
		content = restoredText('compose', untrack(() => content), undefined)
		enhanced = true
	})

	// Every edit persists; dismissing the dialog can never lose writing.
	$effect(() => {
		if (enhanced) saveDraft('compose', { content })
	})

	// The badge signals resumable WRITING — a remembered handle alone isn't a draft.
	const hasDraft = $derived(!!content.trim())

	function open() {
		isOpen = true
		dialog?.showModal()
	}

	const submit: SubmitFunction = ({ formElement }) =>
		async ({ result, update }) => {
			if (result.type === 'failure') {
				error = typeof result.data?.error === 'string' ? result.data.error : 'Something went wrong'
			} else if (result.type === 'error') {
				error = 'Something went wrong'
			} else {
				// Confirmed success: only now does the draft die.
				error = ''
				content = ''
				formElement.reset() // the pictures too
				dialog?.close()
			}
			await update()
		}
</script>

{#snippet label()}New post{#if hasDraft}<span class="draft-badge">draft</span>{/if}{/snippet}

{#if link}
	<a class="spacer btn plus" href={link} aria-label={hasDraft ? 'New, with a draft' : 'New'} onclick={(e) => { if (enhanced) { e.preventDefault(); open() } }}>
		<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M10 2v16M2 10h16" stroke="currentColor" stroke-width="3" /></svg>
		{#if hasDraft}<span class="plus-draft"></span>{/if}
	</a>
{:else if enhanced}
	<button type="button" class="composer-open" onclick={open}>{@render label()}</button>
{/if}
{#if enhanced}
	<!-- Click-on-backdrop closes; Esc is the native keyboard equivalent. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<dialog
		bind:this={dialog}
		class="composer-dialog"
		aria-labelledby={`${uid}-${tab}`}
		onclick={(e) => {
			if (e.target === dialog) dialog?.close()
		}}
		onclose={() => (isOpen = false)}
	>
		<div class="composer-dialog-body">
			<header>
				{#if member}
					<div class="tabs" role="tablist" aria-label="What to write">
						{#each Object.keys(TABS) as (keyof typeof TABS)[] as t (t)}
							<button type="button" role="tab" id={`${uid}-${t}`} aria-selected={tab === t} aria-controls={`${uid}-${t}-panel`} onclick={() => (tab = t)}>{TABS[t]}</button>
						{/each}
					</div>
				{:else}
					<h2 id={`${uid}-post`}>New post</h2>
				{/if}
				<button type="button" class="dialog-close" aria-label="Close" onclick={() => dialog?.close()}>×</button>
			</header>
			<!-- Both stay while one is hidden: chosen pictures and ticks are kept. -->
			<div class="tab-panel" id={`${uid}-post-panel`} role={member ? 'tabpanel' : undefined} aria-labelledby={member ? `${uid}-post` : undefined} hidden={tab !== 'post'}>
				{#if error}<p class="error" role="alert">{error}</p>{/if}
				<form method="POST" {action} class="composer" enctype={pictures ? 'multipart/form-data' : undefined} use:enhance={submit}>
					{#if isOpen && tab === 'post'}
						<MarkdownComposer placeholder="what's happening?" bind:value={content} />
					{/if}
					{#if pictures}<PictureFields limits={pictures} />{/if}
					<CopyTicks />
					<button>Post</button>
				</form>
			</div>
			{#if member}
				<div class="tab-panel" id={`${uid}-page-panel`} role="tabpanel" aria-labelledby={`${uid}-page`} hidden={tab !== 'page'}>
					<ReplyToPage {pictures} shown={isOpen && tab === 'page'} done={() => dialog?.close()} />
				</div>
				<div class="tab-panel" id={`${uid}-feed-panel`} role="tabpanel" aria-labelledby={`${uid}-feed`} hidden={tab !== 'feed'}>
					<!-- A plain form: the front page shows what RSC found, or the list of feeds to choose from. -->
					<SubscribeForm id={`${uid}-feed-url`} action="/?/subscribe" labelled />
				</div>
			{/if}
		</div>
	</dialog>
{:else if !link}
	<details class="panel" open>
		<summary>New post</summary>
		<form method="POST" {action} class="composer" enctype={pictures ? 'multipart/form-data' : undefined}>
			<MarkdownComposer placeholder="what's happening?" bind:value={content} />
			{#if pictures}<PictureFields limits={pictures} />{/if}
			<CopyTicks />
			<button>Post</button>
		</form>
	</details>
{/if}

<style>
	.tabs { display: flex; flex-wrap: wrap; gap: 0 var(--space-lg); }
	/* The header's rule is the row's line: the open tab stands on it in the accent colour. */
	.tabs button {
		min-height: 44px;
		margin-bottom: calc(-1 * var(--space-3) - 2px);
		padding: 0;
		border: 0;
		border-bottom: 2px solid transparent;
		background: none;
		color: var(--color-foreground);
		font-size: 1rem;
	}
	.tabs button:hover { color: var(--color-accent); }
	.tabs button[aria-selected='true'] { border-bottom-color: var(--color-accent); color: var(--color-accent); }
	.tab-panel { display: flex; flex: 1; flex-direction: column; gap: var(--space-md); min-height: 0; }
	.tab-panel[hidden] { display: none; }
</style>
