<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { ReviewProfile } from './api.ts'

	// What someone says about themselves, for admins. Strangers write this, so it is plain
	// text, links do not click, and only the picture core drew itself is loaded.
	// `children` shows only when there is a profile.
	let { profile, handle, children }: { profile: ReviewProfile; handle: string; children?: Snippet } = $props()
	const facts = $derived([profile.role, profile.pronouns, profile.place].filter(Boolean).join(' · '))
	const picture = $derived(profile.picture?.startsWith('data:image/jpeg;base64,') ? profile.picture : null)
</script>

{#if facts || profile.bio || profile.links.length || picture}
	<div class="profile">
		{#if picture}<img class="grayscale" src={picture} alt="Profile of @{handle}" width="96" height="96" />{/if}
		<div class="text">
			{#if facts}<p>{facts}</p>{/if}
			<!-- Both scroll when someone fills them to the limit, so the keyboard must reach them. -->
			{#if profile.bio}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<p class="bio" tabindex="0" role="region" aria-label="Bio of @{handle}">{profile.bio}</p>
			{/if}
			{#if profile.links.length}
				<!-- The number stays in sight however long the links are. -->
				<p class="label">Links · {profile.links.length}</p>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="links" tabindex="0" role="region" aria-label="Links of @{handle}">
					<ul>{#each profile.links as url (url)}<li>{url}</li>{/each}</ul>
				</div>
			{/if}
		</div>
	</div>
	{@render children?.()}
{:else}
	<p class="field-hint">No profile.</p>
{/if}

<style>
	.profile {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-md);
		margin: var(--space-sm) 0;
	}
	img {
		flex: none;
		object-fit: cover;
	}
	.text {
		flex: 1 1 14rem;
		min-width: 0;
		display: grid;
		gap: var(--space-sm);
		align-content: start;
		max-width: 66ch;
		overflow-wrap: anywhere;
	}
	.text p,
	.text ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.text .bio {
		white-space: pre-line;
	}
	.bio,
	.links {
		max-height: 24rem;
		overflow: auto;
	}
	.text li {
		padding: var(--space-xs) 0;
		border-top: 1px solid var(--color-border);
		font-size: 0.875rem;
	}
</style>
