<script lang="ts">
	import PictureFields from '#lib/PictureFields.svelte'
	import MarkdownComposer from '#lib/MarkdownComposer.svelte'
	import { editNote } from '#lib/networks.ts'
	import EventFields from '#lib/EventFields.svelte'
	import { noWhen, whenOf } from '#lib/events.ts'
	import { enhance } from '$app/forms'
	let { data, form } = $props()
	// $derived (not $state): seeds from the post, holds local edits (bind:value
	// reassigns it), and re-seeds when navigating to a different post — same-route
	// component reuse otherwise keeps a stale $state. Svelte 5.25+ reassignable derived.
	let content = $derived(data.text)
	let when = $derived(form?.when ?? (data.post.event ? whenOf(data.post.event) : noWhen()))
</script>

<svelte:head><title>Edit — RSC</title></svelte:head>

<div class="lens talk">
	<h1>Edit post</h1>
	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
	<form method="POST" action="?/edit" class="composer" enctype={data.me?.pictures ? 'multipart/form-data' : undefined} use:enhance>
		{#key data.post.id}{#if data.post.title}<label class="title">{data.post.event ? 'Name' : 'Title'}<input name="title" maxlength="1000" autocomplete="off" required value={data.post.title} /></label>{/if}{#if data.post.event}<EventFields bind:when was={data.post.event} />{/if}<MarkdownComposer post={data.post.id} required={!data.had?.length && !data.post.event} bind:value={content} />{#if data.me?.pictures}<PictureFields limits={data.me.pictures} had={data.had} />{/if}{/key}
		{#each data.sent ?? [] as copy (copy.network)}<p class="field-hint">{editNote(copy)}{#if copy.edit === 'not-connected'}{' '}<a href="/settings/networks">Connect it here</a>{/if}</p>{/each}
		<button>Save</button>
	</form>
	<p><a href="/post/{data.post.id}">Cancel</a></p>
</div>

<style>
	.title { display: grid; gap: 6px; font-size: var(--text-sm); font-weight: 700; }
	.title input { min-height: 48px; font-size: var(--text-md); }
</style>
