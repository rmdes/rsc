<script lang="ts">
	import type { Snippet } from 'svelte'
	import { page } from '$app/state'
	import Icon from './Icon.svelte'
	import { recall, remember } from './remember'
	import { readViews, VIEWS, VIEWS_COOKIE, VIEW_NAMES, writeViews, type Place, type View } from './views'

	// Above a timeline: how to show it. The timeline itself is `children`, which gets the view.
	// `beside`: what else stands in this row.
	let { place, beside, children }: { place: Place; beside?: Snippet; children: Snippet<[View]> } = $props()
	let chosen = $state<Partial<Record<Place, View>>>({})
	const view = $derived(chosen[place] ?? (page.data.views ?? readViews(undefined))[place])

	function choose(e: MouseEvent, to: View) {
		e.preventDefault()
		chosen[place] = to
		remember(VIEWS_COOKIE, writeViews({ ...readViews(recall(VIEWS_COOKIE)), [place]: to }))
	}
</script>

<div class="bar">
	<form method="POST" action="/look" class="segments" aria-label="How to show the posts">
		<input type="hidden" name="place" value={place} />
		<input type="hidden" name="to" value={page.url.pathname + page.url.search} />
		{#each VIEWS as v (v)}
			<button name="view" value={v} aria-pressed={v === view} title={VIEW_NAMES[v]} onclick={(e) => choose(e, v)}><Icon name={v} /><span>{VIEW_NAMES[v]}</span></button>
		{/each}
	</form>
	{@render beside?.()}
</div>
{@render children(view)}
