<script lang="ts">
	import AnswerPick from './AnswerPick.svelte'
	import EventCard from './EventCard.svelte'
	import PageCard from './PageCard.svelte'
	import { takesAnswers, type Rsvp } from './events'
	import { linkText } from './link'
	import type { LookedUp } from './api'

	// What RSC found at an address, with the four answers to it. `always`: for an RSVP, also where RSC does not see an
	// event: the reader knows it is one. In a reply they are only offered.
	let { found, url, form, always = false, goes = $bindable('') }: { found: LookedUp | null; url: string; form: string; always?: boolean; goes?: Rsvp | '' } = $props()
	const card = $derived(found?.kind === 'card' ? found.card : null)
	const shown = $derived(always || (!!card?.event && takesAnswers(card.event)))
</script>

{#if card?.event}
	<EventCard event={card.event} title={card.title ?? linkText(card.url)} href={card.url} site={card.site}>
		{#if shown}<div class="in"><AnswerPick {form} bind:goes /></div>{/if}
	</EventCard>
{:else}
	{#if url}<PageCard {url} answers={false} {card} authorSrc={found?.kind === 'card' ? found.authorPhoto : null} pictureSrc={found?.kind === 'card' ? found.picture : null} />{/if}
	{#if shown}<AnswerPick {form} bind:goes />{/if}
{/if}

<style>
	.in { padding: 0 12px 12px; }
</style>
