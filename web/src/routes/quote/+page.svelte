<script lang="ts">
	import CopyTicks from '#lib/CopyTicks.svelte'
	import MarkdownComposer from '#lib/MarkdownComposer.svelte'
	import PictureFields from '#lib/PictureFields.svelte'
	import AboutCard from '#lib/AboutCard.svelte'
	import { excerpt } from '#lib/excerpt.ts'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const q = $derived(data.quoted)
	// Shown as it will stand below the words.
	const shown = $derived({ ...q, act: { does: 'quote' as const, url: `https://rsc.invalid/post/${q.id}`, words: true, gone: false, item: { id: q.id, author: q.author.displayName, person: true, title: q.title, text: excerpt(q), picture: null } } })
	let content = $state((() => form?.content ?? '')())
</script>

<svelte:head><title>Quote — {data.site.name}</title></svelte:head>

<div class="lens talk">
	<h1>Quote</h1>
	{#if form?.error}<p id="quote-error" class="error" role="alert">{form.error}</p>{/if}
	<form method="POST" class="composer" enctype={data.me?.pictures ? 'multipart/form-data' : undefined}>
		<MarkdownComposer placeholder="say something about it" describedby={form?.error ? 'quote-error' : undefined} bind:value={content} />
		<AboutCard post={shown} />
		{#if data.me?.pictures}<PictureFields limits={data.me.pictures} />{/if}
		<CopyTicks />
		<button>Quote</button>
	</form>
</div>
