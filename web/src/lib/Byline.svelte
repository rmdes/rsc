<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { Source } from './SourceIcon.svelte'
	import type { TimelineEntry } from './types'
	import { feedSite, isWeb, linkText } from './link'
	import Avatar from './Avatar.svelte'
	import Icon from './Icon.svelte'
	import PersonName from './PersonName.svelte'

	// Who a post is from, and when. A person has a name and an @handle or a site, a feed its name, the sign of a feed and the site it comes from:
	// what a feed says of its own website nobody has checked.
	// `did`: what the post does. `place`: what to say instead of the site. `mf`: as the author in the page's microformats. `id` names the author's link. `source`: see Avatar.
	let { author, publisherId, place, source, mf = false, id, did, children }: { author: TimelineEntry['author']; publisherId?: string; place?: string; source?: Source; mf?: boolean; id?: string; did?: Snippet; children: Snippet } = $props()
	const person = $derived(author.person)
	// A feed or another site's member has a page here; the writer of a webmention has only their own.
	const page = $derived(publisherId ? `/p/${encodeURIComponent(publisherId)}` : isWeb(person?.profile) ? person.profile : null)
	const from = $derived(author.kind === 'remote' && !person && isWeb(author.feedUrl) ? feedSite(author.feedUrl) : null)
</script>

<div class="byline">
	<span class={['who', mf && 'p-author h-card']}>
		<Avatar {author} {mf} {source} />
		<span class="names">
			{#if page}
				<a class={mf ? 'p-name u-url' : undefined} {id} href={page} rel={publisherId ? undefined : 'nofollow noopener'}><strong>{author.displayName}</strong></a>
			{:else}
				<strong class={mf ? 'p-name' : undefined} id={author.handle ? undefined : id}>{author.displayName}</strong>
			{/if}
			{#if author.handle}<PersonName class={['handle', mf && 'u-url']} {id} handle={author.handle} />
			{:else if person}<span class="place">{place ?? `on ${linkText(`https://${person.site}`)}`}</span>
			{:else if from}<span class="place feed-site"><Icon name="feed" /><span class="visually-hidden">Feed of </span>{from}</span>{/if}
			{#if did}<span class="line">{@render did()}</span>{/if}
		</span>
	</span>
	<span class="when">{@render children()}</span>
</div>

<style>
	.line { display: block; }
	.who { display: flex; flex: 1; align-items: center; gap: 10px; min-width: 0; }
</style>
