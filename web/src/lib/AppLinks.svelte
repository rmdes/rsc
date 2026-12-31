<script lang="ts">
	import { page } from '$app/state'
</script>

<!-- For apps that post here (core/src/apps): how to be allowed, and where to post. In full: some apps
     do not complete an address. -->
<svelte:head>
	<link rel="indieauth-metadata" href="{page.url.origin}/.well-known/oauth-authorization-server" />
	<link rel="micropub" href="{page.url.origin}/micropub" />
</svelte:head>
