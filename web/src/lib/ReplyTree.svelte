<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ThreadResponses, TimelineEntry } from './types'
	import { childrenOf } from './wedge'
	import Post from './Post.svelte'
	import ReplyTree from './ReplyTree.svelte'
	import ResponseLines from './ResponseLines.svelte'
	import ResponseReply from './ResponseReply.svelte'
	import ThreadPlaceholder from './ThreadPlaceholder.svelte'

	let {
		thread,
		responses,
		parentId,
		openAll = false,
		highlightId = null,
		below = false,
		own
	}: {
		thread: TimelineEntry[]
		responses?: ThreadResponses // conversation page: what other sites answered
		parentId: string
		openAll?: boolean // conversation page: the whole tree starts unfolded
		highlightId?: string | null
		// Under the highlighted post: its comments, in the page's microformats. Only the
		// highlighted post and what is under it carry any.
		below?: boolean
		own?: Snippet // for its author, under the highlighted post
	} = $props()
	let open = $state<Record<string, boolean>>({})
	const isOpen = (id: string) => open[id] ?? openAll
	const kids = $derived(childrenOf(thread, parentId))
	const responsesTo = (id: string) => responses?.replies.filter((r) => r.postId === id) ?? []
	// What unfolding a reply shows, from here and from elsewhere.
	const hangingFrom = (id: string) => childrenOf(thread, id).length + responsesTo(id).length
</script>

<ul class="replies">
	{#each kids as reply (reply.id)}
		{#if reply.placeholder}
			<!-- D11: an unavailable ancestor — a neutral marker, then its subtree -->
			<li class="post placeholder">
				<ThreadPlaceholder />
				<ReplyTree {thread} {responses} parentId={reply.id} {openAll} {highlightId} {below} {own} />
			</li>
		{:else}
		{@const viewed = reply.id === highlightId}
		{@const hanging = hangingFrom(reply.id)}
		<Post
			post={reply}
			at="reply"
			mf={viewed ? 'entry' : below ? 'cite' : null}
			here={viewed}
			removable={viewed}
			reply
			notes={viewed ? own : undefined}
			replies={hanging ? { count: hanging, expanded: isOpen(reply.id), busy: false, toggle: () => (open[reply.id] = !isOpen(reply.id)) } : null}
		>
			<ResponseLines {responses} postId={reply.id} />
			{#if isOpen(reply.id)}
				<ReplyTree {thread} {responses} parentId={reply.id} {openAll} {highlightId} below={viewed || below} {own} />
			{/if}
		</Post>
		{/if}
	{/each}
	{#each responsesTo(parentId) as response (response.id)}
		<ResponseReply {response} mf={below}>
			{#if childrenOf(thread, response.id).length > 0}
				<ReplyTree {thread} {responses} parentId={response.id} {openAll} {highlightId} {below} {own} />
			{/if}
		</ResponseReply>
	{/each}
</ul>
