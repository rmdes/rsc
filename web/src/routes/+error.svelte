<script lang="ts">
	import { page } from '$app/state'

	const missing = $derived(page.status === 404 || page.status === 410)
</script>

<svelte:head><title>{missing ? 'Not found' : 'Something went wrong'} — {page.data.site?.name ?? 'RSC'}</title></svelte:head>

<div class="lens">
	<header class="page-head">
		<h1>{missing ? 'Not found' : 'Something went wrong'}</h1>
	</header>
	<div>
		<p class="notice" role="alert">{page.error?.message}</p>
		<p><a href="/">Back to the timeline</a></p>
	</div>
</div>
