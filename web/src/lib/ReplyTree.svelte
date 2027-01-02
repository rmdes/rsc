<script lang="ts">
	import type { Snippet } from 'svelte'
	import { page } from '$app/state'
	import type { ThreadReply, ThreadResponses, TimelineEntry } from './types'
	import type { ThereAnswer } from './networks.ts'
	import { childrenOf } from './wedge'
	import Post from './Post.svelte'
	import ReplyTree from './ReplyTree.svelte'
	import AnswerActions from './AnswerActions.svelte'
	import FarActions from './FarActions.svelte'
	import NetworkAnswer from './NetworkAnswer.svelte'
	import ResponseReply from './ResponseReply.svelte'
	import ThreadPlaceholder from './ThreadPlaceholder.svelte'

	let {
		thread,
		responses,
		there,
		parentId,
		openAll = false,
		highlightId = null,
		below = false,
		own,
		rows
	}: {
		thread: TimelineEntry[]
		responses?: ThreadResponses // conversation page: what other sites answered
		// Conversation page: what was answered on other networks to the copies of its posts. Without microformats: another site would take them
		// for its answers. `moderates`: who may remove things.
		there?: { answers: ThereAnswer[]; moderates: (postId: string) => 'member' | 'admin' | null }
		parentId: string
		openAll?: boolean // conversation page: the whole tree starts unfolded
		highlightId?: string | null
		// Under the highlighted post: its comments, in the page's microformats. Only the
		// highlighted post and what is under it carry any.
		below?: boolean
		own?: Snippet // for its author, under the highlighted post
		rows?: Snippet // who liked it and so on, under the highlighted post
	} = $props()
	const admin = $derived(!!page.data?.me?.isAdmin)
	let open = $state<Record<string, boolean>>({})
	const isOpen = (id: string) => open[id] ?? openAll
	const responsesTo = (id: string) => responses?.replies.filter((r) => r.postId === id) ?? []
	// What answers an answer that is not shown stands below the post whose copy was answered.
	const keys = $derived(new Set([...(there?.answers.map((a) => a.key) ?? []), ...thread.map((p) => p.id)]))
	const answersTo = (id: string) => there?.answers.filter((a) => (a.parentKey !== null && keys.has(a.parentKey) ? a.parentKey === id : a.postId === id)) ?? []
	type Kid = { id: string; at: string } & ({ reply: TimelineEntry } | { response: ThreadReply } | { answer: ThereAnswer })
	// What answers it, from here and from elsewhere, in order of time.
	const kidsOf = (id: string): Kid[] => {
		const here = childrenOf(thread, id).map((reply): Kid => ({ id: reply.id, at: reply.publishedAt, reply }))
		const elsewhere = [...responsesTo(id).map((r): Kid => ({ id: r.id, at: r.publishedAt, response: r })), ...answersTo(id).map((a): Kid => ({ id: a.key, at: a.publishedAt, answer: a }))]
		return responses ? [...here, ...elsewhere].sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)) : here
	}
	const kids = $derived(kidsOf(parentId))
</script>

{#snippet under(id: string)}{#if kidsOf(id).length}<ReplyTree {thread} {responses} {there} parentId={id} {openAll} {highlightId} {below} {own} {rows} />{/if}{/snippet}

<ul class="replies">
	{#each kids as kid (kid.id)}
		{#if 'response' in kid}
			{@const far = kid.response.far && admin ? kid.response : null}
			<ResponseReply response={kid.response} mf={below} more={far ? hide : undefined}>{@render under(kid.id)}</ResponseReply>
			{#snippet hide()}{#if far}<FarActions address={far.page} name={far.authorName} action="?/far" />{/if}{/snippet}
		{:else if 'answer' in kid && there}
			{@const who = there.moderates(kid.answer.postId)}
			<NetworkAnswer answer={kid.answer}>
				{#snippet more()}{#if who}<AnswerActions item={kid.answer} verbs={['remove', 'block']} action="?/answer" admin={who === 'admin'} />{/if}{/snippet}
				{@render under(kid.id)}
			</NetworkAnswer>
		{:else if 'reply' in kid}
		{@const reply = kid.reply}
		{#if reply.placeholder}
			<!-- D11: an unavailable ancestor — a neutral marker, then its subtree -->
			<li class="post placeholder">
				<ThreadPlaceholder />
				<ReplyTree {thread} {responses} {there} parentId={reply.id} {openAll} {highlightId} {below} {own} {rows} />
			</li>
		{:else}
		{@const viewed = reply.id === highlightId}
		{@const hanging = kidsOf(reply.id).length}
		<Post
			post={reply}
			at="reply"
			mf={viewed ? 'entry' : below ? 'cite' : null}
			here={viewed}
			removable={viewed}
			notes={viewed ? own : undefined}
			replies={hanging ? { count: hanging, expanded: isOpen(reply.id), busy: false, toggle: () => (open[reply.id] = !isOpen(reply.id)) } : null}
		>
			{#if viewed}{@render rows?.()}{/if}
			{#if isOpen(reply.id)}
				<ReplyTree {thread} {responses} {there} parentId={reply.id} {openAll} {highlightId} below={viewed || below} {own} {rows} />
			{/if}
		</Post>
		{/if}
		{/if}
	{/each}
</ul>
