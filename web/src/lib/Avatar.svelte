<script lang="ts">
	import type { TimelineEntry } from './types'
	import { broken } from './broken'
	import SourceIcon, { type Source } from './SourceIcon.svelte'

	// Round for a person, square for a feed; the letter of the name until there is a picture.
	// `site` is the origin of the site a member's picture is on, when it is not this one.
	// `mf`: it is the author's picture in the page's microformats.
	// `source`: where the person is who is no member here, as a small icon on the picture.
	let { author, site = '', mf = false, source }: { author: TimelineEntry['author']; site?: string; mf?: boolean; source?: Source } = $props()
	const feed = $derived(author.kind === 'remote' && !author.person)
	const initial = $derived((Array.from(author.displayName.trim())[0] ?? '?').toUpperCase())
	const hue = $derived(Array.from(author.displayName).reduce((n, c) => (n * 31 + (c.codePointAt(0) ?? 0)) % 997, 7) * 47 % 360)
	const far = $derived(author.person?.picture ?? author.logo)
	const src = $derived(author.avatar ? `${site}/u/${encodeURIComponent(author.handle)}/avatar.jpg?v=${encodeURIComponent(author.avatar)}` : far && /^(https:\/\/|\/u\/)/.test(far) ? far : null)
	let failed = $state<string | null>(null)
</script>

{#snippet picture()}
{#if src && src !== failed}
	<img {src} alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer" class={['avatar', feed && 'square', mf && 'u-photo']} {@attach broken(() => (failed = src))} />
{:else}
	<span class={['avatar', feed && 'square']} style="--hue:{hue}" aria-hidden="true">{initial}</span>
{/if}
{/snippet}
{#if source}<span class="at-source">{@render picture()}<SourceIcon {source} /></span>{:else}{@render picture()}{/if}

<style>
	.at-source { position: relative; display: inline-grid; flex: none; }
	.at-source > :global(.source) { position: absolute; right: -5px; bottom: -4px; }
</style>
