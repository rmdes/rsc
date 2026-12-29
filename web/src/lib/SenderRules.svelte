<script lang="ts">
	import { enhance } from '$app/forms'
	import EnterGuard from './EnterGuard.svelte'
	import RelativeTime from './RelativeTime.svelte'
	import { reloadAfter } from './confirm.ts'
	import { place, type Place, type ResponsesAnswer, type SenderRule } from './responses.ts'

	// Whom a member, or the admin, allows or blocks. The page holds it in #senders, where a form
	// without JavaScript comes back to its answer.
	let { rules, at, answer }: { rules: SenderRule[]; at: Place; answer: ResponsesAnswer | null } = $props()
	const mine = $derived(answer?.at === 'rules' ? answer : null)

	function subject({ action, covers, site, authorUrl }: SenderRule): string {
		if (action === 'block') return covers === 'site' ? `${site} and every host under it` : `${authorUrl} on every site`
		if (covers === 'site') return `everyone on ${site}`
		return `${authorUrl || 'pages without an author'} on ${site}`
	}
	const what = (r: SenderRule) => `the ${r.action === 'block' ? 'block on' : 'permission for'} ${subject(r)}`
</script>

{#if mine?.error}<p class="error" id="rule-error" role="alert">{mine.error}</p>{/if}
{#if mine?.done}<p class="notice confirm" role="status">{mine.done}</p>{/if}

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
						<form method="POST" action="?/removeRule&{place(at)}#senders" use:enhance={reloadAfter}>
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

<form method="POST" action="?/addRule&{place(at)}#senders" class="auth-form" use:enhance={reloadAfter}>
	<EnterGuard />
	<div class="field">
		<label for="rule-site">Allow or block a site</label>
		<input id="rule-site" name="site" placeholder="example.com" maxlength="2048" required value={mine?.site ?? ''} aria-invalid={mine?.site !== undefined ? 'true' : undefined} aria-describedby={mine?.site !== undefined ? 'rule-error rule-hint' : 'rule-hint'} />
		<p class="field-hint" id="rule-hint">Allow covers that host. Block also covers every host under it. Removing a block does not bring back what it hid.</p>
	</div>
	<button name="verb" value="allow">Allow</button>
	<!-- keyed: closes again after each rule, so the next block is confirmed too -->
	{#key answer}
		<details class="confirm-gate unfollow-form">
			<summary><span class="action-name">Block</span></summary>
			<p class="consequence">Hide everything from this site, and drop what it sends later?</p>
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
