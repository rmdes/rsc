<script lang="ts">
	import type { PageMeta, Site } from './types'

	// The ONLY writer of preview tags, rendered once by the root layout: Svelte keeps
	// every copy of a <meta> that layouts and pages write, and each must appear once.
	// `url` is typed by what is read: SvelteKit's page.url is a read-only URL.
	let { meta, site, url }: { meta?: PageMeta; site: Site; url: Pick<URL, 'origin' | 'pathname'> & { searchParams: { has(name: string): boolean } } } = $props()

	const self = $derived(url.origin + url.pathname)
	const description = $derived(meta?.description ?? site.description)
	const ours = $derived(meta?.image ?? (site.imageUrl ? null : '/site-card.jpg'))
</script>

<svelte:head>
	<meta name="description" content={description} />
	<meta property="og:site_name" content={site.name} />
	<meta property="og:type" content={meta?.type ?? 'website'} />
	<meta property="og:title" content={meta?.ogTitle ?? site.name} />
	<meta property="og:description" content={description} />
	<meta property="og:url" content={self} />
	<meta property="og:image" content={ours ? url.origin + ours : site.imageUrl} />
	{#if ours}
		<meta property="og:image:width" content="1200" />
		<meta property="og:image:height" content="630" />
	{/if}
	<meta property="og:image:alt" content={meta?.alt ?? site.name} />
	<meta name="twitter:card" content="summary_large_image" />
	{#if meta?.noindex}<meta name="robots" content="noindex" />{/if}
	{#if !url.searchParams.has('before')}<link rel="canonical" href={meta?.canonical ?? self} />{/if}
</svelte:head>
