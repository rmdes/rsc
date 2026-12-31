<script lang="ts">
	import { page } from '$app/state'
	import CopyTicks from './CopyTicks.svelte'
	import MarkdownComposer from './MarkdownComposer.svelte'
	import PictureFields from './PictureFields.svelte'
	import { POST_TYPES, type TypeName } from './post-types.ts'
	import type { PictureLimits } from './types'

	// The fields of one type, for a form that posts to /new?/publish: the "New" window and the page /new. What was
	// written stays when the type changes. target: what it is about; only core knows its address, if it could read it.
	let { type, target = null, pictures = null, shown = true, busy = false, describedby, title = $bindable(''), content = $bindable('') }: {
		type: TypeName
		target?: { post: string } | { card: string } | { url: string } | null
		pictures?: PictureLimits | null
		shown?: boolean // the editor measures itself, so it is made only while it can be seen
		busy?: boolean
		describedby?: string
		title?: string
		content?: string
	} = $props()
	const uid = $props.id()
	const t = $derived(POST_TYPES[type])
	// Mastodon and Bluesky get no likes, reposts and bookmarks.
	const copied = $derived(!t.about || type === 'reply' || type === 'quote')
	const limits = $derived(pictures ?? page.data?.me?.pictures ?? null)
</script>

<input type="hidden" name="type" value={type} />
{#each Object.entries(target ?? {}) as [name, value] (name)}<input type="hidden" {name} {value} />{/each}
{#if type === 'article'}
	<div class="title">
		<label for="{uid}-title">Title</label>
		<input id="{uid}-title" name="title" maxlength="1000" autocomplete="off" required bind:value={title} />
	</div>
{/if}
{#snippet pics()}{#if limits && t.pictures}<PictureFields {limits} />{/if}{/snippet}
<!-- One block for all types: chosen pictures stay when the type changes. -->
<div class="fields" class:first={type === 'photo'}>
	<div class="words"><span id="{uid}-text" class="visually-hidden">Your text</span>{#if shown}<MarkdownComposer placeholder={t.placeholder} required={t.words} {describedby} labelledby="{uid}-text" bind:value={content} />{/if}</div>
	{@render pics()}
</div>
{#if copied}<CopyTicks />{/if}
<button disabled={busy}>{busy ? 'One moment…' : t.send}</button>

<style>
	.title { display: grid; gap: 6px; }
	.title label { font-size: var(--text-sm); font-weight: 700; }
	.title input { min-height: 48px; font-size: var(--text-md); font-weight: 700; }
	.fields { display: flex; flex: 1 0 auto; flex-direction: column; gap: var(--space-md); }
	.fields.first { flex-direction: column-reverse; justify-content: flex-end; }
	.words { display: flex; flex: 1 0 11rem; flex-direction: column; }
	.first .words { flex: 0 0 11rem; }
	button { align-self: start; }
</style>
