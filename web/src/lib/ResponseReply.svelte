<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ThreadReply } from './types'
	import type { View } from './views'
	import { excerpt, firstPicture } from './excerpt'
	import { isWeb } from './link'
	import Byline from './Byline.svelte'
	import Icon from './Icon.svelte'
	import PostBody from './PostBody.svelte'
	import PostFrame from './PostFrame.svelte'
	import RelativeTime from './RelativeTime.svelte'

	// A reply from another site, by webmention. It has no page here: the time leads to the original.
	// `mf`: inside the page's main entry, so in its microformats. `children`: its answers.
	// `answerable`: a mention has no Reply.
	let { response, mf = false, answerable = true, view = 'full', why = null, written, children }: { response: ThreadReply; mf?: boolean; answerable?: boolean; view?: View; why?: { text: string; isNew: boolean } | null; written?: Snippet; children?: Snippet } = $props()
	// The letter, never a picture from the sender's site.
	const person = $derived({ name: response.authorName, handle: null, site: response.site, picture: null, profile: response.authorUrl })
	const author = $derived({ id: '', handle: '', displayName: response.authorName, kind: 'remote' as const, person })
	const original = $derived(isWeb(response.page) ? response.page : null)
	let broken = $state<string | null>(null)
	const cards = $derived(view === 'cards' || view === 'rich')
	const picture = $derived.by(() => {
		const first = cards ? firstPicture(response) : null
		return first === broken ? null : first
	})
</script>

{#snippet byline()}
	<Byline {author} {mf}>
		{#if original}
			<a class={['permalink', mf && 'u-url']} href={original} rel="nofollow noopener"><RelativeTime datetime={response.publishedAt} published={mf} /></a>
		{:else}
			<RelativeTime datetime={response.publishedAt} published={mf} />
		{/if}
	</Byline>
{/snippet}
{#snippet body()}
	{@render written?.()}
	<PostBody post={response} {mf} brief={cards} cut={view === 'short' ? original : null} />
{/snippet}
{#snippet actions()}
	<div class="actions">
		{#if answerable}<a href="/post/{response.postId}?to={encodeURIComponent(response.id)}#reply"><Icon name="reply" />Reply</a>{/if}
	</div>
{/snippet}

<PostFrame
	{view}
	{author}
	datetime={response.publishedAt}
	{why}
	words={cards || view === 'list' ? excerpt(response) : ''}
	{picture}
	gone={(src) => (broken = src)}
	{byline}
	{body}
	{actions}
	{children}
	class={mf ? 'u-comment h-cite' : undefined}
/>
