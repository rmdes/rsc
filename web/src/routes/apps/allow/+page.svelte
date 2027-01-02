<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { NETWORK_NAMES, accountName } from '#lib/networks.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const may = $derived((right: string) => data.asks?.rights.includes(right as never) ?? false)
	// It asks only who somebody is, to log them in there.
	const login = $derived(data.asks?.rights.length === 0)
	const reads = $derived(may('read') || may('follow') || may('channels'))
	const networks = $derived(
		new Intl.ListFormat('en').format((data.copies?.networks ?? []).map((n) => (n.network === 'site' ? accountName(n.address, n.network) : NETWORK_NAMES[n.network])))
	)
</script>

<svelte:head>
	<title>{data.asks && !data.asks.rights.length ? 'Log in to another site' : 'Allow an app'} — RSC</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#snippet tick(name: string, title: string, hint?: string)}
	<label>
		<input type="checkbox" {name} checked />
		<span><strong>{title}</strong>{#if hint}<span class="field-hint">{hint}</span>{/if}</span>
	</label>
{/snippet}

<div class="lens">
	{#if data.asks && data.me}
		<h1>{#if login}Log in to {data.asks.name} as @{data.me.user.handle}?{:else}Allow {data.asks.name} to {reads ? 'use RSC' : 'post'} as @{data.me.user.handle}?{/if}</h1>
		<!-- An app can call itself anything. Its address it cannot choose. -->
		<p class="place">{data.asks.place}</p>
		{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}

		<!-- No JavaScript in between: the answer leads to another site. -->
		<form method="POST" action="?{data.query}" data-sveltekit-reload>
			<input type="hidden" name="member" value={data.me.user.id} />
			{#if login}
				<input type="hidden" name="login" value="1" />
				<p>It learns your name and the address of your profile here. It cannot post, and RSC gives it no key.</p>
			{:else}<fieldset>
				<legend class="visually-hidden">What the app may do</legend>
				{#if may('read')}{@render tick('read', 'Read your channels', 'Also who you follow, what is in For you and what you have read. It can mark posts as read.')}{/if}
				{#if may('follow') || may('channels')}{@render tick('following', 'Change what you follow', 'Follow, subscribe, and change your channels')}{/if}
				{#if may('create')}{@render tick('post', 'Post', 'Notes, articles, photos, replies, likes and more')}{/if}
				{#if may('update') || may('delete')}{@render tick('change', may('update') ? (may('delete') ? 'Change and delete posts' : 'Change posts') : 'Delete posts', 'Also those you wrote here')}{/if}
				{#if may('media')}{@render tick('pictures', 'Add pictures')}{/if}
				{#if may('create') && networks}{@render tick('networks', 'Also post to your networks', `${networks}, where you tick them in the app`)}{/if}
			</fieldset>{/if}
			{#if data.asks.other.length}<p class="field-hint other">It also asked for: {data.asks.other.join(', ')}. RSC does not give that.</p>{/if}
			<p>
				You are logged in as <strong>{data.me.user.displayName}</strong> @{data.me.user.handle}.
				<a href="?{data.query}&other" data-sveltekit-preload-data="off">Use another account</a>
			</p>
			<div class="answer">
				<button>{login ? 'Log in' : 'Allow'}</button>
				<a class="btn outline" href={data.asks.no} rel="external">Cancel</a>
			</div>
		</form>
		<p class="field-hint">You then go back to {data.asks.name}.{#if !login}{' '}You can remove the app at any time under Settings, Apps.{/if}</p>
	{:else}
		<h1>That did not work</h1>
		<p>{data.why}</p>
		{#if data.back}<p><a href={data.back} rel="external">Back to the app</a></p>{/if}
	{/if}
</div>

<style>
	h1,
	.place,
	.other {
		overflow-wrap: anywhere;
	}
	.place {
		margin: 0 0 var(--space-md);
		color: var(--color-secondary);
	}
	fieldset {
		display: grid;
		gap: var(--space-xs);
		max-width: 32rem;
		margin: 0 0 var(--space-md);
		padding: var(--space-md);
		border: 0;
		border-radius: var(--radius-lg);
		background: var(--color-surface);
	}
	label {
		display: flex;
		align-items: flex-start;
		gap: var(--space-md);
		min-height: 44px;
		padding-block: var(--space-xs);
	}
	label input {
		flex: none;
		margin-top: 0.3em;
	}
	label .field-hint {
		display: block;
	}
	.answer {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-sm);
		margin-bottom: var(--space-md);
	}
	.answer > * {
		min-height: 44px;
	}
</style>
