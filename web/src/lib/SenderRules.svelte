<script lang="ts">
	import { enhance } from '$app/forms'
	import EnterGuard from './EnterGuard.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import Said from './Said.svelte'
	import { reloadAfter } from './confirm.ts'
	import { place, type Place, type ResponsesAnswer, type SenderRule } from './responses.ts'

	// Whom a member, or the admin, allows or blocks. `held`: everything waits, whoever is allowed.
	let { rules, at, held = false, admin = false, answer }: { rules: SenderRule[]; at: Place; held?: boolean; admin?: boolean; answer: ResponsesAnswer | null } = $props()
	const mine = $derived(answer?.at === 'rules' ? answer : null)

	function subject({ action, covers, site, authorUrl }: SenderRule): string {
		if (action === 'block') return covers === 'site' ? `${site} and every host under it` : `${authorUrl} on every site`
		if (covers === 'site') return `everyone on ${site}`
		return `${authorUrl || 'pages without an author'} on ${site}`
	}
	const what = (r: SenderRule) => `the ${r.action === 'block' ? 'block on' : 'permission for'} ${subject(r)}`
</script>

<Said {answer} at="rules" />

{#if rules.length === 0}
	<p class="notice">No rules yet.</p>
{:else}
	<table class="table table-records">
		<thead><tr><th>Sender</th><th>Rule</th><th>Since</th><th>Action</th></tr></thead>
		<tbody>
			{#each rules as r (r.id)}
				<tr>
					<td data-label="Sender">{subject(r)}</td>
					<td data-label="Rule">{r.action === 'block' ? 'blocked' : 'allowed'}</td>
					<td data-label="Since"><RelativeTime datetime={r.createdAt} /></td>
					<td data-label="Action">
						<form method="POST" action="?/removeRule&{place(at)}#said" use:enhance={reloadAfter}>
							<input type="hidden" name="id" value={r.id} />
							<input type="hidden" name="what" value={what(r)} />
							<button aria-label="Remove {what(r)}">Remove</button>
						</form>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}

<form method="POST" action="?/addRule&{place(at)}#said" class="auth-form" use:enhance={reloadAfter}>
	<EnterGuard />
	<div class="field">
		<label for="rule-site">Allow or block a site</label>
		<input id="rule-site" name="site" placeholder="example.com" maxlength="2048" required value={mine?.site ?? ''} aria-invalid={mine?.site !== undefined ? 'true' : undefined} aria-describedby={mine?.site !== undefined ? 'said rule-hint' : 'rule-hint'} />
		<p class="field-hint" id="rule-hint">Allow shows what waits from that host and what it sends later{admin ? ', for members who accept them' : ''}. It covers that host only; Block also covers every host under it.{held ? ' While you hold everything, allowed sites wait too.' : ''} Removing a block does not bring back what it hid.</p>
	</div>
	<button name="verb" value="allow">Allow</button>
	<!-- keyed: closes again after each rule, so the next block is confirmed too -->
	{#key answer}
		<details class="confirm-gate unfollow-form">
			<summary><span class="action-name">Block</span></summary>
			<p class="consequence">Hide every interaction from this site, and drop what it sends later? What comes by feed stays.</p>
			<button name="verb" value="block">Confirm block</button>
		</details>
	{/key}
</form>

<style>
	button,
	summary {
		min-height: 44px;
	}
	summary {
		display: flex;
		align-items: center;
	}
	form.auth-form {
		align-items: flex-start;
		margin-top: var(--space-md);
	}
	.field {
		width: 100%;
	}
</style>
