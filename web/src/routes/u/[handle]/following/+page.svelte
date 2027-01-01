<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { tagPath } from '@rsc/render/src/hashtags.ts'
	import { tagRef } from '#lib/channels.ts'
	import ChannelPicker from '#lib/ChannelPicker.svelte'
	import FollowedRow from '#lib/FollowedRow.svelte'
	import ProfileTop from '#lib/ProfileTop.svelte'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const own = $derived(!!data.top?.isOwner)
	const member = $derived(!!data.me && !data.me.isAnonymous)
	const followOf = (kind: 'feed' | 'person' | 'tag', ref: string) => data.sorted?.follows.find((f) => f.kind === kind && f.ref === ref)
</script>

<ProfileTop top={data.top} handle={data.handle} on="following" title="Following" isWaiting={data.me?.isWaiting} {form}>
	{#if own}
		<form method="POST" action="?/follow" class="add-one">
			<label class="visually-hidden" for="follow-target">Name of somebody here</label>
			<input id="follow-target" name="target" placeholder="name of somebody here" autocapitalize="none" required />
			<button>Follow</button>
		</form>
	{/if}
	<ul class="followed">
		{#each data.people as row (row.kind === 'local' ? row.id : row.sourceId)}
			{#if own}
				<FollowedRow {row} isPerson own follow={row.kind === 'local' ? followOf('person', row.id) : followOf('feed', row.sourceId)} channels={data.sorted?.channels} {form} />
			{:else}
				<FollowedRow {row} isPerson>
					{#snippet button()}
						{#if row.kind === 'local'}
							{@const does = !!data.follows?.handles.includes(row.handle)}
							{#if row.handle === data.me?.user.handle}<span class="you">You</span>
							{:else}<form method="POST" action={does ? '?/unfollow' : '?/follow'}><input type="hidden" name="target" value={row.handle} /><button class:outline={does}>{#if does}Following<span class="visually-hidden"> {row.displayName}. Press to unfollow</span>{:else}Follow<span class="visually-hidden"> {row.displayName}</span>{/if}</button></form>{/if}
						{:else if member}
							{@const does = !!data.follows?.feeds.includes(row.sourceId)}
							<form method="POST" action={does ? '?/unsubscribe' : '?/join'}><input type="hidden" name={does ? 'sourceId' : 'url'} value={does ? row.sourceId : row.url} /><button class:outline={does}>{#if does}Following<span class="visually-hidden"> {row.label}. Press to unfollow</span>{:else}Follow<span class="visually-hidden"> {row.label}</span>{/if}</button></form>
						{/if}
					{/snippet}
				</FollowedRow>
			{/if}
		{:else}
			<li class="timeline-empty">{own ? 'You follow nobody yet.' : `@${data.handle} follows nobody yet.`}</li>
		{/each}
	</ul>

	{#if data.tags?.length}
		<section>
			<h2>Tags</h2>
			<p class="field-hint">Only you see these.</p>
			<ul class="followed">
				{#each data.tags as t (tagRef(t))}
					{@const follow = followOf('tag', tagRef(t))}
					{@const query = t.author ? `?author=${encodeURIComponent(t.author.handle)}` : t.publisher ? `?publisher=${encodeURIComponent(t.publisher.id)}` : ''}
					<li class="tag">
						<span><a href={tagPath(t.tag) + query}><strong>#{t.tag}</strong></a> <small>from {t.author?.displayName ?? t.publisher?.displayName ?? 'everybody'}</small></span>
						{#if follow && data.sorted}
							<ChannelPicker name="#{t.tag}" {follow} channels={data.sorted.channels}>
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
</ProfileTop>

<style>
	section { margin-top: var(--space-xl); }
	h2 { margin: 0; }
	form { margin: 0; }
	.you, small { color: var(--color-secondary); font-size: var(--text-sm); }
	.tag { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 56px; border-bottom: 1px solid var(--color-border); overflow-wrap: anywhere; }
</style>
