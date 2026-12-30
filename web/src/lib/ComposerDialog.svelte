<script lang="ts">
	import { enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { untrack } from 'svelte'
	import MarkdownComposer from './MarkdownComposer.svelte'
	import PictureFields from './PictureFields.svelte'
	import CopyTicks from './CopyTicks.svelte'
	import type { PictureLimits } from './types'
	import { restoredText, saveDraft } from './draft'

	let {
		action,
		pictures = null
	}: {
		action: string
		pictures?: PictureLimits | null // null: no pictures, as for guests
	} = $props()

	// Two of these stand on the page (desktop rail, mobile menu panel); each needs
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

{#if enhanced}
	<button
		type="button"
		class="composer-open"
		onclick={() => {
			isOpen = true
			dialog?.showModal()
		}}
	>
		New post{#if hasDraft}<span class="draft-badge">draft</span>{/if}
	</button>
	<!-- Click-on-backdrop closes; Esc is the native keyboard equivalent. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<dialog
		bind:this={dialog}
		class="composer-dialog"
		aria-labelledby={`composer-dialog-title-${uid}`}
		onclick={(e) => {
			if (e.target === dialog) dialog?.close()
		}}
		onclose={() => (isOpen = false)}
	>
		<div class="composer-dialog-body">
			<header>
				<h2 id={`composer-dialog-title-${uid}`}>New post</h2>
				<button type="button" class="dialog-close" aria-label="Close" onclick={() => dialog?.close()}>×</button>
			</header>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<form method="POST" {action} class="composer" enctype={pictures ? 'multipart/form-data' : undefined} use:enhance={submit}>
				{#if isOpen}
					<MarkdownComposer placeholder="what's happening?" bind:value={content} />
				{/if}
				{#if pictures}<PictureFields limits={pictures} />{/if}
				<CopyTicks />
				<button>Post</button>
			</form>
		</div>
	</dialog>
{:else}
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
