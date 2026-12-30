<script lang="ts">
	import { named, type Network } from './networks.ts'

	// After posting: a ticked network got no copy, since this browser is no longer connected to it.
	let { missed }: { missed: Network[] | undefined } = $props()
</script>

{#if missed?.length}
	<p class="notice missed" role="status">No copy went to {named(missed.map((network) => ({ network })))}: this browser is no longer connected to your account{missed.length > 1 ? 's' : ''} there. <a href="/settings/networks">Connect it again</a></p>
{/if}

<style>
	a { padding-block: 15px; }
</style>
