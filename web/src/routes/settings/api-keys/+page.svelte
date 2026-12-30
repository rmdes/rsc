<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import ApiKeys from '#lib/ApiKeys.svelte'
	import { PERMISSION_OPTIONS } from './permissions.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<svelte:head><title>API keys — Settings — RSC</title></svelte:head>

<div class="lens">
	<h1>API keys</h1>
	<p class="field-hint">
		Personal keys for scripts and tools to read your own timeline and posts. Each key is shown in full exactly once, right
		after you create it.
	</p>

	<ApiKeys keys={data.keys} {form} options={PERMISSION_OPTIONS} placeholder="e.g. my reading script" />

	<p class="field-hint"><a href="/settings">Back to Settings</a></p>
</div>
