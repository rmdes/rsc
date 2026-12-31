<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import Avatar from '#lib/Avatar.svelte'
	import UsernameField from '#lib/UsernameField.svelte'
	import VerifiedMark from '#lib/VerifiedMark.svelte'
	import { linkText } from '#lib/link.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const me = $derived(data.me)
	// What was typed or imported wins over what is saved.
	const values = $derived(
		form?.values ??
			(data.profile && me
				? { ...data.profile, displayName: me.user.displayName, links: data.profile.links.map((l) => l.url).join('\n'), pictureUrl: '', removePicture: false, website: '', tried: '', importedPicture: '' }
				: null)
	)
	const draft = $derived(form?.draft)

	// Enter clicks the form's first button, which cannot tell the server where the cursor was.
	function onEnter(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		event.preventDefault()
		const action = document.activeElement?.id === 'settings-website' ? 'import' : 'saveProfile'
		const theForm = event.currentTarget.form
		theForm?.requestSubmit(theForm.querySelector<HTMLButtonElement>(`button[formaction="?/${action}"]`))
	}

	const described = (field: string, hint: boolean) =>
		[hint && `settings-${field}-hint`, form?.field === field && `settings-${field}-error`].filter(Boolean).join(' ') || undefined
	const invalid = (field: string) => (form?.field === field ? 'true' : undefined)
</script>

<svelte:head><title>Settings — RSC</title></svelte:head>

{#snippet problem(field: string)}
	{#if form?.field === field}<p class="field-error" id="settings-{field}-error">{form.error}</p>{/if}
{/snippet}

{#snippet line(field: 'displayName' | 'role' | 'pronouns' | 'place', label: string, value: string, hint = '', required = false)}
	<div class="field">
		<label for="settings-{field}">{label}</label>
		<input id="settings-{field}" name={field} {value} {required} aria-invalid={invalid(field)} aria-describedby={described(field, !!hint)} />
		{#if hint}<p class="field-hint" id="settings-{field}-hint">{hint}</p>{/if}
		{@render problem(field)}
	</div>
{/snippet}

	{#if form?.error}
		<p class="error" role="alert">
			{#if form.field}<a href="#settings-{form.field}">{form.error}</a>{:else}{form.error}{/if}
		</p>
	{:else if data.saved && !form}
		<p class="notice confirm" role="status">Profile saved.</p>
	{/if}

	{#if me?.isAnonymous}
		<form method="POST" action="?/save" class="auth-form">
			<UsernameField value={form?.handle ?? me.user.handle} error={form?.field === 'handle' ? form.error : undefined} />
			{@render line('displayName', 'Display name', form?.displayName ?? me.user.displayName, 'Shown next to your posts. Anything you like.')}
			<button>Save</button>
		</form>
	{:else}
		{#if values}
			<form method="POST" action="?/saveProfile" class="auth-form profile-form">
				<!-- Browsers answer Enter with a form's first button. -->
				<button class="visually-hidden" formaction="?/enter" tabindex="-1" aria-hidden="true" onclick={onEnter}>Continue</button>
				<input type="hidden" name="tried" value={values.tried} />
				<input type="hidden" name="importedPicture" value={values.importedPicture} />

				<div class="import">
					<div class="field">
						<label for="settings-website">Import from my website</label>
						<div class="row">
							<input id="settings-website" name="website" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="example.com" value={values.website} aria-invalid={invalid('website')} aria-describedby={described('website', true)} />
							<button formaction="?/import" formnovalidate>Import</button>
						</div>
						<p class="field-hint" id="settings-website-hint">
							Reads the h-card on that page and fills in this form. Address, birthday, phone and email are left out.
						</p>
						{@render problem('website')}
					</div>
					{#if draft}
						<p class="notice confirm" role="status">
							{#if draft.found === 'links'}No h-card on that page, but these links.{/if}
							From {draft.from}. Nothing is saved yet.
						</p>
					{/if}
				</div>

				<h2>Profile</h2>
				{@render line('displayName', 'Display name', values.displayName, 'Shown next to your posts. Anything you like.', true)}

				<div class="field">
					<div class="picture-row">
						{#if draft?.preview}
							<img class="picture" src={draft.preview} alt="Imported, not saved yet" width="96" height="96" />
						{:else if data.picture}
							<img class="picture" src={data.picture} alt={me?.user.displayName ?? ''} width="96" height="96" />
						{:else if me}
							<span class="letter"><Avatar author={me.user} /></span>
						{/if}
						<div class="field">
							<label for="settings-pictureUrl">Picture address</label>
							<input id="settings-pictureUrl" name="pictureUrl" inputmode="url" autocapitalize="none" spellcheck="false" value={values.pictureUrl} aria-invalid={invalid('pictureUrl')} aria-describedby={described('pictureUrl', true)} />
							<p class="field-hint" id="settings-pictureUrl-hint">
								{#if values.removePicture}
									"Remove picture" is ticked. Saving removes your picture, whatever the address.
								{:else if draft?.preview}
									The picture shown is the one at this address. If you change the address, Save takes that one. Empty it to keep the picture you have.
								{:else if values.pictureUrl.trim()}
									Not shown yet: when you save, the picture at this address replaces the one shown here.
								{:else}
									An https address. When you save, it replaces the picture shown here. Leave empty to keep that one.
								{/if}
							</p>
							{@render problem('pictureUrl')}
						</div>
					</div>
					{#if data.picture || values.removePicture}
						<label class="check" for="settings-removePicture">
							<input type="checkbox" id="settings-removePicture" name="removePicture" checked={values.removePicture} />
							Remove picture
						</label>
					{/if}
				</div>

				<div class="field">
					<label for="settings-bio">Bio</label>
					<textarea id="settings-bio" name="bio" rows="5" value={values.bio} aria-invalid={invalid('bio')} aria-describedby={described('bio', true)}></textarea>
					<p class="field-hint" id="settings-bio-hint">Plain text, up to 500 characters.</p>
					{@render problem('bio')}
				</div>
				{@render line('role', 'Job title', values.role)}
				<div class="row">
					{@render line('pronouns', 'Pronouns', values.pronouns)}
					{@render line('place', 'Place', values.place)}
				</div>
				<div class="field">
					<label for="settings-links">Links, one per line</label>
					<textarea id="settings-links" name="links" rows="4" inputmode="url" autocapitalize="none" spellcheck="false" value={values.links} aria-invalid={invalid('links')} aria-describedby={described('links', true)}></textarea>
					<p class="field-hint" id="settings-links-hint">Up to 10 full addresses, starting with https://.</p>
					{@render problem('links')}
				</div>
				{#if data.profile?.links.length}
					<ul class="links" aria-label="Saved links">
						{#each data.profile.links as link (link.url)}
							<li>{linkText(link.url)} {#if link.verified}<VerifiedMark />{:else}<span class="unverified">not verified</span>{/if}</li>
						{/each}
					</ul>
				{/if}
				{#if me}
					<p class="field-hint">
						A link is marked verified while its page links back to your profile. Put this on that page, then save your
						profile again. RSC looks right away; reload this page after a moment to see the mark.
						<code>{`<a rel="me" href="${data.origin}/u/${me.user.handle}">@${me.user.handle}</a>`}</code>
					</p>
				{/if}
				<button class="save" formaction="?/saveProfile">Save profile</button>
			</form>
		{:else}
			<p class="error">Your profile could not be loaded. Reload this page in a moment.</p>
		{/if}
	{/if}

<style>
	.profile-form {
		max-width: 44rem;
		gap: var(--space-md);
	}
	.profile-form h2 {
		margin: var(--space-sm) 0 0;
	}
	.profile-form input:not([type='checkbox']),
	.profile-form button:not(.visually-hidden) {
		min-height: 44px;
	}
	.save {
		align-self: flex-start;
	}
	.import {
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		padding: var(--space-md);
	}
	.import .notice {
		margin: var(--space-3) 0 0;
	}
	.row,
	.picture-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}
	.row > :global(.field),
	.row > input {
		flex: 1 1 12rem;
		min-width: 0;
	}
	.picture-row > .field {
		flex: 1 1 14rem;
		min-width: 0;
	}
	.picture {
		display: block;
		object-fit: cover;
	}
	.letter :global(.avatar) {
		width: 6rem;
		height: 6rem;
		font-size: var(--text-3xl);
	}
	.check {
		display: inline-flex;
		align-items: center;
		align-self: flex-start;
		gap: var(--space-sm);
		min-height: 44px;
		cursor: pointer;
	}
	.links {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.unverified {
		color: var(--color-secondary);
	}
	.links li {
		padding: var(--space-xs) 0;
		border-bottom: 1px solid var(--color-border);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
	code {
		display: block;
		margin-top: var(--space-xs);
		padding: var(--space-sm);
		background: var(--color-muted);
		color: var(--color-foreground);
		overflow-wrap: anywhere;
		user-select: all;
	}
</style>
