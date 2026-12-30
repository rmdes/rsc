<script lang="ts">
	import type { TimelineEntry } from './types'

	// What a post answers elsewhere: nothing for a reply to a post that is here.
	let { post }: { post: Pick<TimelineEntry, 'inReplyTo' | 'inReplyToPostId' | 'replyContextAuthor' | 'replyContextSnippet'> } = $props()
	const url = $derived(post.inReplyTo?.startsWith('http') ? post.inReplyTo : null)
</script>
{#if !post.inReplyToPostId && post.replyContextAuthor}
	<span class="reply-context">In reply to {post.replyContextAuthor}{#if post.replyContextSnippet}: “{post.replyContextSnippet}”{/if}{#if url} <a class="reply-context" href={url} rel="noreferrer" aria-label={`Open ${post.replyContextAuthor}'s post`}>↗</a>{/if}</span>
{:else if !post.inReplyToPostId && url}
	<a class="source" href={url} rel="noreferrer">in reply to ↗</a>
{/if}
