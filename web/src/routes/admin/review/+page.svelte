<script lang="ts">
	import { enhance } from '$app/forms'
	import AdminProfile from '#lib/AdminProfile.svelte'
	import EnterGuard from '#lib/EnterGuard.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	type Loose = { error?: string; results?: { id?: string; name: string; ok: boolean; message: string }[] }
	const outcome = $derived(form as Loose | null)
	// An action URL replaces the query string, so carry the page and filter along;
	// otherwise a no-JS submit from page 2 lands on page 1.
	const here = $derived(`${data.cursor ? `&cursor=${encodeURIComponent(data.cursor)}` : ''}${data.who ? '&who=registered' : ''}`)
	const seen = (e: PageData['items'][number]) =>
		JSON.stringify({ id: e.id, handle: e.handle, displayName: e.displayName, postIds: e.posts.map((p) => p.id), profileUpdatedAt: e.profile.updatedAt })
</script>

<svelte:head><title>Admin · Review — RSC</title></svelte:head>

<h2>Review</h2>
<p class="field-hint">New people and guests. Nobody else sees them or their posts until you approve them.</p>

{#if outcome?.error}<p class="error" role="alert">{outcome.error}</p>{/if}
{#if outcome?.results}
	{#if outcome.results.length === 0}<p class="notice" role="status">Nothing selected.</p>{/if}
	<ul class="bulk-outcomes" role="status">
		{#each outcome.results as r (r.name)}<li class:error={!r.ok}>{r.name}: {r.message}</li>{/each}
	</ul>
{/if}

<p class="subnav">
	<a href="/admin/review" aria-current={data.who ? undefined : 'page'}>Everyone ({data.total})</a> ·
	<a href="/admin/review?who=registered" aria-current={data.who ? 'page' : undefined}>Registered only</a>
</p>

{#if data.items.length === 0}
	<!-- `total` counts everyone waiting, whatever the filter or page shows. -->
	<p class="notice">{data.total === 0 ? 'Nobody is waiting.' : 'Nobody to show here.'}</p>
{:else}
	<ul class="people">
		{#each data.items as e (e.id)}
			<li>
				<!-- A tick is for what was on screen: when that changes, the box is a new, empty one. -->
				<label class="pick">{#key seen(e)}<input type="checkbox" form="bulk" name="person" value={seen(e)} />{/key} <strong>{e.displayName}</strong> @{e.handle}</label>
				<p class="field-hint">{e.isGuest ? 'guest' : e.email} · joined <RelativeTime datetime={e.createdAt} /></p>
				{#if !e.isGuest}<AdminProfile profile={e.profile} handle={e.handle} />{/if}
				{#each e.posts as p, i (p.id)}
					<div class="held-post">
						<!-- Plain text, never markdown: rendering unvetted posts here could block the
						     server, load a stranger's images, or hide where a link goes. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex (scrolls, so the keyboard must reach it) -->
						<pre class="held-text" tabindex="0" role="region" aria-label="Waiting post {i + 1} by @{e.handle}">{p.content}</pre>
						{#if p.inReplyToId}<a class="source" href="/post/{p.inReplyToId}">in reply to</a>{/if}
					</div>
				{:else}
					<p class="field-hint">No posts yet.</p>
				{/each}
				<!-- Again here: the list at the top may be far out of sight. -->
				{#each outcome?.results?.filter((r) => r.id === e.id && !r.ok) ?? [] as r (r.id)}<p class="error">{r.message}</p>{/each}
				<form method="POST" action="?/approve{here}" class="row" use:enhance>
					<input type="hidden" name="person" value={seen(e)} />
					<button type="submit" name="verb" value="go" aria-label="Approve @{e.handle}">Approve</button>
				</form>
				<form method="POST" action="?/remove{here}" class="row unfollow-form" use:enhance>
					<input type="hidden" name="person" value={seen(e)} />
					<details class="confirm-gate">
						<summary><span class="action-name">Delete</span></summary>
						<p class="consequence">Delete @{e.handle} and their posts? This can't be undone.</p>
						<button type="submit" name="verb" value="go" aria-label="Confirm delete @{e.handle}">Confirm delete</button>
					</details>
				</form>
				{#if !e.isGuest}
					<!-- Its own form: Enter on the checkbox presses the form's first button. -->
					<form method="POST" action="?/ban{here}" class="row unfollow-form" use:enhance>
						<EnterGuard />
						<input type="hidden" name="person" value={seen(e)} />
						<details class="confirm-gate">
							<summary><span class="action-name">Delete and ban</span></summary>
							<p class="consequence">Delete @{e.handle} and their posts, and stop {e.email} from registering again? The delete can't be undone.</p>
							{#if e.banDomain}
								<label class="domain"><input type="checkbox" name="domain" value="1" /> Also block everyone at {e.banDomain}</label>
							{/if}
							<button type="submit" name="verb" value="go" aria-label="Confirm delete and ban @{e.handle}">Confirm delete and ban</button>
						</details>
					</form>
				{/if}
			</li>
		{/each}
	</ul>

	<form id="bulk" method="POST" action="?/approve{here}" class="bulk-bar" use:enhance>
		<EnterGuard />
		<button type="submit" name="verb" value="go">Approve selected</button>
		<details class="confirm-gate">
			<summary><span class="action-name">Delete selected</span></summary>
			<p class="consequence">Delete the selected people and their posts? This can't be undone.</p>
			<button type="submit" name="verb" value="go" formaction="?/remove{here}">Confirm delete selected</button>
			<button type="submit" name="verb" value="go" formaction="?/ban{here}">Delete and ban selected</button>
		</details>
	</form>
	<form method="POST" action="?/clearGuests{here}" class="bulk-bar" use:enhance>
		<details class="confirm-gate">
			<summary><span class="action-name">Delete all waiting guests</span></summary>
			<p class="consequence">Delete every guest who is waiting, on all pages, with their posts? This can't be undone.</p>
			<button type="submit" name="verb" value="go">Confirm delete all waiting guests</button>
		</details>
	</form>
	{#if data.nextCursor}<p><a href="?cursor={encodeURIComponent(data.nextCursor)}{data.who ? '&who=registered' : ''}">Next page</a></p>{/if}
{/if}

<style>
	.people { list-style: none; margin: 0; padding: 0; }
	.people > li { border-top: 1px solid var(--color-divider); padding: var(--space-md) 0; }
	.held-post { border-left: 2px solid var(--color-divider); padding-left: var(--space-md); margin: var(--space-sm) 0; }
	.held-post .source { color: var(--color-accent-text); font-size: 0.8125rem; }
	.row { display: inline-block; margin-right: var(--space-md); vertical-align: top; }
	.row button { min-height: 44px; }
	.pick, .domain { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-xs); min-height: 44px; }
	.subnav a[aria-current='page'] { color: var(--color-foreground); text-decoration: underline; }
	.bulk-bar { margin: var(--space-md) 0; }

	.bulk-outcomes {
		list-style: none;
		margin: 0 0 var(--space-md);
		padding: 0;
		font-size: 0.8125rem;
	}

	.bulk-outcomes .error {
		color: var(--color-destructive);
	}

	.action-name {
		font-weight: 600;
	}
	.consequence {
		margin: 0;
		color: var(--color-secondary);
		font-size: 0.8125rem;
	}
	.confirm-gate summary {
		cursor: pointer;
		list-style: none;
	}
	.confirm-gate summary::-webkit-details-marker {
		display: none;
	}

	/* The native marker is removed just above, so the summary needs an
	   affordance of its own — without one every destructive action in /admin
	   reads as static bold text with no hint that it expands. A CSS-only glyph
	   that turns when open; no icon font, no asset. Duplicated verbatim in the
	   admin pages that own .confirm-gate, same as .consequence /
	   .action-name already are. */
	.confirm-gate summary::before {
		content: '▸';
		display: inline-block;
		margin-right: var(--space-xs);
		color: var(--color-secondary);
		transition: transform 0.15s ease;
	}

	.confirm-gate[open] summary::before {
		transform: rotate(90deg);
	}
	.confirm-gate[open] summary .action-name {
		color: var(--color-secondary);
	}
	.confirm-gate .consequence {
		margin: var(--space-sm) 0;
	}
</style>
