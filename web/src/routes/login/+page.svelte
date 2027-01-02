<script lang="ts">
	import type { PageData, ActionData } from './$types'

	import { drafts } from '#lib/drafts.svelte.ts'
	import WebsiteNote from '#lib/WebsiteNote.svelte'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	// Not while other accounts are signed in here: the drafts may be theirs.
	const waiting = $derived(data.accounts?.length ? 0 : drafts.elsewhere)
</script>

<svelte:head><title>Log in — RSC</title></svelte:head>

<div class="lens">
	<h1>Log in</h1>

	{#if data.waits === 'app'}<p class="notice">An app wants to use RSC as you. Log in first; you then see what it asks.</p>
	{:else if data.waits === 'share'}<p class="notice">Log in first. The page you shared then opens in New.</p>{/if}
	{#if waiting}<p class="notice">{waiting === 1 ? '1 draft waits' : `${waiting} drafts wait`} until you log in again.</p>{/if}
	{#if data.resetDone}<p class="notice">Password reset — log in with your new password.</p>{/if}
	{#if form?.magicSent}<p class="notice">Check your inbox for a login link.</p>{/if}
	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}

	<form method="POST" action="?/login" class="auth-form">
		<label class="visually-hidden" for="login-email">Email</label>
		<input id="login-email" name="email" type="email" placeholder="email" autocomplete="email" required />
		<label class="visually-hidden" for="login-password">Password</label>
		<input id="login-password" name="password" type="password" placeholder="password" autocomplete="current-password" required />
		<button>Log in</button>
	</form>

	{#if data.mailEnabled}
		<p class="auth-note"><a href="/forgot">Forgot your password?</a></p>

		<form method="POST" action="?/magic" class="auth-form other">
			<label for="magic-email">Or by email link</label>
			<input id="magic-email" name="email" type="email" placeholder="email" autocomplete="email" required />
			<button class="outline">Email me a login link</button>
		</form>
	{/if}

	<form method="POST" action="?/website" class="auth-form other" id="website">
		<label for="login-website">Or with your website</label>
		<WebsiteNote note={form?.websiteNote ?? data.websiteNote} />
		<input id="login-website" name="website" placeholder="ann.example" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="url" value={form?.website ?? ''} required />
		<button class="outline">Continue on your website</button>
		<p class="field-hint">For members who added their website under Settings.</p>
	</form>

	{#if data.mailEnabled && data.registrationOpen}<p class="auth-note">No account yet? <a href="/register">Register</a>.</p>{/if}
</div>

<style>
	/* Three ways in, each under its own rule. */
	.other {
		margin-top: var(--space-md);
		padding-top: var(--space-md);
		border-top: 1px solid var(--color-border);
	}
	.other label {
		font-weight: 700;
	}
	.auth-form :is(input, button) {
		min-height: 44px;
	}
</style>
