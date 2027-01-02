<script lang="ts">
	import { enhance } from '$app/forms'
	import { reloadAfter } from './confirm'

	// For an admin: hides an answer that a connected site tells of its own post, for everybody here, or shows it again. Read by onFar (lib/server/far.ts).
	let { address, name, action, hidden = false }: { address: string; name: string; action: string; hidden?: boolean } = $props()
</script>

<form method="POST" {action} use:enhance={reloadAfter}>
	<input type="hidden" name="address" value={address} />
	<button name="do" value={hidden ? 'show' : 'hide'} class={hidden ? 'outline' : 'danger-link'} aria-label="{hidden ? 'Show' : 'Hide'} {name}{hidden ? ' again' : ' for everybody'}">{hidden ? 'Show again' : 'Hide for everybody'}</button>
</form>

<style>
	button { min-height: 44px; }
</style>
