<script lang="ts">
	import { enhance } from '$app/forms'
	import type { ApiKeySummary } from './api'

	// The keys of a member (/settings/api-keys) or of an administrator (/admin/api-keys).
	let { keys, form, options, placeholder, admin = false }: {
		keys: ApiKeySummary[]
		form: { error?: string; createdKey?: string; createdName?: string | null } | null
		options: readonly { formKey: string; label: string }[]
		placeholder: string
		admin?: boolean
	} = $props()

	function formatDate(iso: string): string {
		return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
	}

	function permissionText(permissions: Record<string, string[]> | null): string {
		if (!permissions) return '—'
		const parts = Object.entries(permissions).flatMap(([resource, actions]) => actions.map((a) => `${resource}:${a}`))
		return parts.length ? parts.join(', ') : '—'
	}
</script>

{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}

{#if form?.createdKey}
	<p class="notice confirm" role="status">
		<strong>{form.createdName ?? 'New key'}</strong> created. Copy it now — it won't be shown again:
		<br />
		<code class="key-value">{form.createdKey}</code>
	</p>
{/if}

{#if keys.length === 0}
	<p class="subnav">No {admin ? 'admin ' : ''}API keys yet.</p>
{:else}
	<ul class="following-list">
		{#each keys as key (key.id)}
			<li>
				<div class="key-row">
					<span class="key-name">{key.name ?? '(unnamed)'}</span>
					<span class="field-hint">{key.start ?? (admin ? 'rsc_admin_' : 'rsc_')}… · created {formatDate(key.createdAt)} · {permissionText(key.permissions)}</span>
				</div>
				<form method="POST" action="?/revoke" class="unfollow-form" use:enhance>
					<input type="hidden" name="id" value={key.id} />
					<details class="confirm-gate">
						<summary><span class="action-name">Revoke</span></summary>
						<p class="consequence">Revoke "{key.name ?? '(unnamed)'}"? Anything using it will stop working immediately.</p>
						<button type="submit" aria-label="Confirm revoke — {key.name ?? '(unnamed)'}">Confirm revoke</button>
					</details>
				</form>
			</li>
		{/each}
	</ul>
{/if}

<svelte:element this={admin ? 'h3' : 'h2'}>Create a new key</svelte:element>
<form method="POST" action="?/create" class="auth-form" use:enhance>
	<div class="field">
		<label for="api-key-name">Name</label>
		<input id="api-key-name" name="name" {placeholder} maxlength="32" required />
		<p class="field-hint">Helps you tell keys apart later — not shown to anyone else.</p>
	</div>
	<fieldset class="permissions-field">
		<legend>Permissions</legend>
		{#each options as opt (opt.formKey)}
			<label class="permission-option">
				<input type="checkbox" name={opt.formKey} />
				{opt.label}
			</label>
		{/each}
	</fieldset>
	<button>Create key</button>
</form>

<style>
	.key-value {
		display: inline-block;
		margin-top: var(--space-xs);
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		font-size: 0.9em;
		background: var(--color-muted);
		padding: 2px 6px;
		border-radius: var(--radius);
		overflow-wrap: anywhere;
	}

	.following-list li {
		flex-direction: column;
		align-items: stretch;
		gap: var(--space-xs);
	}

	.key-row {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.key-name {
		font-weight: 700;
	}

	fieldset.permissions-field {
		display: flex;
		flex-direction: column;
		gap: var(--space-xs);
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		padding: var(--space-sm) var(--space-md);
		margin: 0;
	}

	fieldset.permissions-field legend {
		font-size: var(--text-xs);
		color: var(--color-secondary);
		padding: 0 var(--space-xs);
	}

	.permission-option {
		display: flex;
		align-items: center;
		gap: var(--space-xs);
		font-size: var(--text-sm);
	}
</style>
