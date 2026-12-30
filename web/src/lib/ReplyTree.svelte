<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ThreadResponses, TimelineEntry } from './types'
	import { childrenOf, replyTarget } from './wedge'
	import PersonName from './PersonName.svelte'
	import LinkCard from './LinkCard.svelte'
	import CopiesLine from './CopiesLine.svelte'
	import PostBody from './PostBody.svelte'
	import ReplyContext from './ReplyContext.svelte'
	import Avatar from './Avatar.svelte'
	import ReplyTree from './ReplyTree.svelte'
	import ResponseLines from './ResponseLines.svelte'
	import ResponseReply from './ResponseReply.svelte'
	import ReplyToggle from './ReplyToggle.svelte'
	import EditedMarker from './EditedMarker.svelte'
	import ThreadPlaceholder from './ThreadPlaceholder.svelte'
	import RelativeTime from './RelativeTime.svelte'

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
		{@const mf = viewed || below}
		{@const answers = viewed ? replyTarget(reply) : null}
		<li class={['post', viewed ? 'h-entry' : below && 'u-comment h-cite']} class:remote={reply.source === 'remote'} class:highlight={viewed}>
			<div class="byline">
				<span class={['byline-author', mf && 'p-author h-card']}>
					<Avatar author={reply.author} />
					<strong class:p-name={mf}>{reply.author.displayName}</strong>
					{#if reply.publisherId}
						<!-- v2 remote publisher: /p, not /u (which stays local-account only) -->
						<a class="handle" class:u-url={mf} id="rt-by-{reply.id}" href="/p/{encodeURIComponent(reply.publisherId)}">{reply.author.displayName}</a>
					{:else if reply.author.handle}
						<PersonName class={['handle', mf && 'u-url']} id="rt-by-{reply.id}" handle={reply.author.handle} />
					{/if}
				</span>
				<a class="permalink" class:u-url={mf} href="/post/{reply.id}"><RelativeTime datetime={reply.publishedAt} published={mf} /></a>
				<EditedMarker post={reply} mf={viewed} />
				{#if viewed}<span class="here">You are here</span>{/if}
			</div>
			{#if reply.title}<h3 class="title" class:p-name={viewed}>{reply.title}</h3>{/if}
			{#if answers}<a class="u-in-reply-to" href={answers} hidden>in reply to</a>{/if}
			<ReplyContext post={reply} />
			<PostBody post={reply} {mf} />
			<LinkCard post={reply} removable={viewed} />
			<CopiesLine post={reply} {mf} />
			{#if viewed}{@render own?.()}{/if}
			{#if hangingFrom(reply.id) > 0}
				<ReplyToggle
					count={hangingFrom(reply.id)}
					href="/post/{reply.id}"
					expanded={isOpen(reply.id)}
					busy={false}
					aria-describedby="rt-by-{reply.id}"
					onactivate={() => (open[reply.id] = !isOpen(reply.id))}
				/>
			{/if}
			<a class="source" href="/post/{reply.id}">Reply</a>
			{#if reply.source === 'remote' && reply.url}<a class="source" href={reply.url} rel="noreferrer">source</a>{/if}
			<ResponseLines {responses} postId={reply.id} />
			{#if isOpen(reply.id)}
				<ReplyTree {thread} {responses} parentId={reply.id} {openAll} {highlightId} below={mf} {own} />
			{/if}
		</li>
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
