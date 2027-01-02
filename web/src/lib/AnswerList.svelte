<script lang="ts">
	import Answered from './Answered.svelte'
	import AnswerActions from './AnswerActions.svelte'
	import Avatar from './Avatar.svelte'
	import AnswerText from './AnswerText.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import { page } from '$app/state'
	import { isWeb, ownPicture } from './link'
	import { NETWORK_NAMES, accountName, verbsFor, type Listed, type ListedForAdmin, type ListedState } from './networks.ts'

	// What came back from other networks, for the member (`state`: which list) or, of all members, for the admin.
	let { action, ...list }: { action: string } & ({ items: Listed[]; state: ListedState } | { items: ListedForAdmin[]; state?: undefined }) = $props()
	const admin = $derived(list.state === undefined)
	const rows = $derived(list.state === undefined ? list.items.map((a) => ({ ...a, owner: a.owner as string | null })) : list.items.map((a) => ({ ...a, state: list.state, owner: null })))
	const DID = { answer: 'answered', like: 'liked', share: 'shared' }
	const note = (state: ListedState, byAdmin: boolean) =>
		state === 'shown' ? null : state === 'waiting' ? (admin ? 'Waits for the member' : null) : byAdmin ? (admin ? 'Removed by an administrator' : 'Decided by an administrator') : admin ? 'Removed by the member' : null
</script>

{#snippet link(address: string | null, text: string)}{#if isWeb(address)}<a href={address} rel="nofollow noopener">{text}</a>{:else}{text}{/if}{/snippet}

<ul>
	<!-- Another state is another row: a question that was open closes. -->
	{#each rows as a (`${a.key} ${a.state}`)}
		{@const said = note(a.state, a.byAdmin)}
		{@const verbs = verbsFor(a.state, a.byAdmin, admin)}
		<li>
			<!-- The picture only of what is shown: it comes from the person's server, which learns who looks. -->
			<p class="who"><Avatar author={{ id: '', handle: '', displayName: a.name, kind: 'remote', person: { name: a.name, handle: null, site: '', picture: a.state === 'shown' ? a.picture : null, profile: null } }} source={a.network === 'site' ? undefined : a.network} /><strong>{@render link(a.profile, a.name)}</strong> <span class="handle">{accountName(a.handle)}</span></p>
			<p class="about">
				{@render link(a.url, DID[a.kind])} on {NETWORK_NAMES[a.network]} · <RelativeTime datetime={a.publishedAt} />{#if a.owner}{' · to '}<a href="/u/{encodeURIComponent(a.owner)}">@{a.owner}</a>{/if}
			</p>
			<Answered answered={{ name: a.owner ?? page.data.me?.user.displayName ?? '', from: null, handle: null, site: null, picture: a.owner ? null : ownPicture(page.data.me?.user), person: true, text: a.postText, url: `/post/${encodeURIComponent(a.postId)}`, gone: false }} start={a.start} you={!a.owner} />
			{#if a.text}<AnswerText text={a.text} name={a.name} />{/if}
			{#if said}<p class="label">{said}</p>{/if}
			{#if verbs.length}<AnswerActions item={a} {verbs} {action} {admin} />{/if}
		</li>
	{/each}
</ul>

<style>
	ul { list-style: none; margin: 0; padding: 0; }
	li { padding: var(--space-sm) 0; overflow-wrap: anywhere; }
	li + li { border-top: 1px solid var(--color-border); }
	p { margin: 0; }
	.handle, .about { color: var(--color-secondary); font-size: var(--text-xs); }
	.who { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--space-3); }
	.who a { display: inline-block; line-height: 44px; }
	li :global(form) { margin-top: var(--space-sm); }
	.label { margin-top: var(--space-sm); }
</style>
