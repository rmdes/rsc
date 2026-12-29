<script lang="ts">
	import { enhance } from '$app/forms'
	import RelativeTime from './RelativeTime.svelte'
	import { isWeb } from './link.ts'
	import { reloadAfter } from './confirm.ts'
	import { place, STATES, type ListedResponse, type Place, type ResponsesAnswer, type SeenResponse } from './responses.ts'

	// The responses of one tab. Strangers write them and nobody may have looked yet, so
	// everything is plain text, never HTML or markdown, and only a shown page is a link.
	// `later`: approving also shows later ones. `admin`: all members' posts, not one's own.
	let { items, nextCursor, at, answer, later, waiting = 0, admin = false }: {
		items: ListedResponse[]
		nextCursor: string | null
		at: Place
		answer: ResponsesAnswer | null
		later: boolean
		waiting?: number
		admin?: boolean
	} = $props()

	const LABEL = { waiting: 'Waiting', shown: 'Shown', hidden: 'Hidden' }
	const EMPTY = { waiting: 'Nothing is waiting.', shown: 'Nothing is shown yet.', hidden: 'Nothing is hidden.' }
	const mine = $derived(answer?.at === 'list' ? answer : null)
	const seen = (r: ListedResponse) =>
		JSON.stringify({ id: r.id, changedAt: r.changedAt, name: r.authorName, site: r.site, named: r.authorUrl !== '', later } satisfies SeenResponse)
</script>

<nav class="admin-nav" aria-label="Responses">
	{#each STATES as state (state)}
		<a href="?{place({ state, q: at.q })}" aria-current={state === at.state ? 'page' : undefined}>{LABEL[state]}{state === 'waiting' && waiting ? ` (${waiting})` : ''}</a>
	{/each}
</nav>

{#if mine?.error}<p class="error" role="alert">{mine.error}</p>{/if}
{#if mine?.done}<p class="notice confirm" role="status">{mine.done}</p>{/if}

{#if items.length === 0}
	<p class="notice">{at.q ? 'Nothing matches.' : at.cursor ? 'Nothing older.' : EMPTY[at.state]}</p>
{:else}
	<ul class="responses">
		<!-- Changed means new: a block that was half confirmed closes again. -->
		{#each items as r (`${r.id} ${r.changedAt}`)}
			{@const who = `${r.authorName}, ${r.site}`}
			<li>
				<p class="who"><strong>{r.authorName}</strong> <span>{r.site}</span></p>
				<p class="field-hint">
					{r.kind} · <RelativeTime datetime={r.publishedAt} /> · to{#if admin}&nbsp;<a href="/u/{encodeURIComponent(r.ownerHandle)}">@{r.ownerHandle}</a>:{/if} <a href="/post/{r.postId}">{r.postText}</a>
				</p>
				{#if r.text}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrolls, so the keyboard must reach it) -->
					<p class="held-text" tabindex="0" role="region" aria-label="Text from {who}">{r.text}</p>
				{/if}
				<p class="address">{#if at.state === 'shown' && isWeb(r.page)}<a href={r.page} rel="nofollow noopener">{r.page}</a>{:else}{r.page}{/if}</p>
				{#if r.decidedByAdmin && !admin}<p class="label">Decided by an administrator</p>{/if}
				<!-- Again here: the line at the top may be far out of sight. -->
				{#if mine?.error && mine.id === r.id}<p class="error">{mine.error}</p>{/if}

				<form method="POST" action="?/act&{place(at)}" use:enhance={reloadAfter}>
					<input type="hidden" name="response" value={seen(r)} />
					{#if admin || !r.decidedByAdmin}
						{#if at.state === 'waiting'}
							<button name="verb" value="approve" aria-label="Approve {who}" aria-describedby={later ? `later-${r.id}` : undefined}>Approve</button>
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
								<p class="consequence">Hide everything from {r.authorName} ({r.authorUrl}), on every site, and drop what they send later? Lifting the block does not bring it back.</p>
								<button name="verb" value="block-person" aria-label="Confirm block person {who}">Confirm block person</button>
							</details>
						{/if}
						<details class="confirm-gate unfollow-form">
							<summary aria-label="Block site {r.site}"><span class="action-name">Block site</span></summary>
							<p class="consequence">Hide everything from {r.site} and every host under it, and drop what they send later? Lifting the block does not bring it back.</p>
							<button name="verb" value="block-site" aria-label="Confirm block site {r.site}">Confirm block site</button>
						</details>
					{/if}
				</form>
				{#if at.state === 'waiting' && later}<p class="field-hint" id="later-{r.id}">Approve: show this and show later responses from this sender.</p>{/if}
			</li>
		{/each}
	</ul>
{/if}
{#if at.cursor || nextCursor}
	<p class="subnav">
		{#if at.cursor}<a href="?{place({ ...at, cursor: undefined })}">Newest</a>{/if}
		{#if nextCursor}<a href="?{place({ ...at, cursor: nextCursor })}">Older</a>{/if}
	</p>
{/if}

<style>
	.responses {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: grid;
		gap: var(--space-sm);
		padding: var(--space-md) 0;
		overflow-wrap: anywhere;
	}
	li + li {
		border-top: 1px solid var(--color-border);
	}
	li p {
		margin: 0;
		min-width: 0;
	}
	.who span,
	.address {
		color: var(--color-secondary);
		font-size: 0.8125rem;
	}
	.held-text {
		max-width: 68ch;
	}
	li a {
		color: var(--color-accent-text);
	}
	form {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: var(--space-sm) var(--space-md);
	}
	form button,
	summary {
		min-height: 44px;
	}
	summary {
		display: flex;
		align-items: center;
	}
	/* Its question goes on a line of its own, not between the other buttons. */
	details[open] {
		flex-basis: 100%;
	}
</style>
