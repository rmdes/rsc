<script lang="ts">
	import { kindOf } from '@rsc/render/src/enclosure.ts'
	import { plaintext } from '@rsc/render/src/plaintext.ts'
	import { excerpt, isLong } from './excerpt'
	import { enqueue, playable, player, queued, unqueue, type Track } from './player.svelte.ts'
	import PersonCard from './PersonCard.svelte'

	type Enclosure = { url: string; mimeType: string | null; title: string | null; sizeBytes: number | null; durationSeconds: number | null }

	// THE {@html} chokepoint — the only one in the codebase. contentHtml is
	// produced exclusively by lib/server/render.ts (sanitized server-side at
	// all three ingress points); anything without it falls back to plaintext,
	// never raw. Prop type is the minimal shape this component actually
	// reads (not TimelineEntry) so callers like the history page — which only
	// have a version's content/contentHtml, not a full TimelineEntry — can
	// route through the same one chokepoint.
	// `mf` marks the text as the microformats content of the post around it.
	// `brief`: words and pictures stay in the page, unseen; sound and video are shown. `cut`: cut after some lines
	// if it is long, and the address of the whole. `first`: a photo or video post, so those stand above the words.
	let { post, mf = false, brief = false, cut = null, first = false }: { mf?: boolean; first?: boolean; brief?: boolean; cut?: string | null; post: { id?: string; title?: string | null; author?: { displayName: string }; content: string; contentHtml?: string; enclosures?: Enclosure[] } } = $props()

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
	// What the player says of it once this post is out of view.
	const track = (e: Enclosure): Track => ({
		src: e.url,
		video: kindOf(e.mimeType, e.url) === 'video',
		title: post.title || excerpt(post) || label(e),
		who: post.author?.displayName ?? '',
		href: post.id ? `/post/${post.id}` : location.pathname
	})

	let measured = $state<boolean>()
	let opened = $state(false)
	const long = $derived(cut !== null && !opened && (measured ?? isLong(post)))
	// Only the browser knows how high it is; pictures and turning the phone change that.
	let text: HTMLElement | undefined
	const measure = (el: HTMLElement) => {
		text = el
		if (cut === null) return
		const look = () => (measured = el.scrollHeight > 9 * parseFloat(getComputedStyle(document.documentElement).fontSize))
		look()
		el.addEventListener('load', look, true)
		window.addEventListener('resize', look)
		return () => {
			el.removeEventListener('load', look, true)
			window.removeEventListener('resize', look)
		}
	}
</script>

{#snippet words()}
	<!-- The card opens on the mentions in the text. -->
	<PersonCard mentions text={post.contentHtml}>
		{#snippet children(names)}
			<!-- Nothing is loaded for pointing at a link: a stranger chose where it leads. -->
			<div class={['body', mf && 'e-content', long && 'cut']} data-sveltekit-preload-data="off" {@attach names} {@attach measure}>
				<!-- '' is a real answer: everything was sanitized away. Only a missing value falls back. -->
				{#if post.contentHtml !== undefined}
					{@html post.contentHtml}
				{:else}
					<p>{plaintext(post.content)}</p>
				{/if}
			</div>
		{/snippet}
	</PersonCard>
	{#if long && cut}<a class="show-all" href={cut} onclick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); opened = true; if (text) { text.tabIndex = -1; text.focus() } }}>Show all</a>{/if}
{/snippet}
{#snippet pictures()}
	{#if images.length > 0}
		<div class={['images', images.length > 1 && 'several']}>
			{#each images as e, i (e.url)}
				<a href={e.url} rel="noreferrer" aria-label={e.title ? undefined : `Picture ${i + 1}`}><img class={[mf && 'u-photo']} loading="lazy" src={e.url} alt={e.title ?? ''} /></a>
			{/each}
		</div>
	{/if}
{/snippet}
{#snippet later(e: Enclosure)}
	<!-- Only while something else plays: until then there is nothing to wait for. -->
	{#if player.now && player.now.src !== e.url}
		<button type="button" class="later" onclick={() => (queued(e.url) ? unqueue(e.url) : enqueue(track(e)))}>{queued(e.url) ? 'Remove from queue' : 'Add to queue'}</button>
	{/if}
{/snippet}
{#snippet media()}
{#if enclosures.length > images.length}
	<div class="enclosures">
		{#each enclosures.filter((e) => !isImage(e)) as e (e.url)}
			{#if kindOf(e.mimeType, e.url) === 'audio'}
				<figure>
					<figcaption>{label(e)}</figcaption>
					<audio controls preload="none" src={e.url} {@attach playable(() => track(e))}></audio>
					{@render later(e)}
				</figure>
			{:else if kindOf(e.mimeType, e.url) === 'video'}
				<!-- svelte-ignore a11y_media_has_caption — remote feed media ships no track -->
				<figure><video controls preload="none" src={e.url} {@attach playable(() => track(e))}></video>
					{@render later(e)}
				</figure>
			{:else}
				<a href={e.url} rel="noopener nofollow" download>{label(e)}</a>
			{/if}
		{/each}
	</div>
{/if}
{/snippet}

{#if brief}<div hidden>{@render words()}{@render pictures()}</div>{@render media()}
{:else if first}{@render pictures()}{@render media()}{@render words()}
{:else}{@render words()}{@render pictures()}{@render media()}{/if}

<style>
	.enclosures { display: grid; gap: var(--space-sm); }
	.enclosures figure { margin: 0; }
	.enclosures figcaption { margin-bottom: 4px; color: var(--color-secondary); font-size: var(--text-sm); }
	.enclosures :is(audio, video) { display: block; width: 100%; max-width: 100%; }
	.enclosures video { height: auto; border-radius: var(--radius); }
	.later { min-height: 44px; padding: 0 4px; border: 0; background: none; color: var(--color-accent); font-size: var(--text-sm); font-weight: 700; }
	.images a { display: block; }
	.images img { display: block; max-width: 100%; max-height: 36rem; border-radius: var(--radius); }
	.several { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-sm); }
	.several img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; }
</style>
