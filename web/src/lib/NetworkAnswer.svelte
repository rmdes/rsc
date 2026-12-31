<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { View } from './views'
	import AnswerText from './AnswerText.svelte'
	import Byline from './Byline.svelte'
	import Icon from './Icon.svelte'
	import PostFrame from './PostFrame.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import { isWeb } from './link'
	import { NETWORK_NAMES, accountName, type ThereAnswer } from './networks.ts'

	// An answer on another network to a copy of a post. `more`: more to do with it.
	// The letter, never a picture of the person: that would tell the network who reads here.
	let { answer, postId, level = 0, parent = null, view = 'full', why = null, written, more }: { answer: ThereAnswer; postId: string; level?: number; parent?: ThereAnswer | null; view?: View; why?: { text: string; isNew: boolean } | null; written?: Snippet; more?: Snippet } = $props()
	const on = $derived(`on ${NETWORK_NAMES[answer.network]}`)
	const author = $derived({ id: '', handle: '', displayName: answer.name, kind: 'remote' as const, person: { name: answer.name, handle: null, site: '', picture: null, profile: answer.profile } })
	const cards = $derived(view === 'cards' || view === 'rich')
</script>

{#snippet byline()}
	{#if parent}<span class="visually-hidden">answers {parent.name}</span>{/if}
	<Byline {author} place="{accountName(answer.handle)} {on}">
		{#if isWeb(answer.url)}
			<a class="permalink" href={answer.url} rel="nofollow noopener"><RelativeTime datetime={answer.publishedAt} /><span class="visually-hidden"> {on}</span></a>
		{:else}
			<RelativeTime datetime={answer.publishedAt} />
		{/if}
	</Byline>
{/snippet}
{#snippet body()}
	{@render written?.()}
	{#if !cards}<AnswerText text={answer.text} name={answer.name} />{/if}
{/snippet}
{#snippet actions()}
	<div class="actions">
		<a href="/post/{encodeURIComponent(postId)}?answer={encodeURIComponent(answer.key)}#reply" aria-label="Reply to {answer.name}"><Icon name="reply" />Reply</a>
		{@render more?.()}
	</div>
{/snippet}

<PostFrame {view} {author} datetime={answer.publishedAt} {why} words={answer.text ? [{ text: answer.text }] : []} {byline} {body} {actions} class={level > 0 ? ['under', `level-${Math.min(level, 4)}`] : undefined} />
