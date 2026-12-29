<script lang="ts">
	import type { TimelineEntry } from './types'

	// A member's picture when there is one, else the initial (rss.chat's populateAvatar
	// fallback). Remote authors have none.
	// `site` is the origin of the site a picture is on, when it is not this one.
	let { author, site = '' }: { author: TimelineEntry['author']; site?: string } = $props()
	const initial = $derived((Array.from(author.displayName.trim())[0] ?? '?').toUpperCase())
</script>

{#if author.avatar}
	<img src="{site}/u/{encodeURIComponent(author.handle)}/avatar.jpg?v={encodeURIComponent(author.avatar)}" alt="" width="28" height="28" loading="lazy" class="avatar grayscale" />
{:else}
	<span class="avatar" aria-hidden="true">{initial}</span>
{/if}
