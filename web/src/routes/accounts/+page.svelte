<script lang="ts">
	import type { PageData } from './$types'
	let { data }: { data: PageData } = $props()
</script>

<svelte:head><title>Accounts — RSC</title></svelte:head>

<div class="lens">
	<h1>Accounts</h1>
	<p class="field-hint">Switch between accounts signed in on this browser.</p>

	<ul class="accounts">
		{#each data.accounts as account (account.id)}
			<li class:active={account.active}>
				<span class="account-email">{account.displayName}{#if account.handle}{' '}<span class="account-current">@{account.handle}</span>{/if}<span class="field-hint">{account.displayName === account.email ? '' : account.email}</span></span>
				{#if account.active}
					<span class="badge-kind on">current</span>
					<form method="POST" action="?/logoutOne"><button>Log out</button></form>
				{:else}
					<form method="POST" action="?/switch">
						<input type="hidden" name="id" value={account.id} />
						<button>Switch</button>
					</form>
				{/if}
			</li>
		{/each}
	</ul>

	<div class="account-actions">
		<a class="btn" href="/login">Add account</a>
		<form method="POST" action="/login?/logout"><button class="danger-link">Log out of all accounts</button></form>
	</div>

	<p class="field-hint">You can keep up to 3 accounts signed in on this browser.</p>
</div>

<style>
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
		font-weight: 600;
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
