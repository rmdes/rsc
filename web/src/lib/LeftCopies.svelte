<script lang="ts">
	import { isWeb, linkText } from './link'
	import { NETWORK_NAMES, type LeftCopy } from './networks.ts'

	// After a post was deleted: its copies that are still there, or may be.
	let { left }: { left: LeftCopy[] | undefined } = $props()
</script>

{#if left?.length}
	<div class="notice" role="status">
		<p>Your post is deleted, but not everywhere:</p>
		<ul>
			{#each left as c (c.network)}
				<li>{NETWORK_NAMES[c.network]}: {#if isWeb(c.url)}<a href={c.url} rel="nofollow noopener">{linkText(c.url)}</a>{:else}perhaps. RSC does not know the address{/if}</li>
			{/each}
		</ul>
		<p>Delete it there yourself, or see <a href="/settings/networks">Settings → Other networks</a>.</p>
	</div>
{/if}

<style>
	p, ul { margin: 0; }
	li { overflow-wrap: anywhere; }
	a { padding-block: 12px; }
</style>
