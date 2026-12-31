<script lang="ts">
	import { enhance } from '$app/forms'
	import EventCard from '#lib/EventCard.svelte'

	let { data, form } = $props()
	const href = $derived(`/post/${data.post.id}`)
</script>

<svelte:head><title>Cancel the event — {data.site.name}</title></svelte:head>

<div class="lens talk">
	<h1>Cancel the event?</h1>
	{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
	<EventCard event={data.post.event!} title={data.post.title ?? 'Event'} {href} site="" />
	<p>Its page stays and says that it is cancelled. Who answered is told. You cannot take this back.</p>
	<form method="POST" use:enhance>
		<button>Cancel the event</button>
		<a {href}>Keep it</a>
	</form>
</div>

<style>
	form { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-md); }
	form a { display: inline-flex; align-items: center; min-height: 44px; }
</style>
