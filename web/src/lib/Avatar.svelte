<script lang="ts">
	import type { TimelineEntry } from './types'
	import { broken } from './broken'

	// Round for a person, square for a feed; the letter of the name until there is a picture.
	// `site` is the origin of the site a member's picture is on, when it is not this one.
	// `mf`: it is the author's picture in the page's microformats.
	let { author, site = '', mf = false }: { author: TimelineEntry['author']; site?: string; mf?: boolean } = $props()
	const feed = $derived(author.kind === 'remote' && !author.person)
	const initial = $derived((Array.from(author.displayName.trim())[0] ?? '?').toUpperCase())
	const hue = $derived(Array.from(author.displayName).reduce((n, c) => (n * 31 + (c.codePointAt(0) ?? 0)) % 997, 7) * 47 % 360)
	const far = $derived(author.person?.picture ?? author.logo)
	const src = $derived(author.avatar ? `${site}/u/${encodeURIComponent(author.handle)}/avatar.jpg?v=${encodeURIComponent(author.avatar)}` : far && /^(https:\/\/|\/u\/)/.test(far) ? far : null)
	let failed = $state<string | null>(null)
</script>

{#if src && src !== failed}
	<img {src} alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer" class={['avatar', feed && 'square', mf && 'u-photo']} {@attach broken(() => (failed = src))} />
{:else}
	<span class={['avatar', feed && 'square']} style="--hue:{hue}" aria-hidden="true">{initial}</span>
{/if}
