<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { Channel, Followed } from './channels'
	import type { FeedAnswer, FollowRow, TimelineEntry } from './types'
	import { reasonText } from './feed-reasons'
	import { feedSite, isWeb } from './link'
	import Avatar from './Avatar.svelte'
	import ChannelPicker from './ChannelPicker.svelte'
	import FeedChoices from './FeedChoices.svelte'
	import Icon from './Icon.svelte'

	// `act`: where its forms go, up to the name of the action. `button`: what others can do.
	// Somebody or something a member follows. For its owner with channels (none for a guest) and the way to leave it, for others with `button`.
	let { row, isPerson, own = false, follow, channels = [], form, tick, act = '?/', button }: {
		row: FollowRow
		isPerson: boolean
		own?: boolean
		follow?: Followed
		channels?: Channel[]
		form?: { sourceId?: string; answer?: FeedAnswer } | null
		tick?: Snippet
		act?: string
		button?: Snippet
	} = $props()
	const name = $derived(row.kind === 'local' ? row.displayName : row.label)
	const site = $derived(row.kind === 'source' && isWeb(row.url) ? feedSite(row.url) : '')
	const author = $derived<TimelineEntry['author']>(
		row.kind === 'local'
			? { id: row.id, handle: row.handle, displayName: name, kind: 'local', avatar: row.avatar }
			: { id: row.sourceId, handle: '', displayName: name, kind: 'remote', logo: row.logo, person: isPerson ? { name, handle: null, site, picture: null, profile: null } : null }
	)
	const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
</script>

{#snippet leave()}
	{#if row.kind === 'local'}
		<form method="POST" action="{act}unfollow"><input type="hidden" name="target" value={row.handle} /><button class="danger-link">Unfollow</button></form>
	{:else}
		<form method="POST" action="{act}unsubscribe"><input type="hidden" name="sourceId" value={row.sourceId} /><input type="hidden" name="commandId" value={row.commandId} /><button class="danger-link">{isPerson ? 'Unfollow' : 'Unsubscribe'}</button></form>
	{/if}
{/snippet}

<li class={{ tick }}>
	{@render tick?.()}
	<Avatar {author} />
	<div class="who">
		{#if row.kind === 'local'}<a href="/u/{row.handle}"><strong>{name}</strong></a><span class="from">@{row.handle}</span>
		{:else}
			<a href={row.url} rel="nofollow noreferrer"><strong>{name}</strong></a>
			<span class="from">{#if isPerson}on {site}{:else}<Icon name="feed" />{site}{/if}{#if row.pending}{' '}· awaiting review{/if}</span>
		{/if}
	</div>
	{#if button}{@render button()}
	{:else if tick}<span class="in">{channels.filter((c) => follow?.channels.includes(c.id)).map((c) => c.name).join(', ')}</span>
	{:else if own}
		{#if follow}<ChannelPicker {name} {follow} {channels} {leave} {act} />{:else}{@render leave()}{/if}
	{/if}
	{#if own && !tick && row.kind === 'source' && row.problem}
		{@const { reason, status, lastReadAt } = row.problem}
		<details class="broken">
			<summary>not working<span class="visually-hidden">: {name}</span></summary>
			<p>{reasonText(reason, status)} {lastReadAt ? `Last read on ${day(lastReadAt)}.` : 'Never read.'}</p>
			<form method="POST" action="{act}find">
				<input type="hidden" name="sourceId" value={row.sourceId} />
				<button>Find the feed again</button>
			</form>
		</details>
	{/if}
	{#if own && row.kind === 'source' && form?.sourceId === row.sourceId}
		<div class="found">
			{#if form.answer}<FeedChoices answer={form.answer} url={row.url} commandId={row.commandId} action="{act}replace" sourceId={row.sourceId} />
			{:else}<p class="notice confirm" role="status">{name} works again. New posts arrive with the next round.</p>{/if}
		</div>
	{/if}
</li>

<style>
	li { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 4px 12px; align-items: center; min-height: 64px; border-bottom: 1px solid var(--color-border); }
	.tick { grid-template-columns: 24px 40px minmax(0, 1fr) auto; }
	form { margin: 0; }
	.who { overflow-wrap: anywhere; line-height: 1.3; }
	.who > a { display: block; padding-top: 8px; color: inherit; text-decoration: none; }
	.who > a:hover { text-decoration: underline; }
	.from { display: inline-flex; align-items: center; gap: 4px; padding-bottom: 8px; color: var(--color-secondary); font-size: var(--text-sm); }
	.from :global(.icon) { flex: none; width: 14px; height: 14px; }
	.in { max-width: 40vw; color: var(--color-secondary); font-size: var(--text-sm); overflow-wrap: anywhere; text-align: end; }
	.broken, .found { grid-column: 1 / -1; }
	.broken summary { display: list-item; min-height: 44px; align-content: center; cursor: pointer; font-size: var(--text-sm); }
	.broken p { max-width: 24rem; margin: 0 0 var(--space-sm); }
	.found { margin: var(--space-sm) 0; }
</style>
