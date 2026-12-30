<script lang="ts">
	import { isWeb } from './link'
	import { NETWORK_NAMES } from './networks.ts'
	import type { TimelineEntry } from './types'

	// What a post answers elsewhere. Of a reply to a post that is here: only the answer on another network it is meant for.
	let { post }: { post: Pick<TimelineEntry, 'inReplyTo' | 'answersThere' | 'inReplyToPostId' | 'replyContextAuthor' | 'replyContextSnippet'> } = $props()
	const url = $derived(post.inReplyTo?.startsWith('http') ? post.inReplyTo : null)
</script>
{#if post.answersThere}
	{@const { name, network, url: there } = post.answersThere}
	<span class="reply-context">Answering {#if isWeb(there)}<a href={there} rel="nofollow noopener">{name}</a>{:else}{name}{/if} on {NETWORK_NAMES[network]}</span>
{:else if !post.inReplyToPostId && post.replyContextAuthor}
	<span class="reply-context">In reply to {post.replyContextAuthor}{#if post.replyContextSnippet}: “{post.replyContextSnippet}”{/if}{#if url} <a class="reply-context" href={url} rel="noreferrer" aria-label={`Open ${post.replyContextAuthor}'s post`}>↗</a>{/if}</span>
{:else if !post.inReplyToPostId && url}
	<a class="source" href={url} rel="noreferrer">in reply to ↗</a>
{/if}
