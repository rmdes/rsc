<script lang="ts">
	import PostBody from '#lib/PostBody.svelte'

	// The text is the admin's (Admin → About page), or RSC's own until there is one (lib/about.ts).
	let { data } = $props()
</script>

<svelte:head>
	<title>{data.meta.title}</title>
</svelte:head>

<div class="lens about">
	<h1>About {data.site.name}</h1>
	<PostBody post={{ content: '', contentHtml: data.contentHtml }} />
</div>

<style>
	/* Reading rhythm only; colors/spacing/fonts come from app.css tokens. */
	.about { max-width: 44rem; line-height: 1.7; padding-bottom: var(--space-xl); }
	.about h1 { font-size: 2.25rem; margin-block: var(--space-md); overflow-wrap: anywhere; }
	.about :global(.body) { display: grid; gap: var(--space-md); overflow-wrap: anywhere; }
	.about :global(.body > *) { margin: 0; min-width: 0; }
	.about :global(.body :is(h1, h2)) { font-size: 1.5rem; margin-top: var(--space-md); }
	.about :global(.body :is(ul, ol)) { padding-left: var(--space-lg); display: grid; gap: var(--space-sm); }
	.about :global(.body a) { color: var(--color-accent-text); }
	.about :global(.body img) { max-width: 100%; height: auto; }
</style>
