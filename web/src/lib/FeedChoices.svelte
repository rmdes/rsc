<script lang="ts">
	import { reasonText } from '#lib/feed-reasons.ts'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import type { FeedAnswer } from '#lib/types.ts'

	// What RSC found at an address: its feeds to choose from, or why there is none.
	// Works without JavaScript. Titles and addresses are strangers' text: never {@html}.
	let { answer, url, commandId, action, sourceId, channels = [] }: {
		answer: FeedAnswer
		url: string // as typed
		commandId?: string
		action: string
		sourceId?: string // the followed feed that this one takes the place of
		channels?: string[] // where it goes
	} = $props()

	const FORMAT: Record<string, string> = { rss: 'RSS', atom: 'Atom', json: 'JSON', hfeed: 'h-feed' }
	const host = $derived(URL.parse(url.includes('://') ? url : `https://${url}`)?.hostname ?? url)
	const n = $derived(answer.choices.length)
</script>

{#snippet hidden()}
	<input type="hidden" name="commandId" value={commandId} />
	<input type="hidden" name="typed" value={url} />
	{#if sourceId}<input type="hidden" name="sourceId" value={sourceId} />{/if}
	{#each channels as c (c)}<input type="hidden" name="channel" value={c} />{/each}
{/snippet}

{#if n}
	<form method="POST" {action} class="feed-choices">
		{@render hidden()}
		<fieldset>
			<legend>{host} has {n === 1 ? 'a feed' : `${n} feeds`}</legend>
			<ul>
				{#each answer.choices as c (c.url)}
					<li>
						<label>
							<input type="checkbox" name="url" value={c.url} checked={c.picked} disabled={c.reason !== null} />
							<span>
								<strong>{c.format === 'hfeed' ? 'Posts on the page' : c.title || c.url}</strong>
								{#if c.reason}
									<span class="note">{reasonText(c.reason, c.status)}</span>
								{:else}
									<span class="facts">{c.format ? FORMAT[c.format] : ''} · {c.posts} {c.posts === 1 ? 'post' : 'posts'}{#if c.newestAt}, newest <RelativeTime datetime={c.newestAt} />{/if}</span>
									{#if c.comments}<span class="note">Comments, not posts.</span>{/if}
									{#if c.samePosts}<span class="note">Same posts as a feed above. Ticking both shows each post twice.</span>{/if}
								{/if}
								<span class="address">{c.url}</span>
							</span>
						</label>
					</li>
				{/each}
			</ul>
			{#if answer.more}<p class="field-hint">This page names more feeds. RSC read the first {answer.choices.filter((c) => c.format !== 'hfeed').length}.</p>{/if}
			{#if answer.choices.some((c) => !c.reason)}
				{#if sourceId}<p class="field-hint">Old posts may go. The new feed brings those it still has.</p>{/if}
				<button>{sourceId ? 'Subscribe instead' : 'Subscribe'}</button>
			{/if}
		</fieldset>
	</form>
{:else}
	<div class="feed-choices">
		<p class="error" role="alert">{host}: {reasonText(answer.reason, answer.status)}</p>
		{#if answer.canForce && !sourceId}
			<form method="POST" {action} class="follow-form">
				{@render hidden()}
				<input type="hidden" name="url" value={url} />
				<button>Subscribe anyway</button>
			</form>
		{/if}
	</div>
{/if}

<style>
	.feed-choices { margin-bottom: var(--space-lg); }
	fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
	legend { padding: 0; font-weight: 700; overflow-wrap: anywhere; }
	ul { list-style: none; margin: 0 0 var(--space-md); padding: 0; }
	li { border-bottom: 1px solid var(--color-border); }
	label { display: flex; gap: var(--space-3); align-items: flex-start; min-height: 44px; padding: var(--space-3) 0; cursor: pointer; }
	label:has(:disabled) { cursor: default; }
	label > input { flex: none; margin-top: 0.25rem; }
	label > span { display: grid; gap: 2px; min-width: 0; font-size: var(--text-sm); overflow-wrap: anywhere; }
	.facts, .address { color: var(--color-secondary); font-size: var(--text-xs); }
	button { min-height: 44px; }
</style>
