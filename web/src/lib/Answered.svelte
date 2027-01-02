<script lang="ts">
	import type { Answered, Start } from './types'
	import Avatar from './Avatar.svelte'
	import Icon from './Icon.svelte'
	import { isWeb, linkText } from './link'
	import { SOURCE_NAMES } from './SourceIcon.svelte'

	// Whom a post answers: what began the conversation, then the post that is answered, and below it stands the answer. The same everywhere.
	// Every word is a stranger's: text only. `you`: the reader's own. `line`: in a conversation, where all that stands above. `address`: as the post's
	// in-reply-to in the page's microformats, with the address that its webmention names. `said`: for who cannot see it, what the card is.
	let { answered, start = null, you = false, line = false, address = null, said = 'In reply to' }: { answered: Answered; start?: Start | null; you?: boolean; line?: boolean; address?: string | null; said?: string } = $props()
	const place = $derived([answered.handle ?? (answered.site && answered.site !== answered.name && `on ${answered.site}`), answered.from === 'mastodon' || answered.from === 'bluesky' ? `on ${SOURCE_NAMES[answered.from]}` : null].filter(Boolean).join(' '))
	// A path here, or an address elsewhere.
	const to = (url: string | null) => (url?.startsWith('/') || isWeb(url) ? url : null)
	const rel = (url: string | null) => (url?.startsWith('/') ? undefined : 'nofollow noopener')
	const author = $derived({ id: '', handle: '', displayName: answered.name, kind: 'remote' as const, logo: answered.picture, person: answered.person ? { name: answered.name, handle: null, site: '', picture: answered.picture, profile: null } : null })
	const cite = $derived(address && !answered.gone ? 'u-in-reply-to h-cite' : undefined)
</script>

{#snippet who()}<span class={cite && 'p-author h-card'}><strong class={cite && 'p-name'}>{you ? 'You' : answered.name}</strong></span>{#if place && !you}{' '}<span class="place">{place}</span>{/if}{/snippet}

{#if start && !line}
	<p class="began">In the conversation of <a href={to(start.url)} rel={rel(start.url)}><strong>{start.name}</strong>{#if start.text}: {start.text}{/if}</a></p>
{/if}
{#if line}
	<p class={['line', cite]}>
		<Icon name="reply" />{#if answered.gone}<span>replied to a post that is no longer here</span>{:else}<span>replied to {#if to(answered.url)}<a href={to(answered.url)} rel={rel(answered.url)}>{@render who()}</a>{:else}{@render who()}{/if}</span>{/if}
		{#if cite}<a class="u-url" href={address} hidden>{address}</a>{#if answered.text}<data class="p-content" value={answered.text} hidden></data>{/if}{/if}
	</p>
{:else if answered.gone}
	<p class="gone">In reply to a post that is no longer here</p>
{:else}
	<div class={['answered', cite]}>
		<Avatar {author} />
		<div>
			<p><span class="visually-hidden">{said}{' '}</span>{@render who()}</p>
			{#if to(answered.url)}<a class={['text', cite && answered.text && 'p-content']} href={to(answered.url)} rel={rel(answered.url)}>{answered.text || (answered.url?.startsWith('/') ? 'a post without text' : linkText(answered.url ?? ''))}</a>{:else if answered.text}<span class="text">{answered.text}</span>{/if}
			{#if cite}<a class="u-url" href={address} hidden>{address}</a>{/if}
		</div>
	</div>
{/if}

<style>
	p { margin: 0; }
	.began, .line, .gone, .place { color: var(--color-secondary); font-size: var(--text-sm); }
	.began { margin-top: 6px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
	.began a, .line a { color: inherit; }
	.line { display: flex; gap: 6px; align-items: baseline; overflow-wrap: anywhere; }
	.line :global(.icon) { flex: none; align-self: center; width: 15px; height: 15px; }
	.line a { padding-block: 6px; }
	.gone { font-style: italic; }
	.answered { position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 10px; padding: 10px 14px; border-radius: var(--radius); background: var(--color-surface); font-size: var(--text-sm); line-height: 1.4; overflow-wrap: anywhere; }
	:global(:is(.cards, .rich)) .answered { background: var(--color-background); }
	.answered :global(.avatar) { width: 28px; height: 28px; font-size: var(--text-xs); }
	.text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; color: var(--color-foreground); text-decoration: none; }
	/* All of the card leads there. */
	a.text::after { content: ''; position: absolute; inset: 0; }
	.answered:hover a.text { color: var(--color-accent); }
</style>
