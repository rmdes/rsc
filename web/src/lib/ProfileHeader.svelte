<script lang="ts">
	import type { OwnProfile } from './types'
	import { enhance } from '$app/forms'
	import Avatar from './Avatar.svelte'
	import VerifiedMark from './VerifiedMark.svelte'

	// The top of /u/:handle, and the h-card other sites read it by. `picture` stands in for
	// the public one on your own page; `following` null means no button.
	let {
		handle,
		displayName,
		profile,
		picture = null,
		following = null,
		error,
		hasFeeds = true
	}: {
		handle: string
		displayName: string | null
		profile?: OwnProfile
		picture?: string | null
		following?: boolean | null
		error?: string
		hasFeeds?: boolean
	} = $props()

	const src = $derived(picture ?? (profile?.avatar ? `/u/${encodeURIComponent(handle)}/avatar.jpg?v=${encodeURIComponent(profile.avatar)}` : null))
	// Host and path, the host in its ASCII form, so a look-alike shows. Web addresses only.
	const links = $derived(
		(profile?.links ?? []).flatMap((l) => {
			const u = URL.canParse(l.url) ? new URL(l.url) : null
			return u && /^https?:$/.test(u.protocol) ? [{ ...l, shown: u.host + (u.pathname === '/' ? '' : u.pathname) }] : []
		})
	)
	const facts = $derived(
		(
			[
				['p-job-title', profile?.role],
				['p-pronouns', profile?.pronouns],
				['p-locality', profile?.place]
			] as const
		).filter(([, text]) => text)
	)
</script>

<header class={['page-head', displayName && 'p-author h-card']}>
	<div class="who">
		{#if src}
			<img class="picture grayscale u-photo" {src} alt="" width="152" height="152" />
		{:else}
			<div class="letter"><Avatar author={{ id: '', handle, displayName: displayName ?? handle, kind: 'local' }} /></div>
		{/if}
		<div>
			<h1 class="p-name">{displayName ?? `@${handle}`}</h1>
			{#if displayName}
				<a class="own u-url u-uid" href="/u/{encodeURIComponent(handle)}">@<span class="p-nickname">{handle}</span></a>
			{/if}
			{#if facts.length}
				<p class="facts">{#each facts as [name, text], i (name)}{i ? ' · ' : ''}<span class={name}>{text}</span>{/each}</p>
			{/if}
		</div>
	</div>

	{#if profile?.bio}<p class="bio p-note">{profile.bio}</p>{/if}
	{#if links.length}
		<ul class="links">
			{#each links as link (link.url)}
				<li><a class="u-url" href={link.url} rel="me nofollow noopener">{link.shown}</a>{#if link.verified}<VerifiedMark />{/if}</li>
			{/each}
		</ul>
	{/if}

	{#if error}<p class="error" role="alert">{error}</p>{/if}
	<div class="act">
		{#if following !== null}
			<form method="POST" action={following ? '?/unfollow' : '?/follow'} use:enhance>
				<button class:quiet={following}>{#if following}Following<span class="visually-hidden">. Press to unfollow</span>{:else}Follow{/if}</button>
			</form>
		{/if}
		{#if hasFeeds}
			<a class="btn quiet" href="/u/{encodeURIComponent(handle)}/feed.xml">Feed</a>
		{/if}
		<a class="people" href="/u/{encodeURIComponent(handle)}/following">Following &amp; followers</a>
	</div>
</header>

<style>
	.who {
		--picture: clamp(84px, 16vw, 152px);
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		gap: clamp(1rem, 3vw, 1.875rem);
	}
	.picture {
		display: block;
		width: var(--picture);
		height: var(--picture);
		object-fit: cover;
		background: var(--color-muted);
	}
	.letter {
		display: flex;
	}
	.letter :global(.avatar) {
		width: var(--picture);
		height: var(--picture);
		font-size: calc(var(--picture) * 0.4);
	}
	.who h1 {
		font-size: clamp(1.75rem, 4.4vw, 2.625rem);
		overflow-wrap: anywhere;
	}
	.own {
		display: inline-block;
		padding-block: var(--space-xs);
		font-weight: 600;
		color: var(--color-secondary);
		text-decoration: none;
		overflow-wrap: anywhere;
	}
	.own:hover {
		color: var(--color-accent-text);
		text-decoration: underline;
	}
	.facts {
		margin: var(--space-xs) 0 0;
		overflow-wrap: anywhere;
	}
	.bio {
		margin: var(--space-md) 0 0;
		max-width: 66ch;
		white-space: pre-line;
		overflow-wrap: anywhere;
	}
	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-lg);
		margin: var(--space-3) 0 0;
		padding: 0;
		list-style: none;
	}
	.links li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		column-gap: var(--space-sm);
		min-width: 0;
	}
	.links a {
		padding-block: var(--space-xs);
		overflow-wrap: anywhere;
	}
	.act {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3) var(--space-md);
		margin-top: var(--space-md);
	}
	.act button,
	.act a {
		min-height: 44px;
	}
	.act .btn {
		text-decoration: none;
	}
	.quiet {
		background: transparent;
		color: var(--color-foreground);
		border: 2px solid var(--color-foreground);
	}
	.quiet:hover {
		background: color-mix(in srgb, var(--color-foreground) 7%, transparent);
	}
	.people {
		display: inline-flex;
		align-items: center;
	}
</style>
