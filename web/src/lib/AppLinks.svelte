<script lang="ts">
	import { page } from '$app/state'
</script>

<!-- For apps that post or read here (core/src/apps): how to be allowed, and where to ask. In full: some apps
     do not complete an address. The second and third are for apps from before indieauth-metadata, as IndiePass. -->
<svelte:head>
	<link rel="indieauth-metadata" href="{page.url.origin}/.well-known/oauth-authorization-server" />
	<link rel="authorization_endpoint" href="{page.url.origin}/indieauth/auth" />
	<link rel="token_endpoint" href="{page.url.origin}/indieauth/token" />
	<link rel="micropub" href="{page.url.origin}/micropub" />
	<link rel="microsub" href="{page.url.origin}/microsub" />
</svelte:head>
