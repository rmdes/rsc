<script lang="ts">
	import Avatar from '#lib/Avatar.svelte'
	import Icon from '#lib/Icon.svelte'
	import InstallLink from '#lib/InstallLink.svelte'
	import { leave } from '#lib/leave.ts'
	import Look from '#lib/Look.svelte'
	import { page } from '$app/state'

	type Me = {
		user: { id: string; displayName: string; handle: string; avatar?: string | null }
		isAnonymous: boolean
		isAdmin?: boolean
		isWaiting?: boolean
	} | null

	let { me, accounts = [], registrationOpen = true }: {
		me: Me
		accounts?: { id: string; handle: string | null; displayName: string; avatar: string | null }[] // the others on this browser
		registrationOpen?: boolean
	} = $props()
	const needsAttention = $derived(me?.isAnonymous)

	// This layout persists across SvelteKit's client-side navigation, so a
	// native <details>'s open/closed state otherwise survives a route change —
	// close it whenever the actual page changes (a link inside was clicked).
	// Not bind:open: that writes its own value when the scripts start, and closed a menu that had
	// been opened before.
	let menu = $state<HTMLDetailsElement>()
	const routeKey = $derived(page.url.pathname + page.url.search)
	let shownOn: string | undefined
	$effect(() => {
		if (shownOn !== undefined && shownOn !== routeKey && menu) menu.open = false
		shownOn = routeKey
	})
</script>

{#if !me}
	<div class="account-menu-guest">
		<a href="/login">Log in</a>
		{#if registrationOpen}<a href="/register">Register</a>{/if}
		<details class="account-menu">
			<summary class="account-menu-toggle" aria-label="Colours"><Icon name="colours" /></summary>
			<div class="account-menu-panel"><Look /></div>
		</details>
	</div>
{:else}
	<details class="account-menu" bind:this={menu}>
		<summary class="account-menu-toggle">
			{#if needsAttention}<span class="account-menu-dot" aria-hidden="true"></span><span class="visually-hidden">Needs attention</span>{/if}
			<Avatar author={{ id: '', handle: me.user.handle, displayName: me.user.displayName, kind: 'local', avatar: me.user.avatar }} /><span class="visually-hidden">Your account: @{me.user.handle}</span>
		</summary>
		<div class="account-menu-panel">
			<div class="nav-menu-group">
				<!-- The profile answers 404 while its owner waits for approval. -->
				<svelte:element this={me.isWaiting ? 'div' : 'a'} class="account-self" href={me.isWaiting ? undefined : `/u/${me.user.handle}`}>
					<span class="nav-menu-identity">{me.user.displayName}</span>
					<span class="account-current">@{me.user.handle}</span>
				</svelte:element>
			</div>
			{#if !me.isAnonymous}
				<div class="nav-menu-group">
					{#if accounts.length}<h6>Switch to</h6>{/if}
					<div class="nav-menu-list">
						{#each accounts as a (a.id)}
							<!-- A plain form: the whole page starts again as the other account. -->
							<form method="POST" action="/settings/account?/switch" onsubmit={leave}>
								<input type="hidden" name="id" value={a.id} />
								<input type="hidden" name="to" value={routeKey} />
								<button class="account-other">
									<Avatar author={{ id: a.id, handle: a.handle ?? '', displayName: a.displayName, kind: 'local', avatar: a.avatar }} />
									<span><strong>{a.displayName}</strong>{#if a.handle}<span class="account-current">@{a.handle}</span>{/if}</span>
								</button>
							</form>
						{/each}
						{#if accounts.length < 2}<a href="/login">Add another account</a>{/if}
					</div>
				</div>
			{/if}
			<div class="nav-menu-group">
				<div class="nav-menu-list">
					{#if me.isAnonymous && registrationOpen}
						<a class="accent" href="/register">Register to keep this account</a>
					{/if}
					{#if !me.isWaiting}<a href="/u/{me.user.handle}">Profile</a>{/if}
					<a href="/settings">Settings</a>
					{#if !me.isAnonymous}<InstallLink />{/if}
					{#if me.isAdmin}<a href="/admin">Admin</a>{/if}
					{#if !me.isAnonymous}
						{#if accounts.length}
							<form method="POST" action="/settings/account?/logoutOne" onsubmit={(e) => leave(e, [me.user.id])}>
								<button class="destructive" type="submit">Log out @{me.user.handle}</button>
							</form>
						{/if}
						<form method="POST" action="/login?/logout" onsubmit={(e) => leave(e, accounts.length ? 'all' : [me.user.id])}>
							<button class="destructive" type="submit">{accounts.length ? 'Log out of all accounts' : 'Log out'}</button>
						</form>
					{/if}
				</div>
			</div>
			<div class="nav-menu-group">
				<Look />
			</div>
		</div>
	</details>
{/if}
