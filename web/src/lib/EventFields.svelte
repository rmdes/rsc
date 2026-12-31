<script lang="ts">
	import { zoneAt, type EventInfo, type When } from './events'

	// When and where. The clock is that of this device: only a script knows it, and without one the time is that of the
	// place, whatever its zone. was: of an event that is changed. If it was made on a clock other than this one, it keeps that.
	let { when = $bindable(), was = null }: { when: When; was?: EventInfo | null } = $props()
	const uid = $props.id()

	let js = $state(false)
	$effect(() => void (js = true))
	const had = $derived(was && was.start.length > 10 ? was.start.slice(16) : null)
	const keeps = $derived(had !== null && (!js || zoneAt(was!.start.slice(0, 10), was!.start.slice(11, 16)) !== had))
	const zone = (day: string, time: string) => (keeps ? had! : js ? zoneAt(day, time) : '')
	// Summer time can begin while it lasts: an end that is left as it was keeps its own.
	const sameEnd = $derived(!!was?.end && was.end.slice(0, 16) === `${when.endDay}T${when.endTime}`)
	const place = $derived.by(() => {
		const name = js ? Intl.DateTimeFormat().resolvedOptions().timeZone : ''
		return name.includes('/') ? name.split('/').at(-1)!.replaceAll('_', ' ') : name
	})
</script>

<div class="when">
	<fieldset>
		<legend>Starts</legend>
		<input type="date" name="day" aria-label="First day" required bind:value={when.day} />
		<input type="time" name="time" aria-label="Time it starts" bind:value={when.time} />
	</fieldset>
	<fieldset>
		<legend>Ends, if you know</legend>
		<input type="date" name="endDay" aria-label="Last day" min={when.day || undefined} bind:value={when.endDay} />
		<input type="time" name="endTime" aria-label="Time it ends" bind:value={when.endTime} />
	</fieldset>
</div>
<input type="hidden" name="zone" value={zone(when.day, when.time)} />
<input type="hidden" name="endZone" value={keeps && sameEnd ? was!.end!.slice(16) : zone(when.endDay || when.day, when.endTime)} />
<p class="hint">
	{#if keeps}Time as before{had ? ` (${had === 'Z' ? 'UTC' : `UTC${had}`})` : ', at the place'}.
	{:else if js}Time in {place}, as on this device. Other people also see their own.
	{:else}The time is that of the place.{/if}
</p>
<div class="where">
	<label for="{uid}-place">Where</label>
	<input id="{uid}-place" name="place" maxlength="200" autocomplete="off" bind:value={when.place} />
</div>

<style>
	.when { display: grid; gap: var(--space-md); }
	fieldset { display: flex; gap: var(--space-sm); min-width: 0; margin: 0; padding: 0; border: 0; }
	legend, label { padding: 0; margin-bottom: 6px; font-size: var(--text-sm); font-weight: 700; }
	input { min-width: 0; min-height: 48px; font-size: var(--text-md); }
	input[type='date'] { flex: 3; }
	input[type='time'] { flex: 2; }
	.where { display: grid; }
	.hint { margin: 0; color: var(--color-secondary); font-size: var(--text-sm); }
	@media (min-width: 768px) { .when { grid-template-columns: 1fr 1fr; } }
</style>
