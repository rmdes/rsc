<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import WebsiteNote from '#lib/WebsiteNote.svelte'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
</script>

<svelte:head><title>Your website — Settings — RSC</title></svelte:head>

<div class="lens">
	<h1>Your website</h1>

	{#if data.website}
		{#if data.added}<p class="notice confirm" role="status">Added. From now on you can log in with {data.website.label}.</p>{/if}
		<WebsiteNote note={form?.note ?? data.note} />
		<ul class="following-list">
			<li>
				<div>
					<strong class="site">{data.website.label}</strong>
					<p class="field-hint">Added {day(data.website.addedAt)}. {data.website.usedAt ? `Last used ${day(data.website.usedAt)}.` : 'Not used yet.'}</p>
				</div>
				<form method="POST" action="?/remove" class="unfollow-form">
					<details class="confirm-gate">
						<summary><span class="action-name">Remove</span></summary>
						<p class="consequence">Remove {data.website.label}? It can no longer log in here. Your account and posts stay.</p>
						<button type="submit">Confirm remove</button>
					</details>
				</form>
			</li>
		</ul>
		<p class="field-hint apart">Your email and password keep working. Whoever controls this website can log in as you: remove it here before you give up the domain.</p>
	{:else}
		<p>Log in to RSC with your own website instead of a password.</p>
		<WebsiteNote note={form?.note ?? data.note} />
		{#if data.offer}
			<div>
				<form method="POST" action="?/add" class="auth-form offer">
					<p>{data.offer} is verified on your profile.</p>
					<input type="hidden" name="website" value={data.offer} />
					<button>Use {data.offer} to log in</button>
				</form>
			</div>
		{/if}
		<form method="POST" action="?/add" class="auth-form">
			<div class="field">
				<label for="website">{data.offer ? 'Or another website' : 'Website'}</label>
				<input id="website" name="website" placeholder="ann.example" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="url" value={form?.website ?? ''} aria-describedby="website-hint" required />
			</div>
			<button class={data.offer ? 'outline' : ''}>Continue on your website</button>
			<p class="field-hint" id="website-hint">
				Your website asks you to confirm, then you come back here. It needs a login of its own.
				<a href="https://indiekey.id/docs" rel="noopener">IndieKey</a> gives it one.
			</p>
		</form>
		<p class="field-hint apart">Whoever controls this website can log in as you. Your email and password keep working.</p>
	{/if}

	<p class="field-hint"><a href="/settings">Back to Settings</a></p>
</div>

<style>
	.offer {
		border: 2px solid var(--color-accent);
		padding: var(--space-md);
		margin-bottom: var(--space-lg);
	}
	.offer p {
		margin: 0;
	}
	.apart {
		margin-block: var(--space-md);
	}
	.outline {
		background: none;
		color: var(--color-foreground);
		border: 2px solid var(--color-foreground);
	}
	.auth-form :is(input, button) {
		min-height: 44px;
	}
	.following-list li {
		flex-direction: column;
		align-items: stretch;
		gap: var(--space-xs);
	}
	.site {
		overflow-wrap: anywhere;
	}
</style>
