<script lang="ts">
	// `commandId`: without JavaScript a resubmit replays the same command instead of subscribing twice.
	let { id, action, commandId, url = '' }: { id: string; action: string; commandId?: string; url?: string } = $props()
</script>

<form method="POST" {action} class="add-remote">
	<label class="visually-hidden" for={id}>Address of a site or a feed</label>
	<input {id} name="url" value={url} type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="their-site.com" required />
	<input type="hidden" name="commandId" value={commandId} />
	<button>Subscribe</button>
</form>
