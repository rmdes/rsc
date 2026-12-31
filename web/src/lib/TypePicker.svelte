<script lang="ts">
	import Icon from './Icon.svelte'
	import { POST_TYPES, type TypeName } from './post-types.ts'

	// The first thing in New. `pick`: buttons that change the form below; `href`: links, as without JavaScript (both on the page /new).
	let { types, type, pick, href }: { types: TypeName[]; type: TypeName; pick?: (t: TypeName) => void; href?: (t: TypeName) => string } = $props()
</script>

<!-- Nine are three rows of three on a phone, not two of four with one left over. -->
<div class="types" style:--in-a-row={types.length === 9 ? 3 : undefined} role="group" aria-label="Type of post">
	{#each types as name (name)}
		{#snippet what()}<Icon name={POST_TYPES[name].icon} /><span>{POST_TYPES[name].label}</span>{/snippet}
		{#if pick}<!-- svelte-ignore a11y_autofocus (only the window's first focus) --><button type="button" aria-pressed={name === type} autofocus={!href && name === type} onclick={() => pick(name)}>{@render what()}</button>
		{:else}<a href={href?.(name)} aria-current={name === type ? 'true' : undefined}>{@render what()}</a>{/if}
	{/each}
</div>

<style>
	.types { display: grid; grid-template-columns: repeat(var(--in-a-row, 4), minmax(0, 1fr)); gap: 4px; padding: 4px; border-radius: var(--radius); background: var(--color-surface); }
	.types > * {
		display: grid; justify-items: center; align-content: center; gap: 3px; min-height: 58px; padding: 0; border: 0; border-radius: 11px;
		background: none; color: var(--color-secondary); font: inherit; font-size: var(--text-xs); text-decoration: none; cursor: pointer;
	}
	.types > :is(:hover, :active) { background: none; color: var(--color-foreground); }
	.types > :is([aria-pressed='true'], [aria-current]) { background: var(--color-background); color: var(--color-foreground); font-weight: 700; box-shadow: 0 1px 4px rgb(0 0 0 / 0.13); }
	@media (max-width: 767px) { .types > * { min-height: 52px; } }
	@media (min-width: 768px) { .types { grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); grid-template-columns: none; } }
</style>
