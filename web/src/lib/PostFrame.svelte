<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ClassValue } from 'svelte/elements'
	import type { TimelineEntry } from './types'
	import type { View } from './views'
	import { broken } from './broken'
	import Avatar from './Avatar.svelte'
	import RelativeTime from './RelativeTime.svelte'

	// How a post stands in each view (lib/views.ts), whoever it is from. `body` is all of the post in every
	// view, since other sites read the page; the cards keep it out of sight and show `words`.
	let {
		view = 'full',
		author,
		datetime,
		why = null,
		words,
		href = null,
		picture = null,
		line,
		byline,
		title,
		body,
		actions,
		children,
		class: cls
	}: {
		view?: View
		author: TimelineEntry['author']
		datetime: string
		why?: { text: string; isNew: boolean } | null // in For you: why it is there
		words: string
		href?: string | null // the page of the post
		picture?: string | null
		line?: Snippet // in the list, for a post with a title
		byline?: Snippet
		title?: Snippet
		body: Snippet
		actions: Snippet
		children?: Snippet
		class?: ClassValue
	} = $props()

	const cards = $derived(view === 'cards' || view === 'rich')
	const feed = $derived(author.kind === 'remote' && !author.person)
	let failed = $state<string | null>(null)
	const shown = $derived(picture === failed ? null : picture)
</script>

{#snippet reason()}
	{#if why}<p class="why">{#if why.isNew}<span class="new-mark">new</span>{/if}{why.text}</p>{/if}
{/snippet}
{#snippet image(src: string)}<img class="picture" {src} alt="" loading="lazy" referrerpolicy="no-referrer" {@attach broken(() => (failed = src))} />{/snippet}

<li class={['post', feed ? 'feed' : 'person', cls]}>
	{#if view === 'list'}
		<details>
			<summary class="row">
				<Avatar {author} />
				<span class="name">{author.displayName}</span>
				<span class={['line', line && 'headline']}>{#if why?.isNew}<span class="new-mark">new</span>{' '}{/if}{#if line}{@render line()}{:else}{words || why?.text}{/if}</span>
				<RelativeTime {datetime} />
			</summary>
			<div class="open">
				{@render reason()}
				{@render byline?.()}
				{@render body()}
				<div class="actions">{@render actions()}</div>
				{@render children?.()}
			</div>
		</details>
	{:else if cards}
		{#if view === 'rich' && shown}{@render image(shown)}{/if}
		<div class="in">
			{@render reason()}
			{@render byline?.()}
			<div class="side">
				<div class="said">
					{@render title?.()}
					<!-- The time leads there too, so the keyboard stops only once. -->
					{#if words}<svelte:element this={href ? 'a' : 'p'} class={['excerpt', view === 'rich' && !shown && !title && 'loud']} href={href ?? undefined} tabindex={href ? -1 : undefined}>{words}</svelte:element>{/if}
				</div>
				{#if view === 'cards' && shown}{@render image(shown)}{/if}
			</div>
			{@render body()}
		</div>
		<div class="actions">{@render actions()}</div>
		{@render children?.()}
	{:else}
		{@render reason()}
		{@render byline?.()}
		{@render title?.()}
		{@render body()}
		<div class="actions">{@render actions()}</div>
		{@render children?.()}
	{/if}
</li>

<style>
	.why { display: flex; align-items: center; gap: var(--space-sm); color: var(--color-secondary); font-size: var(--text-sm); }
</style>
