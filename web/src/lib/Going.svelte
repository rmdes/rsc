<script lang="ts">
	import Avatar from './Avatar.svelte'
	import { ANSWERS, type Goer } from './events'
	import { isWeb } from './link'

	// Who goes to an event, with their site beside those from elsewhere. Every word of those is a stranger's: text only.
	// One of a cancelled event names them too, folded: their sites are told of it, and look here for the link to them.
	let { goes, cancelled = false }: { goes: Goer[]; cancelled?: boolean } = $props()
	const groups = $derived(ANSWERS.map((a) => ({ ...a, people: goes.filter((g) => g.answer === a.is) })).filter((g) => g.people.length > 0))
	const authorOf = (g: Goer) => ({ id: '', displayName: g.name, handle: g.member?.handle ?? '', avatar: g.member?.avatar ?? null, kind: g.member ? ('local' as const) : ('remote' as const), person: g.member ? null : { name: g.name, handle: null, site: g.site!, picture: g.picture, profile: null } })
</script>

{#snippet people(list: Goer[])}
	<ul>
		{#each list as g (g.url + (g.words?.id ?? ''))}
			<li>
				<Avatar author={authorOf(g)} />
				<span>
					{#if g.member}<a href={g.url}>{g.name}</a>{:else if isWeb(g.url)}<a href={g.url} rel="nofollow noopener">{g.name}</a> <small>{g.site}</small>{:else}{g.name}{/if}
					{#if g.words}<a class="words" href="/post/{encodeURIComponent(g.words.id)}">{g.words.text}</a>{/if}
				</span>
			</li>
		{/each}
	</ul>
{/snippet}

{#if goes.length > 0}
	<div class="going">
		{#if cancelled}
			<details><summary>{goes.length} had answered</summary>{@render people(goes)}</details>
		{:else}
			{#each groups as { is, label, people: list } (is)}
				{#if is === 'no'}<details><summary>{list.length} can’t go</summary>{@render people(list)}</details>
				{:else}<section><h3>{label} <span>{list.length}</span></h3>{@render people(list)}</section>{/if}
			{/each}
		{/if}
	</div>
{/if}

<style>
	.going { display: grid; gap: var(--space-md); }
	h3 { margin: 0 0 var(--space-sm); font-size: var(--text-md); }
	h3 span { color: var(--color-secondary); font-weight: 400; }
	ul { display: flex; flex-wrap: wrap; gap: 10px 20px; margin: 0; padding: 0; list-style: none; }
	li { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 32px; overflow-wrap: anywhere; }
	li :global(.avatar) { flex: none; width: 32px; height: 32px; font-size: var(--text-sm); }
	li span { min-width: 0; }
	li a { color: inherit; text-decoration: none; }
	li a:hover { text-decoration: underline; }
	.words { display: block; color: var(--color-secondary); font-size: var(--text-sm); }
	small { color: var(--color-secondary); font-size: var(--text-sm); }
	summary { display: inline-flex; align-items: center; min-height: 44px; color: var(--color-accent); font-size: var(--text-sm); text-decoration: underline; cursor: pointer; }
	details[open] summary { margin-bottom: var(--space-sm); }
</style>
