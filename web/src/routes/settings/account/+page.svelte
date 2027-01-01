<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { leave } from '#lib/leave.ts'
	import UsernameField from '#lib/UsernameField.svelte'
	let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<svelte:head><title>Account — Settings — RSC</title></svelte:head>

{#if form?.error && !form.field}<p class="error" role="alert">{form.error}</p>{:else if data.saved && !form}<p class="notice confirm" role="status">Username saved.</p>{/if}
<form method="POST" action="?/save" class="auth-form">
	<UsernameField value={form?.handle ?? data.me?.user.handle ?? ''} error={form?.field ? form.error : undefined} />
	<button class="save">Save username</button>
</form>

<section class="on-browser">
	<h2>Accounts on this browser</h2>
	<p class="field-hint">Switch here, or from the menu under your name.</p>

	<ul class="accounts">
		{#each data.accounts as account (account.id)}
			<li class:active={account.active}>
				<span class="account-email">{account.displayName}{#if account.handle}{' '}<span class="account-current">@{account.handle}</span>{/if}<span class="field-hint">{account.displayName === account.email ? '' : account.email}</span></span>
				{#if account.active}
					<span class="badge-kind on">current</span>
					<form method="POST" action="?/logoutOne" onsubmit={(e) => leave(e, data.me ? [data.me.user.id] : [])}><button>Log out</button></form>
				{:else}
					<form method="POST" action="?/switch" onsubmit={leave}>
						<input type="hidden" name="id" value={account.id} />
						<button>Switch</button>
					</form>
				{/if}
			</li>
		{/each}
	</ul>

	<div class="account-actions">
		<a class="btn" href="/login">Add account</a>
		<form method="POST" action="/login?/logout" onsubmit={(e) => leave(e, 'all')}><button class="danger-link">Log out of all accounts</button></form>
	</div>

	<p class="field-hint">You can keep up to 3 accounts signed in on this browser.</p>
</section>

<style>
	.save { align-self: flex-start; min-height: 44px; }
	.on-browser { display: grid; gap: var(--space-md); margin-top: var(--space-lg); border-top: 1px solid var(--color-border); padding-top: var(--space-lg); }
	.accounts {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-sm);
	}

	.accounts li {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-sm);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
		padding: var(--space-sm) var(--space-md);
	}

	/* Current-account marker: border + badge together (never color alone),
	   same pairing as .post.remote's left-border + kind badge. */
	.accounts li.active {
		border-left: 3px solid var(--color-accent);
	}

	.account-email {
		font-weight: 700;
		overflow-wrap: anywhere;
		margin-right: auto;
		min-width: 0;
	}

	.account-email .field-hint {
		display: block;
		font-weight: 400;
	}

	/* Compact row buttons (Switch / Log out), matching the density of
	   .follow-form/.unfollow-form's inline actions rather than full-size
	   page buttons. */
	.accounts button {
		padding: 6px 14px;
	}

	.account-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-md);
	}

	.btn {
		text-decoration: none;
	}
</style>
