<script lang="ts">
	import PictureFields from '#lib/PictureFields.svelte'
	import MarkdownComposer from '#lib/MarkdownComposer.svelte'
	import { enhance } from '$app/forms'
	let { data, form } = $props()
	// $derived (not $state): seeds from the post, holds local edits (bind:value
	// reassigns it), and re-seeds when navigating to a different post — same-route
	// component reuse otherwise keeps a stale $state. Svelte 5.25+ reassignable derived.
	let content = $derived(data.text)
</script>

<svelte:head><title>Edit — RSC</title></svelte:head>

<div class="lens">
	<h1>Edit post</h1>
	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
	<form method="POST" action="?/edit" class="composer" enctype={data.me?.pictures ? 'multipart/form-data' : undefined} use:enhance>
		{#key data.post.id}<MarkdownComposer post={data.post.id} bind:value={content} />{#if data.me?.pictures}<PictureFields limits={data.me.pictures} had={data.had} />{/if}{/key}
		<button>Save</button>
	</form>
	<p><a href="/post/{data.post.id}">Cancel</a></p>
</div>
