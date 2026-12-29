<script lang="ts">
	import type { ThreadResponses } from './types'
	import { isWeb } from './link'

	// Likes, reposts, bookmarks and mentions from other sites, one line for each kind.
	let { responses, postId }: { responses?: ThreadResponses; postId: string } = $props()
	const lines = $derived(responses?.lines.filter((l) => l.postId === postId) ?? [])
</script>

{#if lines.length > 0}
	<div class="reply-context">
		{#each lines as { kind, count, senders }}
			<p>
				{count} {kind}{count === 1 ? '' : 's'} · {#each senders as { name, url }, i}{i ? ', ' : ''}{#if isWeb(url)}<a href={url} rel="nofollow noopener">{name}</a>{:else}{name}{/if}{/each}{count > senders.length ? ` and ${count - senders.length} more` : ''}
			</p>
		{/each}
	</div>
{/if}
