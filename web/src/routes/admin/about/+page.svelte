<script lang="ts">
	import { enhance } from '$app/forms'
	import MarkdownComposer from '#lib/MarkdownComposer.svelte'

	let { data, form } = $props()
	// Seeds from what is stored, holds what is typed, and starts again after a save.
	let text = $derived(form?.text ?? data.text)
</script>

<svelte:head><title>Admin · About page — RSC</title></svelte:head>

<h2 id="about-heading">About page</h2>
<p class="field-hint" id="about-hint">What this site is about, who it is for, its rules: the whole text of <a href="/about">the about page</a> is yours. In Markdown, at most 20,000 characters.{data.own ? '' : ' This is the text RSC shows until you write your own.'}</p>

{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
{#if form?.saved}<p class="notice confirm" role="status">Saved. <a href="/about">See the page</a></p>{/if}

<form method="POST" class="composer" use:enhance={() => async ({ update }) => update({ reset: false })}>
	{#if !data.own}<input type="hidden" name="start" value={data.text} />{/if}
	<MarkdownComposer labelledby="about-heading" describedby="about-hint" bind:value={text} />
	<button>Save</button>
	{#if data.own}
		<details class="confirm-gate">
			<summary class="danger-link">Go back to RSC's text</summary>
			<p class="field-hint">Your text is deleted. This can't be undone.</p>
			<button name="verb" value="reset" formnovalidate>Delete my text</button>
		</details>
	{/if}
</form>
