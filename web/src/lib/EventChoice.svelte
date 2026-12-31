<script lang="ts">
	import EventCard from './EventCard.svelte'
	import { ANSWERS, isOver, type Rsvp } from './events'
	import { linkText } from './link'
	import type { PageCardInfo } from './types'

	// What a reply is about when that page is an event: whether one goes, with or without words. The buttons belong
	// to the form with this id, wherever they stand.
	let { card, form, goes = $bindable('') }: { card: PageCardInfo; form: string; goes?: Rsvp | '' } = $props()
</script>

{#if card.event}
	<EventCard event={card.event} title={card.title ?? linkText(card.url)} href={card.url} site={card.site}>
		{#if !isOver(card.event)}
			<fieldset>
				<legend class="visually-hidden">Do you go?</legend>
				{#each ANSWERS as a (a.is)}
					<label><input class="visually-hidden" type="radio" name="answer" value={a.is} {form} bind:group={goes} /><span>{a.label}</span></label>
				{/each}
			</fieldset>
		{/if}
	</EventCard>
{/if}

<style>
	fieldset { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; margin: 0; padding: 0 12px 12px; border: 0; }
	label { position: relative; display: flex; flex: 1 1 auto; }
	span { display: flex; flex: 1; align-items: center; justify-content: center; min-height: 44px; padding: 0 8px; border-radius: var(--radius-pill); background: var(--color-surface); box-shadow: inset 0 0 0 1px var(--color-border); font-size: var(--text-sm); font-weight: 700; white-space: nowrap; cursor: pointer; }
	input:checked + span { background: var(--color-accent); color: var(--color-on-accent); box-shadow: none; }
	input:checked + span::before { content: '✓'; content: '✓' / ''; margin-right: 5px; }
	input:focus-visible + span { outline: 2px solid var(--color-accent); outline-offset: 2px; }
</style>
