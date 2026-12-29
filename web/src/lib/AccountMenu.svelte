<script lang="ts">
	import ThemeToggle from '#lib/ThemeToggle.svelte'
	import { page } from '$app/state'

	type Me = {
		user: { displayName: string; handle: string }
		isAnonymous: boolean
		emailVerified?: boolean
		isAdmin?: boolean
		isWaiting?: boolean
		waitingResponses?: number
	} | null

	let { me, registrationOpen = true }: { me: Me; registrationOpen?: boolean } = $props()
	const needsAttention = $derived(me != null && (me.isAnonymous || me.emailVerified === false))

	// This layout persists across SvelteKit's client-side navigation, so a
	// native <details>'s open/closed state otherwise survives a route change —
	// close it whenever the actual page changes (a link inside was clicked).
	let open = $state(false)
	const routeKey = $derived(page.url.pathname + page.url.search)
	$effect(() => {
		routeKey
		open = false
	})
</script>

{#if !me}
	<div class="account-menu account-menu-guest">
		<a href="/login">Log in</a>{#if registrationOpen} · <a href="/register">Register</a>{/if}
		<ThemeToggle />
	</div>
{:else}
	<details class="account-menu" bind:open>
		<summary class="account-menu-toggle">
			{#if needsAttention}<span class="account-menu-dot" aria-hidden="true"></span><span class="visually-hidden">Needs attention</span>{/if}
			<span class="account-menu-handle">@{me.user.handle}</span>
		</summary>
		<div class="account-menu-panel">
			<div class="nav-menu-group">
				<div class="nav-menu-identity">{me.user.displayName}</div>
			</div>
			<div class="nav-menu-group">
				<div class="nav-menu-list">
					{#if me.isAnonymous && registrationOpen}
						<a class="accent" href="/register">Register to keep this account</a>
					{:else if !me.isAnonymous && me.emailVerified === false}
						<a class="accent" href="/login">Verify your email — email me a login link</a>
					{/if}
					{#if !me.isWaiting}<a href="/u/{me.user.handle}">Your lens</a>{/if}
					{#if !me.isAnonymous}<a href="/responses">{me.waitingResponses ? `Responses (${me.waitingResponses})` : 'Responses'}</a>{/if}
					<a href="/settings">Settings</a>
					{#if me.isAdmin}<a href="/admin">Admin</a>{/if}
					{#if !me.isAnonymous}
						<form method="POST" action="/login?/logout">
							<button class="destructive" type="submit">Log out</button>
						</form>
					{/if}
				</div>
			</div>
			<div class="nav-menu-group">
				<ThemeToggle variant="segmented" />
			</div>
		</div>
	</details>
{/if}
