<script lang="ts">
	import { enhance } from '$app/forms'
	import EnterGuard from '#lib/EnterGuard.svelte'
	import { reasonText } from '#lib/feed-reasons.ts'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { VERB_LABEL, count, followersOf, here, nextId, verbsFor } from '#lib/admin-types.ts'
	import type { loadSources } from '#lib/server/admin-sources.ts'

	type Form = { error?: string; done?: boolean; results?: { name: string; error: string | null }[] } | null
	let { data, form }: { data: Awaited<ReturnType<typeof loadSources>>; form: Form } = $props()

	const d = $derived(data.detail)
	// From the item, not the page: an author feed opens on the instances page.
	const one = $derived(d?.group === 'instance' ? 'instance' : 'feed')
	const qs = $derived(here(data, d?.source.id))
	const link = (id: string) => `/admin/${data.page}?${here(data, id).slice(1)}`
</script>

{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
{#if form?.done}<p class="notice confirm" role="status">Done.</p>{/if}
{#if data.deleted && !form}<p class="notice confirm" role="status">Deleted.</p>{/if}
{#if form?.results}
	<ul class="notice" role="status">
		{#each form.results as r, i (i)}<li>{r.name}: {r.error ?? 'done'}</li>{:else}<li>Nothing was ticked.</li>{/each}
	</ul>
{/if}

{#if data.missing}<p class="notice" role="status">That item no longer exists.</p>{/if}

<div class="admin-split" class:has-open={d}>
	<section class="admin-list" aria-label={data.page}>
		<form method="GET" role="search">
			<label class="label" for="q">Search {data.page}</label>
			<input id="q" name="q" type="search" value={data.q ?? ''} />
		</form>
		<ul>
			{#each data.list as s (s.source.id)}
				<li class:open={s.source.id === d?.source.id}>
					<label class="tick"><input type="checkbox" name="pick" form="bulk" value="{s.source.id}|{s.name}" /><span class="visually-hidden">Select {s.name}</span></label>
					<a href={link(s.source.id)} aria-current={s.source.id === d?.source.id ? 'true' : undefined}>
						<strong>{s.name}</strong>
						<span>{#if s.group !== 'instance'}{s.addedBy[0] ? `@${s.addedBy[0].handle}` : 'Found automatically'}{:else if s.lastFetchedAt}fetched <RelativeTime datetime={s.lastFetchedAt} />{:else}never fetched{/if} · <span class="label">{s.status}</span></span>
					</a>
				</li>
			{:else}
				<li>{data.q ? 'Nothing matches.' : `No ${data.page} yet.`}</li>
			{/each}
		</ul>
		{#if data.nextCursor}<a class="older" href="/admin/{data.page}?{here({ q: data.q, cursor: data.nextCursor }).slice(1)}">More {data.page}</a>{/if}
		{#if data.list.length}
			<form id="bulk" method="POST" action="?/bulk{qs}" use:enhance>
				<EnterGuard />
				<input type="hidden" name="commandId" value={data.commandId} />
				<details>
					<summary>With the ticked {data.page}</summary>
					<div class="verbs">
						{#each ['pause', 'quarantine', 'block'] as v (v)}<button class="btn-secondary" name="verb" value={v}>{VERB_LABEL[v]}</button>{/each}
					</div>
					<div class="ask">
						<p>Delete them with their posts{data.page === 'instances' ? ' and authors' : ''}? This can't be undone.</p>
						<label><input type="checkbox" name="block" value="1" /> Also block these addresses. Unticked, even blocked ones can be added again.</label>
						<button class="btn-danger" name="verb" value="delete">Delete ticked</button>
					</div>
				</details>
			</form>
		{/if}
		{#if data.page === 'instances'}
			<details>
				<summary>Add instance</summary>
				<form method="POST" action="?/connect{qs}" use:enhance>
					<input type="hidden" name="commandId" value={data.commandId} />
					<label for="add-url">Address of its feed</label>
					<input id="add-url" name="url" type="url" required placeholder="https://their-site.example/users/rss.xml" />
					<button>Add instance</button>
				</form>
			</details>
		{:else}
			<details>
				<summary>Blocked addresses ({data.blocked.length})</summary>
				<form method="POST" action="?/unblockAddress{qs}" use:enhance>
					<input type="hidden" name="commandId" value={data.commandId} />
					<ul>
						{#each data.blocked as b (b.id)}<li><label><input type="checkbox" name="pick" value="{b.id}|{b.url}" /> {b.url}</label></li>{:else}<li>None.</li>{/each}
					</ul>
					{#if data.blocked.length}<p>Unblocking lets an address be added again. It brings nothing back.</p><button class="btn-secondary">Unblock ticked</button>{/if}
				</form>
			</details>
		{/if}
	</section>

	<section class="admin-item" aria-label="Details">
		{#if d}
			{@const p = d.deletePreview}
			<a class="back label" href="/admin/{data.page}?{here(data).slice(1)}">← All {data.page}</a>
			<p class="label">{d.group === 'author' ? 'author feed' : d.group} · {d.status}</p>
			<h2>{d.name}</h2>
			<p class="facts">{d.source.canonicalUrl} · {#if d.lastFetchedAt}last fetched <RelativeTime datetime={d.lastFetchedAt} />{:else}never fetched{/if}</p>
			{#if d.problem}<p class="notice">{reasonText(d.problem.reason, d.problem.status)}</p>{/if}

			<div class="verbs">
				{#each verbsFor(d) as v (v)}
					{#if v === 'reconnect'}
						<form method="POST" action="?/connect{qs}" use:enhance>
							<input type="hidden" name="commandId" value={data.commandId} /><input type="hidden" name="url" value={d.source.canonicalUrl} />
							<button class="btn-secondary">Reconnect</button>
						</form>
					{:else}
						<form method="POST" action="?/act{qs}" use:enhance>
							<input type="hidden" name="commandId" value="{data.commandId}:{v}" /><input type="hidden" name="id" value={d.source.id} />
							<button class="btn-secondary" name="verb" value={v}>{VERB_LABEL[v]}</button>
						</form>
					{/if}
				{/each}
			</div>
			{#if p}
				{#key d.source.id}
					<details class="delete">
						<summary>Delete</summary>
						<form class="ask" method="POST" action="?/act{here(data)}" use:enhance>
							<EnterGuard />
							<input type="hidden" name="commandId" value="{data.commandId}:delete" /><input type="hidden" name="id" value={d.source.id} />
							<input type="hidden" name="next" value={nextId(data.list.map((s) => s.source.id), d.source.id)} />
							<p><strong>Delete this {one}{p.authors ? `, ${count(p.authors, 'author')}` : ''} and {count(p.posts, 'post')}?</strong></p>
							<p>
								{#if p.followers}{count(p.followers, 'person follows', 'people follow')} what you delete.{/if}
								{#if p.keptAuthors}{count(p.keptAuthors, 'author')} someone here follows will stay as a normal feed, unless you also block.{/if}
								This can't be undone.
							</p>
							<label><input type="checkbox" name="block" value="1" checked={d.status === 'blocked'} /> {d.group === 'instance' ? 'Also block this instance and all its authors' : 'Also block this address, so nobody can add it again'}</label>
							{#if p.keptAuthors}<p>With the block, everything goes: {count(p.ifBlocked.authors, 'author')} and {count(p.ifBlocked.posts, 'post')}, followed by {count(p.ifBlocked.followers, 'person', 'people')}.</p>{/if}
							<button class="btn-danger" name="verb" value="delete">Delete {one}</button>
						</form>
					</details>
				{/key}
			{:else}
				<p class="notice">This author's posts arrive with their instance, so deleting only this feed would hide nothing. Delete or block the instance instead.</p>
			{/if}

			{#if d.group === 'instance'}
				<h3 class="label">Authors · {data.authors.length}{data.moreAuthors ? '+' : ''}</h3>
				<ul class="rows">
					{#each data.authors as a (a.source.id)}<li><a href={link(a.source.id)}>{a.name}</a><span>{a.source.canonicalUrl} · {a.status}</span></li>{:else}<li>None yet.</li>{/each}
				</ul>
			{:else}
				<h3 class="label">Added by</h3>
				<ul class="rows">
					{#if d.addedBy[0]}<li><a href="/admin/users?q={encodeURIComponent(d.addedBy[0].handle)}">@{d.addedBy[0].handle}</a><span>longest-standing follower</span></li>{:else}<li>Found automatically</li>{/if}
				</ul>
			{/if}
			<h3 class="label">Followed by {followersOf(d)}</h3>
			<ul class="rows">{#each d.addedBy as a (a.handle)}<li><a href="/admin/users?q={encodeURIComponent(a.handle)}">@{a.handle}</a></li>{/each}</ul>
			<h3 class="label">Recent posts</h3>
			<ul class="rows">{#each data.posts as i (i.id)}<li><a href="/admin/items/{encodeURIComponent(i.id)}">{i.text}</a><RelativeTime datetime={i.at} /></li>{:else}<li>None.</li>{/each}</ul>

			{#key d.source.id}
			<h3 class="label">Link cards</h3>
			<!-- reset:false, or the box jumps back to what it was when the page came. -->
			<form class="link-cards" method="POST" action="?/linkCards{qs}" use:enhance={() => async ({ update }) => update({ reset: false })}>
				<!-- An unchecked box submits nothing, so this marks the form as carrying it. -->
				<input type="hidden" name="switches" value="1" /><input type="hidden" name="id" value={d.source.id} />
				<label><input type="checkbox" name="linkCards" checked={d.linkCards} aria-describedby={d.linkCardsOffBy === 'instance' || one === 'instance' ? 'link-cards-hint' : undefined} /> Show link cards for this {one}</label>
				{#if d.linkCardsOffBy === 'instance'}<p class="field-hint" id="link-cards-hint">Off for the whole instance: switch it on there first.</p>
				{:else if one === 'instance'}<p class="field-hint" id="link-cards-hint">Counts for all its authors.</p>{/if}
				<button class="btn-secondary">Save</button>
			</form>
			<details>
				<summary>Technical details</summary>
				<form method="POST" action="?/refresh{qs}" use:enhance>
					<input type="hidden" name="commandId" value="{data.commandId}:refresh" /><input type="hidden" name="id" value={d.source.id} />
					<button class="btn-secondary">Refresh now</button> <a href="/admin/sources/{encodeURIComponent(d.source.id)}/runs">Run history</a>
				</form>
				<form method="POST" action="?/act{qs}" use:enhance>
					<input type="hidden" name="commandId" value="{data.commandId}:mode" /><input type="hidden" name="id" value={d.source.id} />
					<label for="mode">Attribution mode</label>
					<select id="mode" name="attributionMode" value={d.source.attributionMode}><option value="single_publisher">single publisher</option><option value="aggregate">aggregate</option></select>
					<button class="btn-secondary" name="verb" value="mode">Change</button>
				</form>
			</details>
			{/key}
		{:else}
			<p>Choose {data.page === 'instances' ? 'an instance' : 'a feed'} from the list.</p>
		{/if}
	</section>
</div>

<style>
	.link-cards label { display: flex; align-items: center; gap: var(--space-sm); min-height: 44px; }
</style>
