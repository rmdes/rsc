<script lang="ts">
	import { tagRef, type Channel, type Followed } from './channels'
	import { reasonText } from './feed-reasons'
	import { feedSite, isWeb } from './link'
	import type { FeedAnswer, FollowRow, TimelineEntry } from './types'
	import { tagPath } from '@rsc/render/src/hashtags.ts'
	import Avatar from './Avatar.svelte'
	import ChannelPicker from './ChannelPicker.svelte'
	import FeedChoices from './FeedChoices.svelte'
	import Icon from './Icon.svelte'
	import SubscribeForm from './SubscribeForm.svelte'

	// A member's own list of what they follow, with the channels it is in. All of it by forms.
	type Tag = { tag: string; author: { id: string; handle: string; displayName: string } | null; publisher: { id: string; displayName: string } | null }
	let { channels, follows, rows, tags, commandIds, form }: { channels: Channel[]; follows: Followed[]; rows: FollowRow[]; tags: Tag[]; commandIds?: { subscribe: string; import: string }; form: { sourceId?: string; works?: boolean; answer?: FeedAnswer } | null } = $props()

	type Shown = { row: FollowRow; follow: Followed }
	const shown = $derived(
		rows.flatMap((row): Shown[] => {
			const follow = follows.find((f) => (row.kind === 'local' ? f.kind === 'person' && f.ref === row.id : f.kind === 'feed' && f.ref === row.sourceId))
			return follow ? [{ row, follow }] : []
		})
	)
	const people = $derived(shown.filter((s) => s.follow.isPerson))
	const feeds = $derived(shown.filter((s) => !s.follow.isPerson))
	const own = $derived(channels.filter((c) => c.kind !== 'people'))
	const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
	const some = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)
	function holds(c: Channel): string {
		const there = follows.filter((f) => f.channels.includes(c.id)), persons = there.filter((f) => f.isPerson).length, tagged = there.filter((f) => f.kind === 'tag').length, rest = there.length - persons - tagged
		return [rest && some(rest, 'feed', 'feeds'), persons && some(persons, 'person', 'people'), tagged && some(tagged, 'tag', 'tags')].filter(Boolean).join(', ') || 'empty'
	}
	const nameOf = (row: FollowRow) => (row.kind === 'local' ? row.displayName : row.label)
	const authorOf = ({ row, follow }: Shown): TimelineEntry['author'] =>
		row.kind === 'local' ? { id: row.id, handle: row.handle, displayName: row.displayName, kind: 'local', avatar: row.avatar } : { id: row.sourceId, handle: '', displayName: row.label, kind: 'remote', logo: row.logo, person: follow.isPerson ? { name: row.label, handle: null, site: '', picture: null, profile: null } : null }
</script>

{#snippet entry(s: Shown)}
	{@const { row, follow } = s}
	<li class="entry">
		<Avatar author={authorOf(s)} />
		<div class="who">
			{#if row.kind === 'local'}<a href="/u/{row.handle}"><strong>{row.displayName}</strong></a><span class="from">@{row.handle}</span>
			{:else}
				<a href={row.url} rel="noreferrer"><strong>{row.label}</strong></a>
				<span class="from">{#if follow.isPerson}on {isWeb(row.url) ? feedSite(row.url) : ''}{:else}<Icon name="feed" />{isWeb(row.url) ? feedSite(row.url) : ''}{/if}{#if row.pending}{' '}· awaiting review{/if}</span>
				{#if row.problem}
					{@const { reason, status, lastReadAt } = row.problem}
					<details class="broken">
						<summary>not working<span class="visually-hidden">: {row.label}</span></summary>
						<p>{reasonText(reason, status)} {lastReadAt ? `Last read on ${day(lastReadAt)}.` : 'Never read.'}</p>
						<form method="POST" action="?/find">
							<input type="hidden" name="sourceId" value={row.sourceId} />
							<button>Find the feed again</button>
						</form>
					</details>
				{/if}
			{/if}
		</div>
		<ChannelPicker name={nameOf(row)} {follow} {channels}>
			{#snippet leave()}
				{#if row.kind === 'local'}
					<form method="POST" action="?/unfollow"><input type="hidden" name="target" value={row.handle} /><button class="danger-link">Unfollow</button></form>
				{:else}
					<form method="POST" action="?/unsubscribe"><input type="hidden" name="sourceId" value={row.sourceId} /><input type="hidden" name="commandId" value={row.commandId} /><button class="danger-link">Unsubscribe</button></form>
				{/if}
			{/snippet}
		</ChannelPicker>
		{#if row.kind === 'source' && form?.sourceId === row.sourceId}
			<div class="found">
				{#if form.answer}<FeedChoices answer={form.answer} url={row.url} commandId={row.commandId} action="?/replace" sourceId={row.sourceId} />
				{:else}<p class="notice confirm" role="status">{row.label} works again. New posts arrive with the next round.</p>{/if}
			</div>
		{/if}
	</li>
{/snippet}

<section>
	<h2>Channels</h2>
	<p class="field-hint">They sort what you follow. Only you see them.</p>
	<ul class="list">
		{#each channels as c (c.id)}
			<li class="channel">
				<a href="/?tab=personal&channel={encodeURIComponent(c.id)}"><strong>{c.name}</strong></a>
				<span class="from">{holds(c)}</span>
				{#if c.kind !== 'people'}
					{@const i = own.indexOf(c)}
					<form method="POST" action="?/move" class="places">
						<input type="hidden" name="id" value={c.id} />
						<button name="to" value="up" disabled={i === 0} aria-label="Move {c.name} up">↑</button>
						<button name="to" value="down" disabled={i === own.length - 1} aria-label="Move {c.name} down">↓</button>
					</form>
					<button type="button" class="more" popovertarget="ch-{c.id}" aria-label="Rename or delete {c.name}"><Icon name="more" /></button>
					<div class="post-menu" id="ch-{c.id}" popover>
						<form method="POST" action="?/rename" class="name">
							<input type="hidden" name="id" value={c.id} />
							<label for="name-{c.id}">Name</label>
							<input id="name-{c.id}" name="name" value={c.name} maxlength="60" required />
							<button>Rename</button>
						</form>
						{#if c.kind === 'own'}
							<form method="POST" action="?/drop">
								<input type="hidden" name="id" value={c.id} />
								<details class="confirm-gate">
									<summary class="danger-link">Delete</summary>
									<p class="field-hint">You still follow everything. What is only in here moves to {channels.find((x) => x.kind === 'feeds')?.name}.</p>
									<button aria-label="Confirm delete {c.name}">Confirm delete</button>
								</details>
							</form>
						{/if}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
	<form method="POST" action="?/channel" class="add">
		<label class="visually-hidden" for="new-channel">Name of a new channel</label>
		<input id="new-channel" name="name" placeholder="New channel" maxlength="60" required />
		<button>Add</button>
	</form>
</section>

<section>
	<h2>People</h2>
	{#if people.length}<ul class="list">{#each people as s (s.follow.ref)}{@render entry(s)}{/each}</ul>{:else}<p class="field-hint">You follow nobody yet.</p>{/if}
	<form method="POST" action="?/follow" class="add">
		<label class="visually-hidden" for="follow-target">Handle to follow</label>
		<input id="follow-target" name="target" placeholder="handle to follow" autocapitalize="none" required />
		<button>Follow</button>
	</form>
</section>

<section>
	<h2>Feeds</h2>
	<details class="panel" open={feeds.length === 0}>
		<summary>Add a feed</summary>
		<SubscribeForm id="sub-url" action="/?/subscribe" commandId={commandIds?.subscribe} channels={own} />
	</details>
	{#if feeds.length}<ul class="list">{#each feeds as s (s.follow.ref)}{@render entry(s)}{/each}</ul>{:else}<p class="field-hint">You follow no feed yet.</p>{/if}
	<details class="panel">
		<summary>Import OPML</summary>
		<form method="POST" action="?/import" enctype="multipart/form-data" class="import-form">
			<label class="visually-hidden" for="import-opml">OPML file to import</label>
			<input id="import-opml" type="file" name="opml" accept=".opml,.xml,text/xml" required />
			<input type="hidden" name="commandId" value={commandIds?.import} />
			<button>Import OPML</button>
		</form>
	</details>
</section>

{#if tags.length}
	<section>
		<h2>Tags</h2>
		<p class="field-hint">Only you see these.</p>
		<ul class="list">
			{#each tags as t (tagRef(t))}
				{@const follow = follows.find((f) => f.kind === 'tag' && f.ref === tagRef(t))}
				{@const query = t.author ? `?author=${encodeURIComponent(t.author.handle)}` : t.publisher ? `?publisher=${encodeURIComponent(t.publisher.id)}` : ''}
				<li class="entry tag">
					<div class="who"><a href={tagPath(t.tag) + query}><strong>#{t.tag}</strong></a><span class="from">from {t.author?.displayName ?? t.publisher?.displayName ?? 'everybody'}</span></div>
					{#if follow}
						<ChannelPicker name="#{t.tag}" {follow} {channels}>
							{#snippet leave()}
								<form method="POST" action="?/untag">
									<input type="hidden" name="tag" value={t.tag} />
									{#if t.author}<input type="hidden" name="author" value={t.author.handle} />{:else if t.publisher}<input type="hidden" name="publisher" value={t.publisher.id} />{/if}
									<button class="danger-link">Unfollow</button>
								</form>
							{/snippet}
						</ChannelPicker>
					{/if}
				</li>
			{/each}
		</ul>
	</section>
{/if}

<style>
	section { max-width: var(--column); margin: 0 0 var(--space-xl); }
	h2 { margin: 0 0 var(--space-xs); }
	.list { list-style: none; margin: 0; padding: 0; }
	.entry { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 4px 12px; align-items: center; min-height: 64px; border-bottom: 1px solid var(--color-border); }
	.tag { grid-template-columns: minmax(0, 1fr) auto; }
	.who { overflow-wrap: anywhere; line-height: 1.3; }
	.who > a { display: block; padding-top: 8px; color: inherit; text-decoration: none; }
	.who > a:hover, .channel > a:hover { text-decoration: underline; }
	.from { color: var(--color-secondary); font-size: var(--text-sm); }
	.who .from { display: inline-flex; align-items: center; gap: 4px; padding-bottom: 8px; }
	.from :global(.icon) { flex: none; width: 14px; height: 14px; }
	.channel { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; gap: 0 8px; align-items: center; min-height: 56px; border-bottom: 1px solid var(--color-border); }
	.channel > a { padding: 11px 0; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
	.channel > .from { text-align: end; }
	.places { display: flex; margin: 0; }
	.places button, .more { display: inline-flex; align-items: center; justify-content: center; width: 44px; min-height: 44px; padding: 0; border: 0; background: none; color: var(--color-secondary); font-weight: 400; }
	.places button:disabled { opacity: 0.3; }
	.more :global(.icon) { stroke-width: 3.5; }
	.add { display: flex; gap: var(--space-sm); margin: var(--space-md) 0 0; }
	.add input { flex: 1; min-width: 0; }
	.name { display: grid; gap: 6px; margin: 0; padding: 6px 10px 10px; }
	.post-menu form { margin: 0; }
	.post-menu p { margin: 0 10px 6px; }
	.broken { grid-column: 1 / -1; }
	.broken summary { display: list-item; min-height: 44px; align-content: center; cursor: pointer; font-size: var(--text-sm); }
	.broken p { max-width: 24rem; margin: 0 0 var(--space-sm); }
	.found { grid-column: 1 / -1; margin: var(--space-sm) 0; }
	@media (max-width: 480px) {
		.channel { grid-template-columns: minmax(0, 1fr) auto auto; }
		.channel > .from { grid-column: 1; grid-row: 2; margin-top: -8px; padding-bottom: 8px; text-align: start; }
		.channel > .places, .channel > .more { grid-row: 1 / 3; }
	}
</style>
