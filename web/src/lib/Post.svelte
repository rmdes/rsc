<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ClassValue } from 'svelte/elements'
	import type { TimelineEntry } from './types'
	import { isWeb } from './link'
	import { answeredPage, replyTarget } from './wedge'
	import Avatar from './Avatar.svelte'
	import CopiesLine from './CopiesLine.svelte'
	import EditedMarker from './EditedMarker.svelte'
	import FeedIcon from './FeedIcon.svelte'
	import LinkCard from './LinkCard.svelte'
	import PageCard from './PageCard.svelte'
	import PersonName from './PersonName.svelte'
	import PostBody from './PostBody.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import RemovePost from './RemovePost.svelte'
	import ReplyContext from './ReplyContext.svelte'
	import ReplyToggle from './ReplyToggle.svelte'
	import ReplyTree from './ReplyTree.svelte'

	// One post, wherever it stands. `at`: in a list; the first of a conversation; below another
	// post; on the page of its author or feed, which names them above. `mf`: whether other sites read it as
	// a post of this page ('entry'), as a comment on it ('cite'), or not at all.
	let {
		post,
		at = 'river',
		mf = null,
		here = false,
		me = null,
		remove = null,
		removable = false,
		reply,
		context = true,
		replies = null,
		head,
		written,
		notes,
		more,
		children,
		class: cls
	}: {
		post: TimelineEntry
		at?: 'river' | 'page' | 'reply' | 'own'
		mf?: 'entry' | 'cite' | null
		here?: boolean // the post that was asked for
		me?: { user: { id: string }; isAdmin?: boolean } | null
		remove?: string | null // the action of a page that can remove posts
		removable?: boolean // its link card, see LinkCard.svelte
		reply?: boolean // left out: only where the post begins a conversation nobody has joined
		context?: boolean // what it answers elsewhere
		replies?: { count: number; expanded: boolean; busy: boolean; toggle: () => void; thread?: TimelineEntry[] } | null
		head?: Snippet
		written?: Snippet
		notes?: Snippet
		more?: Snippet
		children?: Snippet
		class?: ClassValue
	} = $props()

	const remote = $derived(post.source === 'remote')
	const host = $derived(URL.parse(post.url ?? '')?.hostname)
	const id = $derived(`${at === 'reply' ? 'rt-' : ''}by-${post.id}`)
	const answers = $derived(mf === 'entry' ? replyTarget(post) : null)
	const page = $derived(answeredPage(post))
	// In a list another site's post keeps its own address, which is the link to it below.
	const ours = $derived(mf !== null && !(at === 'river' && remote))
	const mine = $derived(post.source === 'local' && me?.user.id === post.author.id)
	const canReply = $derived(reply ?? !(post.replyCount || post.threadRootId || post.inReplyToPostId))
</script>

{#snippet name()}
	<Avatar author={post.author} />
	<strong class={mf ? 'p-name' : undefined}>{post.author.displayName}</strong>
	{#if post.publisherId}
		<!-- Of another site: /p. /u is for members only. -->
		<a class={['handle', mf && 'u-url']} {id} href="/p/{encodeURIComponent(post.publisherId)}">{post.author.displayName}</a>
	{:else if post.author.handle}
		<PersonName class={['handle', mf && 'u-url']} {id} handle={post.author.handle} />
	{/if}
{/snippet}
{#snippet when()}
	<a class={['permalink', ours && 'u-url']} id={at === 'own' ? id : undefined} href="/post/{post.id}"><RelativeTime datetime={post.publishedAt} published={mf !== null} /></a>
	<EditedMarker {post} mf={mf === 'entry'} />
{/snippet}

<li class={['post', mf === 'entry' && 'h-entry', mf === 'cite' && 'u-comment h-cite', remote && 'remote', here && 'highlight', cls]}>
	{@render head?.()}
	{#if at === 'river'}
		<div class="byline">
			<span class="kind">{post.source}</span>
			{#if remote && host}<span class="source-host">{host}</span>{/if}
			{@render when()}
			<FeedIcon author={post.author} />
		</div>
		<div class={['byline-name', mf && 'p-author h-card']}>{@render name()}</div>
	{:else if at === 'own'}
		<div class="byline">
			<Avatar author={post.author} />
			<!-- The page names the author once, above; readers want it on every post. -->
			{#if mf}<a class="p-author h-card" href="/u/{post.author.handle}" hidden>{post.author.displayName}</a>{/if}
			{@render when()}
		</div>
	{:else}
		<div class="byline">
			<span class={['byline-author', mf && 'p-author h-card']}>{@render name()}</span>
			{#if at === 'page'}<span class="kind">{post.source}</span>{/if}
			{@render when()}
			{#if here}<span class="here">You are here</span>{/if}
		</div>
	{/if}
	{@render written?.()}
	{#if post.title}<svelte:element this={at === 'reply' ? 'h3' : 'h2'} class={['title', mf === 'entry' && 'p-name']}>{post.title}</svelte:element>{/if}
	{#if page}<PageCard url={page} card={post.pageCard} mf={mf === 'entry'} />{:else if answers}<a class="u-in-reply-to" href={answers} hidden>in reply to</a>{/if}
	<PostBody {post} mf={mf !== null} />
	<LinkCard {post} {removable} />
	<CopiesLine {post} mf={mf !== null} />
	{@render notes?.()}
	<div class="actions">
		{#if replies}
			<ReplyToggle count={replies.count} href="/post/{post.id}" expanded={replies.expanded} busy={replies.busy} aria-describedby={id} onactivate={replies.toggle} />
		{/if}
		{@render more?.()}
		{#if canReply}<a class="source" href="/post/{post.id}">Reply</a>{/if}
		{#if context}<ReplyContext {post} />{/if}
		{#if remote && isWeb(post.url)}<a class={['source', at === 'river' && mf && 'u-url']} href={post.url} rel="noreferrer">{host ?? 'source'}</a>{/if}
		{#if mine}<a class="edit" href="/post/{post.id}/edit">Edit</a>{/if}
		{#if remove}<RemovePost {post} {me} action={remove} />{/if}
	</div>
	{#if replies?.thread}<ReplyTree thread={replies.thread} parentId={post.id} />{/if}
	{@render children?.()}
</li>
