<script lang="ts">
	import type { Outcome } from '#lib/server/subscribe-picked.ts'
	// One line for each address that was ticked.
	let { outcomes }: { outcomes: Outcome[] } = $props()
</script>

<ul class={['notice', !outcomes.some((o) => o.error) && 'confirm']} role="status">
	{#each outcomes as o (o.url)}<li>{o.url}: {o.error ?? (o.pending ? 'awaiting review' : 'subscribed')}</li>{/each}
</ul>

<style>
	ul { list-style: none; }
	li { overflow-wrap: anywhere; }
</style>
