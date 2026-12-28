<script lang="ts">
	import { enhance } from '$app/forms'
	import RelativeTime from '$lib/RelativeTime.svelte'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	type Loose = { error?: string; added?: string; lifted?: string; removedSignUps?: number; stillActive?: string[] }
	const f = $derived(form as Loose | null)
</script>

<svelte:head><title>Admin · Bans — RSC</title></svelte:head>

<h2>Bans</h2>
<p class="field-hint">These addresses cannot register. Accounts that already exist keep working.</p>

{#if f?.error}<p class="error" role="alert">{f.error}</p>{/if}
{#if f?.added}
	<p class="notice confirm" role="status">
		Banned {f.added}.{#if f.removedSignUps} Unverified sign-ups removed: {f.removedSignUps}.{/if}{#if f.stillActive?.length} Still active with a matching address: {f.stillActive.join(', ')}.{/if}
	</p>
{/if}
{#if f?.lifted}<p class="notice confirm" role="status">Lifted the ban on {f.lifted}.</p>{/if}

<form method="POST" action="?/add" class="auth-form" use:enhance>
	<!-- Enter presses a form's first submit button, even one inside a closed gate.
	     A disabled first button makes Enter do nothing, so the gate cannot be skipped. -->
	<button type="submit" disabled hidden></button>
	<div class="field">
		<label for="ban-value">Email address or domain</label>
		<input id="ban-value" name="value" placeholder="name@example.com or example.com" maxlength="320" required />
		<p class="field-hint">An address also covers its variants (name+1@…). A domain covers its subdomains. Matching sign-ups that were never verified are deleted.</p>
	</div>
	<!-- keyed: closes again after each ban, so the next one is confirmed too -->
	{#key form}
		<details class="confirm-gate">
			<summary><span class="action-name">Ban</span></summary>
			<p class="consequence">Check the spelling: a wrong domain keeps out everyone who uses it, and deleted sign-ups don't come back.</p>
			<button type="submit">Confirm ban</button>
		</details>
	{/key}
</form>

{#if data.bans.length === 0}
	<p class="notice">No bans.</p>
{:else}
	<table class="table table-records">
		<thead><tr><th>Blocked</th><th>Kind</th><th>Since</th><th>Action</th></tr></thead>
		<tbody>
			{#each data.bans as b (`${b.kind} ${b.value}`)}
				<tr>
					<td data-label="Blocked">{b.value}</td>
					<td data-label="Kind">{b.kind}</td>
					<td data-label="Since"><RelativeTime datetime={b.createdAt} /></td>
					<td data-label="Action">
						<form method="POST" action="?/lift" use:enhance>
							<input type="hidden" name="kind" value={b.kind} />
							<input type="hidden" name="value" value={b.value} />
							<button type="submit" aria-label="Lift the ban on {b.value}">Lift</button>
						</form>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}

<style>
	/* app.css gives every button a display, which beats the hidden attribute. */
	button[hidden] {
		display: none;
	}
	.action-name {
		font-weight: 600;
	}
	.consequence {
		margin: 0;
		color: var(--color-secondary);
		font-size: 0.8125rem;
	}
	.confirm-gate summary {
		cursor: pointer;
		list-style: none;
	}
	.confirm-gate summary::-webkit-details-marker {
		display: none;
	}

	/* Same gate as the other admin pages; the glyph replaces the native marker. */
	.confirm-gate summary::before {
		content: '▸';
		display: inline-block;
		margin-right: var(--space-xs);
		color: var(--color-secondary);
		transition: transform 0.15s ease;
	}

	.confirm-gate[open] summary::before {
		transform: rotate(90deg);
	}
	.confirm-gate[open] summary .action-name {
		color: var(--color-secondary);
	}
	.confirm-gate .consequence {
		margin: var(--space-sm) 0;
	}
</style>
