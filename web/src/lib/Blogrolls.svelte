<script lang="ts">
	import { opmlPath } from './channels'

	// The channels a member shows, for programs that look for such lists (https://indieweb.org/blogroll).
	let { handle, channels = [] }: { handle: string; channels?: { name: string; opml: string }[] } = $props()
</script>

<svelte:head>
	{#each channels as c (c.opml)}<link rel="blogroll" type="text/xml" title={c.name} href={opmlPath(handle, c.opml)} />{/each}
</svelte:head>
