<script lang="ts">
	import { enhance } from '$app/forms'
	import RelativeTime from './RelativeTime.svelte'
	import { reloadAfter } from './confirm'
	import { NETWORK_NAMES, type BlockedThere } from './networks.ts'

	let { people, action }: { people: BlockedThere[]; action: string } = $props()
</script>

<table class="table table-records">
	<thead><tr><th>Person</th><th>Network</th><th>Since</th><th>Action</th></tr></thead>
	<tbody>
		{#each people as p (p.id)}
			<tr>
				<td data-label="Person">{p.name} <span class="field-hint">{p.person}</span></td>
				<td data-label="Network">{NETWORK_NAMES[p.network]}</td>
				<td data-label="Since"><RelativeTime datetime={p.createdAt} /></td>
				<td data-label="Action">
					<form method="POST" action="{action}#said" use:enhance={reloadAfter}>
						<input type="hidden" name="id" value={p.id} />
						<button class="outline" aria-label="Lift the block on {p.name}">Lift</button>
					</form>
				</td>
			</tr>
		{/each}
	</tbody>
</table>
<p class="field-hint">Lifting a block shows nothing by itself.</p>

<style>
	td { overflow-wrap: anywhere; }
	button { min-height: 44px; }
	p { margin-top: var(--space-sm); }
</style>
