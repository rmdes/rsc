<script lang="ts">
	import { enhance } from '$app/forms'
	import AdminProfile from '#lib/AdminProfile.svelte'
	import EnterGuard from '#lib/EnterGuard.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { count, here, nextId } from '#lib/admin-types.ts'
	import type { ActionData, PageData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const f = $derived(form as { error?: string; results?: { name: string; note: string }[] } | null)
	const d = $derived(data.detail)
	const qs = $derived(here(data, d?.person.id))
	const link = (id: string) => `/admin/users?${here(data, id).slice(1)}`
	const status = (p: { isGuest: boolean; isWaiting: boolean }) => [p.isGuest && 'guest', p.isWaiting && 'waiting'].filter(Boolean).join(' · ') || 'active'
</script>

<svelte:head><title>Admin — Users — RSC</title></svelte:head>

{#snippet hidden()}
	<input type="hidden" name="id" value={d?.person.id} />
	<input type="hidden" name="next" value={nextId(data.list.map((p) => p.id), d?.person.id ?? '')} />
{/snippet}
<!-- Beside the button too: the message at the top may be out of sight. -->
{#snippet refusal()}{#if f?.error}<p class="error">{f.error}</p>{/if}{/snippet}
{#snippet feedsBox()}
	{#if d?.email}<p>Copies of their posts on other networks stay there.</p>{/if}
	{#if d?.feedsGone}<p>{count(d.feedsGone, 'feed')} only they follow will go too.</p>{/if}
	{#if d?.otherFeeds.length}<label><input type="checkbox" name="feeds" value="1" /> Also delete the {count(d.otherFeeds.length, 'other feed')} they added</label>{/if}
{/snippet}

{#if f?.error}<p class="error" role="alert">{f.error}</p>{/if}
{#if data.deleted && !f}<p class="notice confirm" role="status">Deleted.</p>{/if}
{#if f?.results}
	<ul class="notice" role="status">{#each f.results as r, i (i)}<li>{r.name}: {r.note}</li>{:else}<li>Nothing was ticked.</li>{/each}</ul>
{/if}

{#if data.missing}<p class="notice" role="status">That user no longer exists.</p>{/if}

<div class="admin-split" class:has-open={d}>
	<section class="admin-list" aria-label="users">
		<form method="GET" role="search">
			<label class="label" for="q">Search users</label>
			<input id="q" name="q" type="search" value={data.q ?? ''} />
		</form>
		<ul>
			{#each data.list as p (p.id)}
				<li class:open={p.id === d?.person.id}>
					<label class="tick"><input type="checkbox" name="pick" form="bulk" value="{p.id}|@{p.handle}" /><span class="visually-hidden">Select @{p.handle}</span></label>
					<a href={link(p.id)} aria-current={p.id === d?.person.id ? 'true' : undefined}>
						<strong>@{p.handle}</strong>
						<span>joined <RelativeTime datetime={p.createdAt} /> · <span class="label">{status(p)}</span></span>
					</a>
				</li>
			{:else}
				<li>{data.q ? 'Nobody matches.' : 'No users yet.'}</li>
			{/each}
		</ul>
		{#if data.nextCursor}<a class="older" href="/admin/users?{here({ q: data.q, cursor: data.nextCursor }).slice(1)}">More users</a>{/if}
		{#if data.list.length}
			<form id="bulk" method="POST" action="?/bulk{qs}" use:enhance>
				<EnterGuard />
				<details>
					<summary>With the ticked users</summary>
					<div class="ask">
						<p>Delete them with their posts? This can't be undone. Copies of their posts on other networks stay there.</p>
						<button class="btn-danger" name="verb" value="delete">Delete ticked</button>
						<button class="btn-danger" name="verb" value="ban">Delete and ban ticked</button>
					</div>
				</details>
			</form>
		{/if}
	</section>

	<section class="admin-item" aria-label="Details">
		{#if d}
			<a class="back label" href="/admin/users?{here(data).slice(1)}">← All users</a>
			<p class="label">user · {status(d.person)}</p>
			<h2>@{d.person.handle}</h2>
			<p class="facts">{d.person.displayName} · {d.email ?? 'guest'}{d.email && !d.person.emailVerified ? ' (not verified)' : ''} · joined <RelativeTime datetime={d.person.createdAt} /></p>
			{#key d.person.id}
				<AdminProfile profile={d.profile} handle={d.person.handle}>
					<details class="delete">
						<summary>Remove profile</summary>
						<form class="ask" method="POST" action="?/removeProfile{qs}" use:enhance>
							<EnterGuard />
							<input type="hidden" name="id" value={d.person.id} />
							<input type="hidden" name="handle" value="@{d.person.handle}" />
							<p><strong>Remove what @{d.person.handle} says about themselves?</strong> Picture, bio and links go. The account and its posts stay. This can't be undone.</p>
							{@render refusal()}
							<button class="btn-danger" name="verb" value="profile">Remove profile</button>
						</form>
					</details>
				</AdminProfile>
				<details class="delete">
					<summary>Delete</summary>
					<form class="ask" method="POST" action="?/remove{here(data)}" use:enhance>
						<EnterGuard />
						{@render hidden()}
						<p><strong>Delete @{d.person.handle} and {count(d.postCount, 'post')}?</strong> This can't be undone.</p>
						{@render feedsBox()}
						{@render refusal()}
						<button class="btn-danger" name="verb" value="delete">Delete user</button>
					</form>
				</details>
				{#if d.email}
					<!-- Its own form: Enter on a checkbox presses the form's first button. -->
					<details class="delete">
						<summary>Delete and ban</summary>
						<form class="ask" method="POST" action="?/remove{here(data)}" use:enhance>
							<EnterGuard />
							{@render hidden()}
							<p><strong>Delete @{d.person.handle} and stop {d.email} from registering again?</strong> The delete can't be undone.</p>
							{@render feedsBox()}
							{#if d.person.banDomain}<label><input type="checkbox" name="domain" value="1" /> Also block everyone at {d.person.banDomain}</label>{/if}
							{@render refusal()}
							<button class="btn-danger" name="verb" value="ban">Delete and ban</button>
						</form>
					</details>
				{/if}
			{/key}
			{#if d.held.length}<p><a href="/admin/review">{count(d.held.length, 'post')} waiting for review</a></p>{/if}
			{#if d.otherFeeds.length}
				<h3 class="label">Feeds they added that would stay · {d.otherFeeds.length}</h3>
				<ul class="rows">{#each d.otherFeeds as o (o.id)}<li><a href="/admin/feeds?open={o.id}">{o.name}</a><span>{count(o.followers, 'follower')}</span></li>{/each}</ul>
			{/if}
			<h3 class="label">Posts · {d.postCount}</h3>
			<ul class="rows">{#each d.posts as p (p.id)}<li><a href="/post/{p.id}">{p.content || 'A post without words'}</a><RelativeTime datetime={p.createdAt} /></li>{:else}<li>None.</li>{/each}</ul>
		{:else}
			<p>Choose a user from the list.</p>
		{/if}
	</section>
</div>
