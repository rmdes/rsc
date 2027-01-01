<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { opmlPath } from '#lib/channels.ts'
	import FollowedRow from '#lib/FollowedRow.svelte'
	import ProfileTop from '#lib/ProfileTop.svelte'
	import SelectFeeds from '#lib/SelectFeeds.svelte'
	import SubscribeForm from '#lib/SubscribeForm.svelte'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const own = $derived(!!data.top?.isOwner)
	const channels = $derived(data.sorted?.channels ?? [])
	const follows = $derived(new Map(data.sorted?.follows.filter((f) => f.kind === 'feed').map((f) => [f.ref, f])))
	const inChannel = (id: string) => data.feeds.filter((r) => follows.get(r.sourceId)?.channels.includes(id))
	const shown = $derived(data.chosen ? inChannel(data.chosen) : data.feeds)
	const at = $derived(`/u/${encodeURIComponent(data.handle)}/feeds`)
	const where = (q: Record<string, string | null | undefined>) => { const s = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])); return s.size ? `${at}?${s}` : at }
	// What the forms here go to, so that the channel stays chosen.
	const act = $derived(data.chosen ? `?channel=${encodeURIComponent(data.chosen)}&/` : '?/')
	// For others: what is in a channel on the profile, then the rest.
	const groups = $derived(data.shared.map((c) => ({ ...c, feeds: data.feeds.filter((r) => c.holds.includes(r.sourceId)) })))
	const rest = $derived(data.feeds.filter((r) => !groups.some((g) => g.holds.includes(r.sourceId))))
</script>

<ProfileTop top={data.top} handle={data.handle} on="feeds" title="Feeds" isWaiting={data.me?.isWaiting} {form}>
	{#if own && data.sorted}
		{#if form && 'result' in form && form.result}
			{@const r = form.result}
			<!-- unavailable and not-subscribable are one indistinguishable outcome. -->
			<p class="notice confirm" role="status">Imported: {r.localFollowed} followed, {r.active} subscribed, {r.pending} awaiting review, {r.unavailable + r.notSubscribable} unavailable, {r.capSkipped} over your subscription cap. Feeds that cannot be read show here after their first round.</p>
		{/if}
		<details class="panel" open={data.feeds.length === 0}>
			<summary>Add a feed</summary>
			<SubscribeForm id="sub-url" action="/?/subscribe" commandId={data.commandIds?.subscribe} channels={channels.filter((c) => c.kind !== 'people')} channel={data.chosen ?? ''} />
		</details>
		<details class="panel">
			<summary>Import OPML</summary>
			<form method="POST" action="{act}import" enctype="multipart/form-data" class="import-form">
				<label class="visually-hidden" for="import-opml">OPML file to import</label>
				<input id="import-opml" type="file" name="opml" accept=".opml,.xml,text/xml" required />
				<input type="hidden" name="commandId" value={data.commandIds?.import} />
				<button>Import OPML</button>
			</form>
		</details>
		{#if data.feeds.length}
			<nav class="of" aria-label="Show the feeds of">
				{#each [{ id: null, name: 'All', n: data.feeds.length }, ...channels.filter((c) => c.kind !== 'people').map((c) => ({ id: c.id, name: c.name, n: inChannel(c.id).length }))] as c (c.id)}
					<a href={where({ channel: c.id, select: data.select && 'some' })} aria-current={c.id === data.chosen ? 'page' : undefined} data-sveltekit-noscroll>{c.name} <b>{c.n}</b></a>
				{/each}
			</nav>
			{#if data.select}
				{#key `${data.chosen} ${data.select}`}
					<SelectFeeds rows={shown} {follows} {channels} all={data.select === 'all'} action="{act}many" everything={where({ channel: data.chosen, select: 'all' })} back={where({ channel: data.chosen })} />
				{/key}
			{:else}
				{#if shown.length}<p class="over"><a href={where({ channel: data.chosen, select: 'some' })} data-sveltekit-noscroll>Select<span class="visually-hidden"> several feeds</span></a></p>{/if}
				<ul class="followed">
					{#each shown as row (row.sourceId)}<FollowedRow {row} isPerson={false} own {act} follow={follows.get(row.sourceId)} {channels} {form} />{:else}<li class="timeline-empty">There is no feed in this channel.</li>{/each}
				</ul>
			{/if}
		{:else}<p class="field-hint">You subscribe to no feed yet.</p>{/if}
	{:else if own}
		<p class="field-hint"><a href="/register">Register</a> to subscribe to feeds.</p>
	{:else}
		{#each groups as g (g.opml)}
			<section>
				<h2>{g.name} <a href={opmlPath(data.handle, g.opml)} data-sveltekit-reload>OPML<span class="visually-hidden"> feed of {g.name}</span></a></h2>
				<ul class="followed">{#each g.feeds as row (row.sourceId)}<FollowedRow {row} isPerson={false} />{:else}<li class="timeline-empty">{g.holds.length ? 'Only people: they are in the OPML feed.' : 'Nothing yet.'}</li>{/each}</ul>
			</section>
		{/each}
		{#if rest.length}
			<section>
				{#if groups.length}<h2>Other feeds</h2>{/if}
				<ul class="followed">{#each rest as row (row.sourceId)}<FollowedRow {row} isPerson={false} />{/each}</ul>
			</section>
		{:else if !groups.length}<p class="field-hint">@{data.handle} subscribes to no feed yet.</p>{/if}
	{/if}
	{#if !(own && data.me?.isWaiting)}<p class="over"><a href="/u/{encodeURIComponent(data.handle)}/following.opml" data-sveltekit-reload>People and feeds as OPML</a></p>{/if}
</ProfileTop>

<style>
	section { margin-bottom: var(--space-lg); }
	h2 { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; overflow-wrap: anywhere; }
	h2 a, .over a { display: inline-flex; align-items: center; min-height: 44px; font-size: var(--text-sm); font-weight: 700; }
	.over { display: flex; justify-content: flex-end; max-width: var(--column); margin: 0; }
	.of { position: relative; display: flex; gap: 4px; margin: var(--space-md) calc(-1 * var(--space-md)) 0; padding: 4px var(--space-md); overflow-x: auto; white-space: nowrap; scrollbar-width: none; }
	.of a { display: inline-flex; flex: none; align-items: center; gap: 6px; min-height: 44px; padding: 0 13px; border-radius: var(--radius-pill); color: var(--color-secondary); font-size: var(--text-sm); text-decoration: none; }
	.of a[aria-current='page'] { background: var(--color-surface); color: var(--color-foreground); font-weight: 700; }
</style>
