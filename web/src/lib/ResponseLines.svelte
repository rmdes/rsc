<script lang="ts">
	import { LINE_KINDS, type ThreadResponses } from './types'
	import { isWeb, linkText } from './link'

	// Likes, reposts, bookmarks and mentions from other sites, one line for each kind.
	let { responses, postId }: { responses?: ThreadResponses; postId: string } = $props()
	const NAMED = 5
	const lines = $derived(
		LINE_KINDS.flatMap((kind) => responses?.lines.filter((l) => l.postId === postId && l.kind === kind) ?? [])
			.map((l) => ({ ...l, senders: l.senders.slice(0, NAMED) }))
	)
</script>

{#if lines.length > 0}
	<div class="reply-context">
		{#each lines as { kind, count, senders }}
			<p>
				{count} {kind}{count === 1 ? '' : 's'} · {#each senders as { name, url, site }, i}{i ? ', ' : ''}{#if isWeb(url)}<a href={url} rel="nofollow noopener">{name}</a>{:else}{name}{/if}{site ? ` (from ${linkText(`https://${site}`)})` : ''}{/each}{count > senders.length ? ` and ${count - senders.length} more` : ''}
			</p>
		{/each}
	</div>
{/if}
