<script lang="ts">
	import { ANSWERS, type Rsvp } from './events'

	// Whether one goes: one of four. The buttons belong to the form with this id, wherever they stand.
	let { form, goes = $bindable('') }: { form: string; goes?: Rsvp | '' } = $props()
</script>

<fieldset>
	<legend class="visually-hidden">Do you go?</legend>
	{#each ANSWERS as a (a.is)}
		<label><input class="visually-hidden" type="radio" name="answer" value={a.is} {form} bind:group={goes} /><span>{a.label}</span></label>
	{/each}
</fieldset>

<style>
	fieldset { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; margin: 0; padding: 0; border: 0; }
	label { position: relative; display: flex; flex: 1 1 auto; }
	span { display: flex; flex: 1; align-items: center; justify-content: center; min-height: 44px; padding: 0 8px; border-radius: var(--radius-pill); background: var(--color-surface); box-shadow: inset 0 0 0 1px var(--color-border); font-size: var(--text-sm); font-weight: 700; white-space: nowrap; cursor: pointer; }
	input:checked + span { background: var(--color-accent); color: var(--color-on-accent); box-shadow: none; }
	input:checked + span::before { content: '✓'; content: '✓' / ''; margin-right: 5px; }
	input:focus-visible + span { outline: 2px solid var(--color-accent); outline-offset: 2px; }
</style>
