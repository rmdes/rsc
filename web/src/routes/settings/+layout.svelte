<script lang="ts">
	import { page } from '$app/state'

	let { data, children }: { data: import('./$types').LayoutData; children: import('svelte').Snippet } = $props()

	const tabs = $derived([
		{ href: '/settings', label: 'Profile' },
		{ href: '/settings/account', label: 'Account' },
		{ href: '/settings/website', label: 'Your website' },
		{ href: '/settings/reading', label: 'Reading' },
		{ href: '/settings/interactions', label: data.me?.waitingResponses ? `Interactions (${data.me.waitingResponses})` : 'Interactions' },
		{ href: '/settings/networks', label: 'Other networks' },
		{ href: '/settings/apps', label: 'Apps' },
		{ href: '/settings/install', label: 'Install' }
	])
</script>

<div class="lens settings">
	<h1>Settings</h1>

	<!-- A guest has only a name to set. -->
	{#if data.me && !data.me.isAnonymous}
		<nav class="admin-nav" aria-label="Settings sections">
			{#each tabs as tab (tab.href)}
				<a href={tab.href} aria-current={page.url.pathname === tab.href ? 'page' : undefined}>{tab.label}</a>
			{/each}
		</nav>
	{/if}

	{@render children()}
</div>

<style>
	.settings { padding-bottom: var(--space-xl); }
	.admin-nav { margin-bottom: var(--space-md); }
</style>
