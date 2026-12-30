<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import ApiKeys from '#lib/ApiKeys.svelte'
	import { PERMISSION_OPTIONS } from './permissions.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<svelte:head><title>Admin API keys — Admin — RSC</title></svelte:head>

<h2>API keys</h2>
<p class="field-hint">
	Admin-tier keys for scripts managing this instance (or several instances) via <code>/admin-api/*</code>. Each key is
	shown in full exactly once, right after you create it.
</p>

<ApiKeys keys={data.keys} {form} options={PERMISSION_OPTIONS} placeholder="e.g. multi-instance ops script" admin />
