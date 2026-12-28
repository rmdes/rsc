<script lang="ts">
	import SourceAdmin from '$lib/SourceAdmin.svelte'
	import type { ActionData, PageData } from './$types'
	let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<svelte:head><title>Admin — Instances — RSC</title></svelte:head>

<SourceAdmin {data} {form} />
