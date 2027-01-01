<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ClassValue } from 'svelte/elements'
	import type { TimelineEntry } from './types'
	import type { Piece } from './excerpt'
	import type { View } from './views'
	import { broken } from './broken'
	import Avatar from './Avatar.svelte'
	import TagMenu from './TagMenu.svelte'
	import { tagPath } from '@rsc/render/src/hashtags.ts'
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
		unread = false,
		unfolded,
		gone,
		line,
		byline,
		title,
		body,
		actions,
		children,
		tagged,
		class: cls
	}: {
		view?: View
		author: TimelineEntry['author']
		datetime: string
		why?: { text: string; isNew: boolean; tag?: string } | null // why it is there: in For you, and by a followed tag
		words: Piece[] // in the cards with their links, in the list as one text
		href?: string | null // the page of the post
		picture?: string | null
		unread?: boolean
		unfolded?: () => void // in the list
		gone?: (src: string) => void // the picture did not load
		line?: Snippet // in the list, instead of the first words
		byline?: Snippet
		title?: Snippet
		body: Snippet
		actions: Snippet
		children?: Snippet
		tagged?: { name: string; query: string } | null // whose posts a tag in it can lead to
		class?: ClassValue
	} = $props()
	let li = $state<HTMLElement>()

	const cards = $derived(view === 'cards' || view === 'rich')
	const feed = $derived(author.kind === 'remote' && !author.person)
</script>

{#snippet reason()}
	{#if why}<p class="why">{#if why.isNew}<span class="new-mark">new</span>{/if}{why.text}{#if why.tag}{' '}<a href={tagPath(why.tag)}>#{why.tag}</a>{/if}</p>{/if}
{/snippet}
<!-- A new element for each address, or what the last one reports late is taken for this one's. -->
{#snippet image(src: string)}{#key src}<img class="picture" {src} alt="" loading="lazy" referrerpolicy="no-referrer" {@attach broken(() => gone?.(src))} />{/key}{/snippet}

<li class={['post', feed ? 'feed' : 'person', cls]} bind:this={li}>
	{#if li && tagged}<TagMenu at={li} whose={tagged} />{/if}
	{#if view === 'list'}
		<details ontoggle={(e) => e.currentTarget.open && unfolded?.()}>
			<summary class="row">
				<Avatar {author} />
				<span class="name">{#if unread}<span class="dot"><span class="visually-hidden">unread</span></span>{/if}{author.displayName}</span>
				<span class="line">{#if why?.isNew}<span class="new-mark">new</span>{' '}{/if}{#if line}{@render line()}{:else}{words.map((w) => w.text).join('') || why?.text}{/if}</span>
				<RelativeTime {datetime} />
			</summary>
			<div class="open">
				{@render reason()}
				{@render byline?.()}
				{@render body()}
				{@render actions()}
				{@render children?.()}
			</div>
		</details>
	{:else if cards}
		{#if view === 'rich' && picture}{@render image(picture)}{/if}
		<div class="in">
			{@render reason()}
			{@render byline?.()}
			{#if title || words.length || (view === 'cards' && picture)}
				<div class="side">
					<div class="said">
						{@render title?.()}
						<!-- The words lead to the post, the links in them where they lead. The time leads to the post too, so the
						     keyboard stops only at the links. Nothing is loaded for pointing at one: a stranger chose it. -->
						{#if words.length}<p class={['excerpt', view === 'rich' && !picture && !title && 'loud']}>{#each words as w, i (i)}{#if w.href}<a href={w.href} rel={w.tag ? 'tag' : 'noreferrer'} data-sveltekit-preload-data="off">{w.text}</a>{:else if href}<a class="whole" {href} tabindex="-1">{w.text}</a>{:else}{w.text}{/if}{/each}</p>{/if}
					</div>
					{#if view === 'cards' && picture}{@render image(picture)}{/if}
				</div>
			{/if}
			{@render body()}
		</div>
		{@render actions()}
		{@render children?.()}
	{:else}
		{@render reason()}
		{@render byline?.()}
		{@render title?.()}
		{@render body()}
		{@render actions()}
		{@render children?.()}
	{/if}
</li>

<style>
	.why :global(.new-mark) { flex: none; }
	.why a { color: inherit; }
	.why { display: flex; align-items: center; gap: var(--space-sm); color: var(--color-secondary); font-size: var(--text-sm); }
</style>
