<script lang="ts">
	let { value, error }: { value: string; error?: string } = $props()
</script>

<div class="field">
	<label for="settings-handle">Username</label>
	<input id="settings-handle" name="handle" placeholder="handle" {value} aria-invalid={error ? 'true' : undefined} aria-describedby={error ? 'settings-handle-hint settings-handle-error' : 'settings-handle-hint'} />
	<p class="field-hint" id="settings-handle-hint">
		Your unique @name in timelines, links, and feeds. Lowercase. If you change it, your old addresses forward to the new ones.
	</p>
	{#if error}<p class="field-error" id="settings-handle-error">{error}</p>{/if}
</div>
