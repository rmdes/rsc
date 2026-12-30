<script lang="ts">
	import { kindOf } from '@rsc/render/src/enclosure.ts'
	import { plaintext } from '@rsc/render/src/plaintext.ts'
	import { toggleClamp, markClipped } from './expand'
	import PersonCard from './PersonCard.svelte'

	// THE {@html} chokepoint — the only one in the codebase. contentHtml is
	// produced exclusively by lib/server/render.ts (sanitized server-side at
	// all three ingress points); anything without it falls back to plaintext,
	// never raw. Prop type is the minimal shape this component actually
	// reads (not TimelineEntry) so callers like the history page — which only
	// have a version's content/contentHtml, not a full TimelineEntry — can
	// route through the same one chokepoint.
	// `mf` marks the text as the microformats content of the post around it.
	let { post, mf = false }: { mf?: boolean; post: { content: string; contentHtml?: string; enclosures?: { url: string; mimeType: string | null; title: string | null; sizeBytes: number | null; durationSeconds: number | null }[] } } = $props()

	// MASTER.md "text first, enclosures second": native elements only, an
	// attachment block BELOW the text, never a hero. Only http(s) URLs render
	// (feed-supplied values; anything else falls to nothing, not to a link).
	// A picture of this site has only a path while the site has no public address.
	const httpUrl = (u: string): boolean => u.startsWith('https://') || u.startsWith('http://') || u.startsWith('/pictures/')
	const mmss = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
	const label = (e: { url: string; title: string | null; durationSeconds: number | null }): string =>
		e.title ?? (e.durationSeconds ? `Audio · ${mmss(e.durationSeconds)}` : new URL(e.url).hostname)
	const enclosures = $derived((post.enclosures ?? []).filter((e) => httpUrl(e.url)))
	const isImage = (e: { url: string; mimeType: string | null }): boolean => kindOf(e.mimeType, e.url) === 'image'
	const images = $derived(enclosures.filter(isImage))
</script>

<!-- The card opens on the mentions in the text. -->
<PersonCard mentions text={post.contentHtml}>
	{#snippet children(names)}
		<!-- click-to-expand is a pointer convenience; keyboard/AT users reach the full text via the conversation link -->
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<!-- Nothing is loaded for pointing at a link: a stranger chose where it leads. -->
		<div class="body" class:e-content={mf} data-sveltekit-preload-data="off" onclick={toggleClamp} use:markClipped {@attach names}>
			<!-- '' is a real answer: everything was sanitized away. Only a missing value falls back. -->
			{#if post.contentHtml !== undefined}
				{@html post.contentHtml}
			{:else}
				<p>{plaintext(post.content)}</p>
			{/if}
		</div>
	{/snippet}
</PersonCard>
{#if enclosures.length > 0}
	<div class="enclosures">
		{#if images.length > 0}
			<div class={['images', images.length > 1 && 'several']}>
				{#each images as e, i (e.url)}
					<a href={e.url} rel="noreferrer" aria-label={e.title ? undefined : `Picture ${i + 1}`}><img class={[mf && 'u-photo']} loading="lazy" src={e.url} alt={e.title ?? ''} /></a>
				{/each}
			</div>
		{/if}
		{#each enclosures.filter((e) => !isImage(e)) as e (e.url)}
			{#if kindOf(e.mimeType, e.url) === 'audio'}
				<figure>
					<figcaption>{label(e)}</figcaption>
					<audio controls preload="none" src={e.url}></audio>
				</figure>
			{:else if kindOf(e.mimeType, e.url) === 'video'}
				<!-- svelte-ignore a11y_media_has_caption — remote feed media ships no track -->
				<video controls preload="none" src={e.url}></video>
			{:else}
				<a href={e.url} rel="noopener nofollow" download>{label(e)}</a>
			{/if}
		{/each}
	</div>
{/if}

<style>
	.enclosures {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}
	.enclosures figure {
		margin: 0;
	}
	.enclosures figcaption {
		font-size: 0.8125rem;
		color: var(--color-secondary);
		margin-bottom: 0.25rem;
	}
	.enclosures audio,
	.enclosures video {
		width: 100%;
		max-width: 100%;
	}
	.images a { display: block; }
	.images img { display: block; max-width: 100%; max-height: 36rem; }
	.several { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-sm); }
	.several img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; }
	.enclosures video {
		border-radius: var(--radius);
		height: auto;
	}
</style>
