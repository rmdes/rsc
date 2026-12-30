<script lang="ts">
	import type { Snippet } from 'svelte'
	import AnswerText from './AnswerText.svelte'
	import Avatar from './Avatar.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import { isWeb } from './link'
	import { NETWORK_NAMES, accountName, type ThereAnswer } from './networks.ts'

	// An answer on another network to a copy of a post. `head`: what stands above it. `children`:
	// more to do with it. The letter, never a picture of the person: that would tell the network who reads here.
	let { answer, postId, level = 0, parent = null, head, children }: { answer: ThereAnswer; postId: string; level?: number; parent?: ThereAnswer | null; head?: Snippet; children?: Snippet } = $props()
	const author = $derived({ id: '', handle: '', displayName: answer.name, kind: 'remote' as const })
	const on = $derived(`on ${NETWORK_NAMES[answer.network]}`)
</script>

<!-- Only so deep, or a phone has no room left for the words. -->
<li class="post remote" style="--level:{Math.min(level, 4)}">
	{@render head?.()}
	<div class="byline">
		<span class="byline-author">
			<Avatar {author} />
			<strong>{#if isWeb(answer.profile)}<a class="who" href={answer.profile} rel="nofollow noopener">{answer.name}</a>{:else}{answer.name}{/if}</strong>
		</span>
		{#if parent}<span class="visually-hidden">answers {parent.name}</span>{/if}
		<span class="source-host"><span class="handle">{accountName(answer.handle)}</span> {on}</span>
		{#if isWeb(answer.url)}
			<a class="permalink" href={answer.url} rel="nofollow noopener"><RelativeTime datetime={answer.publishedAt} /><span class="visually-hidden"> {on}</span></a>
		{:else}
			<RelativeTime datetime={answer.publishedAt} />
		{/if}
	</div>
	<AnswerText text={answer.text} name={answer.name} />
	<div class="do">
		<a class="source" href="/post/{encodeURIComponent(postId)}?answer={encodeURIComponent(answer.key)}#reply" aria-label="Reply to {answer.name}">Reply</a>
		{@render children?.()}
	</div>
</li>

<style>
	li { margin-left: calc(var(--level) * var(--space-lg)); }
	.who { color: inherit; padding-block: 16px; }
	.handle { text-transform: none; letter-spacing: normal; overflow-wrap: anywhere; }
	.permalink { padding-block: 16px; }
	.do { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 0 var(--space-lg); margin-top: var(--space-xs); }
	.source { display: inline-flex; align-items: center; min-height: 44px; }
	@media (max-width: 767px) { li { margin-left: calc(var(--level) * var(--space-3)); } }
</style>
