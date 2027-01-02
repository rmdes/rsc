<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ThreadReply } from './types'
	import type { View } from './views'
	import { firstPicture, pieces } from './excerpt'
	import { isWeb } from './link'
	import Byline from './Byline.svelte'
	import Icon from './Icon.svelte'
	import KindLine from './KindLine.svelte'
	import { ANSWERS } from './events'
	import { handleThere } from '@rsc/render/src/handle-there.ts'
	import { NETWORK_NAMES } from './networks.ts'
	import PostBody from './PostBody.svelte'
	import PostFrame from './PostFrame.svelte'
	import RelativeTime from './RelativeTime.svelte'

	// A reply from another site, by webmention. It has no page here: the time leads to the original.
	// `mf`: inside the page's main entry, so in its microformats. `children`: its answers.
	// `answerable`: a mention has no Reply. `more`: more to do with it.
	let { response, mf = false, answerable = true, view = 'full', why = null, written, more, children }: { response: ThreadReply; mf?: boolean; answerable?: boolean; view?: View; why?: { text: string; isNew: boolean } | null; written?: Snippet; more?: Snippet; children?: Snippet } = $props()
	// A bridge only carries it: then it is from that network.
	const place = $derived(response.network ? [response.handle ?? handleThere(response.authorUrl), `on ${NETWORK_NAMES[response.network]}`].filter(Boolean).join(' ') : undefined)
	const person = $derived({ name: response.authorName, handle: null, site: response.site, picture: response.picture, profile: response.authorUrl })
	const author = $derived({ id: '', handle: '', displayName: response.authorName, kind: 'remote' as const, person })
	const goes = $derived(ANSWERS.find((a) => a.is === response.answer))
	const original = $derived(isWeb(response.page) ? response.page : null)
	let broken = $state<string | null>(null)
	const cards = $derived(view === 'cards' || view === 'rich')
	const picture = $derived.by(() => {
		const first = cards ? firstPicture(response) : null
		return first === broken ? null : first
	})
</script>

{#snippet did()}{#if goes}<KindLine said={{ icon: 'rsvp', words: goes.said }} />{/if}{/snippet}
{#snippet byline()}
	<Byline {author} {mf} {place} source={response.network ?? 'web'} did={goes ? did : undefined}>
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
	{#if (answerable && !response.far) || more}
		<div class="actions">
			{#if answerable && !response.far}<a href="/post/{response.postId}?to={encodeURIComponent(response.id)}#reply"><Icon name="reply" />Reply</a>{/if}
			{@render more?.()}
		</div>
	{/if}
{/snippet}

<PostFrame
	{view}
	{author}
	datetime={response.publishedAt}
	{why}
	words={cards || view === 'list' ? pieces(response) : []}
	{picture}
	gone={(src) => (broken = src)}
	{byline}
	{body}
	{actions}
	{children}
	class={mf ? 'u-comment h-cite' : undefined}
/>
