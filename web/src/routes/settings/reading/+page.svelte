<script lang="ts">
	import type { PageData, ActionData } from './$types'
	let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<svelte:head><title>Reading — Settings — RSC</title></svelte:head>

<h2>Reading</h2>
{#if form?.error}<p class="error" role="alert">{form.error}</p>{:else if data.saved}<p class="notice confirm" role="status">Saved.</p>{/if}
<form method="POST" class="auth-form">
	<input type="hidden" name="switches" value="1" />
	<div class="field">
		<label class="check" for="settings-linkCards">
			<input type="checkbox" id="settings-linkCards" name="linkCards" checked={data.linkCards} aria-describedby="settings-linkCards-hint" />
			Show link cards
		</label>
		<p class="field-hint" id="settings-linkCards-hint">Picture and first words of the pages that posts link to.</p>
	</div>
	<button>Save</button>
</form>

<style>
	.check { display: inline-flex; align-items: center; gap: var(--space-sm); min-height: 44px; cursor: pointer; }
	button { align-self: flex-start; min-height: 44px; }
</style>
