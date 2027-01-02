<script lang="ts">
	import { enhance } from '$app/forms'
	import Answered from './Answered.svelte'
	import Avatar from './Avatar.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import Said from './Said.svelte'
	import { ANSWERS } from './events.ts'
	import { page } from '$app/state'
	import { isWeb, ownPicture } from './link.ts'
	import { NETWORK_NAMES } from './networks.ts'
	import { reloadAfter } from './confirm.ts'
	import { place, STATES, type ListedResponse, type Place, type Reach, type ResponsesAnswer, type SeenResponse } from './responses.ts'

	// The responses of one tab. Strangers write them and nobody may have looked yet, so
	// everything is plain text, never HTML or markdown, and only of what is shown there are links and the picture: that of a stranger would
	// tell them who looks at what waits.
	// `reach`: what else an approval shows. `admin`: all members' posts, not one's own. `bare`: only the
	// list, for For you, which has the rest itself. `hash`: where on the page the links between the lists come back to.
	let { items, nextCursor, at, answer, reach, waiting = 0, admin = false, bare = false, hash = '' }: {
		items: ListedResponse[]
		nextCursor: string | null
		at: Place
		answer: ResponsesAnswer | null
		reach: Reach
		waiting?: number
		admin?: boolean
		bare?: boolean
		hash?: string
	} = $props()

	const LABEL = { waiting: 'Waiting', shown: 'Shown', hidden: 'Hidden' }
	const EMPTY = { waiting: 'Nothing is waiting.', shown: 'Nothing is shown yet.', hidden: 'Nothing is hidden.' }
	const mine = $derived(answer?.at === 'list' ? answer : null)
	const seen = (r: ListedResponse) =>
		JSON.stringify({ id: r.id, changedAt: r.changedAt, name: r.authorName, site: r.site, named: r.authorUrl !== '', reach } satisfies SeenResponse)
	const APPROVE = $derived({
		later: 'Approve shows an interaction and everything else from that sender, now and later. What is hidden stays hidden.',
		now: 'Approve shows an interaction and what else waits from that sender. New ones are not taken while interactions are off.',
		members: 'Approve shows an interaction, and that sender’s interactions to every member who accepts them.',
		one: admin ? 'While interactions are off for the site, Approve shows only that interaction. The sender is remembered as allowed.' : 'Approve shows only that interaction: you hold everything else. The sender is remembered as allowed.'
	} satisfies Record<Reach, string>)
	const everywhere = $derived(admin ? ', for all members,' : ',')
	const me = $derived(admin ? undefined : page.data.me?.user)
	const many = (n: number, one: string) => (n ? `${n} ${one}${n > 1 ? 's' : ''}, ` : '')
	// What a part that is closed holds.
	const inside = (r: ListedResponse) => `${many(r.links.length, 'link')}${many(r.pictures.length, 'picture')}addresses`.replace(/^a/, 'A')
	// About 500 characters, up to the end of a word if there is one.
	const startOf = (text: string) => ([...text].length > 500 ? (text.match(/^(?:.{250,500}(?=\s)|.{500})/su)?.[0] ?? text) : text)
</script>

{#if !bare}
<nav class="admin-nav" aria-label="Interactions">
	{#each STATES as state (state)}
		<a href="?{place({ state, q: at.q })}{hash}" aria-current={state === at.state ? 'page' : undefined}>{LABEL[state]}{state === 'waiting' && waiting ? ` (${waiting})` : ''}</a>
	{/each}
</nav>

<Said {answer} at="list" />
{/if}

{#snippet named(label: string, address: string)}
	<p class="address">{label}: {#if at.state === 'shown' && isWeb(address)}<a href={address} rel="nofollow noopener">{address}</a>{:else}{address}{/if}</p>
{/snippet}
{#snippet lines(all: string[])}<ul>{#each all as address (address)}<li>{address}</li>{/each}</ul>{/snippet}
{#snippet addresses(label: string, all: string[], who: string)}
	{#if all.length}
		<div class="address">
			{label}
			{@render lines(all.slice(0, 10))}
			{#if all.length > 10}
				<details class="whole">
					<summary aria-label="Show {all.length - 10} more from {who}">Show {all.length - 10} more</summary>
					{@render lines(all.slice(10))}
				</details>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet where(r: ListedResponse, who: string)}
	{@render addresses('Links to:', r.links, who)}
	{@render addresses('Pictures:', r.pictures, who)}
	{@render named('Page', r.page)}
	{#if r.authorUrl}{@render named('Author', r.authorUrl)}{/if}
{/snippet}

{#if items.length === 0 && !bare}
	<p class="notice">{at.q ? 'Nothing matches.' : at.cursor ? 'Nothing older.' : EMPTY[at.state]}</p>
{:else if items.length}
	{#if at.state === 'waiting'}<p class="field-hint explain">{APPROVE[reach]}</p>{/if}
	<ul class="responses">
		<!-- Changed means new: a block that was half confirmed closes again. -->
		{#each items as r (`${r.id} ${r.changedAt}`)}
			{@const start = startOf(r.text)}
			{@const who = `${r.authorName}, ${r.site}`}
			<li>
				<p class="who"><Avatar author={{ id: '', handle: '', displayName: r.authorName, kind: 'remote', person: { name: r.authorName, handle: null, site: r.site, picture: at.state === 'shown' ? r.picture : null, profile: null } }} source={r.network ?? 'web'} /><strong>{r.authorName}</strong> <span>{r.network ? `on ${NETWORK_NAMES[r.network]}, by ${r.site}` : r.site}</span></p>
				<p class="field-hint">
					{r.answer ? `RSVP: ${ANSWERS.find((a) => a.is === r.answer)?.label}` : r.kind} · <RelativeTime datetime={r.publishedAt} />{#if admin}{' · to '}<a href="/u/{encodeURIComponent(r.ownerHandle)}">@{r.ownerHandle}</a>{/if}
				</p>
				<Answered answered={{ name: me?.displayName ?? r.ownerHandle, from: null, handle: null, site: null, picture: ownPicture(me), person: true, text: r.postText, url: `/post/${r.postId}`, gone: false }} start={r.start} you={!admin} />
				{#if r.text}
					<p class="text">{start}{start === r.text ? '' : '…'}</p>
					{#if start !== r.text}
						<details class="whole">
							<summary aria-label="Show the whole text from {who}">Show the whole text</summary>
							<p class="text">{r.text.slice(start.length).trim()}</p>
						</details>
					{/if}
				{/if}
				{#if bare}
					<details class="whole">
						<summary aria-label="{inside(r)} from {who}">{inside(r)}</summary>
						{@render where(r, who)}
					</details>
				{:else}
					{@render where(r, who)}
				{/if}
				{#if r.decidedByAdmin && !admin}<p class="label">Decided by an administrator</p>{/if}
				<!-- Again here: the line at the top may be far out of sight. -->
				{#if mine?.error && mine.id === r.id}<p class="error">{mine.error}</p>{/if}

				<!-- With another query than the page has, SvelteKit would go to another page. -->
				<form method="POST" action="?/act{bare ? '' : `&${place(at)}`}#said" use:enhance={reloadAfter}>
					<input type="hidden" name="response" value={seen(r)} />
					{#if admin || !r.decidedByAdmin}
						{#if at.state === 'waiting'}
							<button name="verb" value="approve" aria-label="Approve {who}">Approve</button>
						{/if}
						{#if at.state === 'hidden'}
							<button name="verb" value="show" aria-label="Show {who}">Show</button>
						{:else}
							<span class="follow-form"><button name="verb" value="hide" aria-label="Hide {who}">Hide</button></span>
						{/if}
					{/if}
					{#if at.state !== 'hidden'}
						{#if r.authorUrl}
							<details class="confirm-gate unfollow-form">
								<summary aria-label="Block person {who}"><span class="action-name">Block person</span></summary>
								<p class="consequence">Hide every interaction from {r.authorName} ({r.authorUrl}), on every site{everywhere} and drop what they send later? What comes by feed stays. Lifting the block does not bring anything back.</p>
								<button name="verb" value="block-person" aria-label="Confirm block person {who}">Confirm block person</button>
							</details>
						{/if}
						<details class="confirm-gate unfollow-form">
							<summary aria-label="Block site {r.site}"><span class="action-name">Block site</span></summary>
							<p class="consequence">Hide every interaction from {r.site} and every host under it{everywhere} and drop what they send later? What comes by feed stays. Lifting the block does not bring anything back.</p>
							<button name="verb" value="block-site" aria-label="Confirm block site {r.site}">Confirm block site</button>
						</details>
					{/if}
				</form>
			</li>
		{/each}
	</ul>
{/if}
{#if !bare && (at.cursor || nextCursor)}
	<p class="subnav">
		{#if at.cursor}<a href="?{place({ ...at, cursor: undefined })}{hash}">Newest</a>{/if}
		{#if nextCursor}<a href="?{place({ ...at, cursor: nextCursor })}{hash}">Older</a>{/if}
	</p>
{/if}

<style>
	.explain {
		padding-top: var(--space-md);
	}
	.responses,
	.address ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.responses > li {
		display: grid;
		gap: var(--space-sm);
		padding: var(--space-md) 0;
		overflow-wrap: anywhere;
	}
	.responses > li + li {
		border-top: 1px solid var(--color-border);
	}
	li p {
		margin: 0;
		min-width: 0;
	}
	.who {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 var(--space-3);
	}
	.who > span:last-child,
	.address {
		color: var(--color-secondary);
		font-size: var(--text-xs);
	}
	.text {
		max-width: 68ch;
	}
	li a {
		color: var(--color-accent);
	}
	form {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: var(--space-sm) var(--space-md);
	}
	form button,
	form summary {
		min-height: 44px;
	}
	form summary {
		display: flex;
		align-items: center;
	}
	.whole summary {
		line-height: 44px;
		cursor: pointer;
	}
	/* Its question goes on a line of its own, not between the other buttons. */
	details[open] {
		flex-basis: 100%;
	}
</style>
