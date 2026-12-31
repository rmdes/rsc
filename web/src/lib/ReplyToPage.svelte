<script lang="ts">
	import { applyAction, enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { goto } from '$app/navigation'
	import { untrack } from 'svelte'
	import type { LookedUp } from './api.ts'
	import CopyTicks from './CopyTicks.svelte'
	import MarkdownComposer from './MarkdownComposer.svelte'
	import PageCard from './PageCard.svelte'
	import PictureFields from './PictureFields.svelte'
	import { restoredText, saveDraft } from './draft'
	import type { PictureLimits } from './types'

	// The second tab of the "New post" window. The page /reply does the same without JavaScript
	// and for the bookmark; the server's side is there, and both share the draft of this tab.
	// `shown`: the editor measures itself, so it is made only while it can be seen.
	let { pictures = null, shown, done }: { pictures?: PictureLimits | null; shown: boolean; done: () => void } = $props()

	const uid = $props.id()
	type Found = Extract<LookedUp, { kind: 'card' | 'bare' }>
	let found = $state<Found | null>(null)
	const url = $derived(found?.kind === 'card' ? found.card.url : (found?.url ?? ''))
	let to = $state('')
	let error = $state('')
	let busy = $state(false)

	let content = $state('')
	let restored = $state(false)
	$effect(() => {
		content = restoredText('reply-page', untrack(() => content), undefined, 'tab')
		restored = true
	})
	$effect(() => {
		if (restored) saveDraft('reply-page', { content }, 'tab')
	})

	const failed = (data: Record<string, unknown> | undefined) => (typeof data?.error === 'string' ? data.error : 'Something went wrong')

	const look: SubmitFunction = ({ cancel }) => {
		if (busy) return cancel()
		busy = true
		error = ''
		return async ({ result }) => {
			busy = false
			const looked = result.type === 'success' ? (result.data?.looked as LookedUp) : null
			if (looked?.kind === 'post') {
				done()
				await goto(`/post/${encodeURIComponent(looked.id)}#reply`)
			} else if (looked?.kind === 'refused') error = looked.why
			else if (looked) found = looked
			else error = failed(result.type === 'failure' ? result.data : undefined)
		}
	}

	const publish: SubmitFunction = ({ formElement, cancel }) => {
		if (busy) return cancel() // a double tap would publish twice
		busy = true
		error = ''
		return async ({ result }) => {
			busy = false
			if (result.type === 'redirect') {
				content = to = ''
				formElement.reset() // the pictures, and the copies' form id
				found = null
				done()
				await applyAction(result)
				return
			}
			error = failed(result.type === 'failure' ? result.data : undefined)
			if (result.type === 'failure' && result.data?.again) found = null
		}
	}
</script>

{#if error}<p id="{uid}-why" class="error" role="alert">{error}</p>{/if}
{#if found}
	<div class="answered">
		<PageCard {url} card={found.kind === 'card' ? found.card : null} authorSrc={found.kind === 'card' ? found.authorPhoto : null} pictureSrc={found.kind === 'card' ? found.picture : null} />
		{#if found.kind === 'bare'}<p class="notice" role="status">{found.why} You can still publish: the address is shown.</p>{/if}
		<button type="button" class="other" onclick={() => { found = null; error = '' }}>Use another address</button>
	</div>
	<form method="POST" action="/reply?/publish" class="composer" enctype={pictures ? 'multipart/form-data' : undefined} use:enhance={publish}>
		{#if found.kind === 'card'}<input type="hidden" name="card" value={found.card.id} />{:else}<input type="hidden" name="url" value={url} />{/if}
		{#if shown}<MarkdownComposer placeholder="write a reply" bind:value={content} />{/if}
		{#if pictures}<PictureFields limits={pictures} />{/if}
		<CopyTicks />
		<button disabled={busy}>{busy ? 'Publishing…' : 'Publish reply'}</button>
	</form>
{:else}
	<form method="POST" action="/reply?/look" class="ask" use:enhance={look}>
		<label for="{uid}-to">Address of the page you reply to</label>
		<input id="{uid}-to" name="to" type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://" bind:value={to} required aria-invalid={error ? 'true' : undefined} aria-describedby="{error ? `${uid}-why ` : ''}{uid}-hint" />
		<button disabled={busy}>{busy ? 'Reading…' : 'Read the page'}</button>
		<p id="{uid}-hint" class="hint">RSC reads the page and shows you what it found. Nothing is published yet.{#if content.trim()}{' '}Your unfinished reply is kept.{/if}</p>
	</form>
{/if}

<style>
	.ask { display: grid; justify-items: start; gap: var(--space-sm); }
	.ask label { font-size: var(--text-sm); font-weight: 700; }
	.ask input { width: 100%; min-height: 44px; font-size: var(--text-md); }
	.ask button { min-height: 44px; }
	.hint { margin: 0; color: var(--color-secondary); font-size: var(--text-sm); }
	.answered { display: grid; justify-items: start; gap: var(--space-sm); }
	.answered p { margin: 0; }
	.other { min-height: 44px; padding: 0; border: 0; background: none; color: var(--color-accent); font-size: var(--text-sm); font-weight: 400; text-decoration: underline; }
	/* The card takes its share: the text keeps a fixed height, and the window scrolls. */
	.composer :global(.carta-editor) { flex: none; height: 12rem; }
</style>
