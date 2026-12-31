<script lang="ts">
	// `commandId`: without JavaScript a resubmit replays the same command instead of subscribing twice.
	// `labelled`: where nothing around it says what the field is for.
	let { id, action, commandId, url = '', labelled = false }: { id: string; action: string; commandId?: string; url?: string; labelled?: boolean } = $props()
</script>

<form method="POST" {action} class="add-remote">
	<label class={labelled ? 'field-name' : 'visually-hidden'} for={id}>Address of a site or a feed</label>
	<input {id} name="url" value={url} type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="their-site.com" required />
	<input type="hidden" name="commandId" value={commandId} />
	<button>Subscribe</button>
	{#if labelled}<p class="hint">RSC looks for the feed of that site. New posts then show under “Following”.</p>{/if}
</form>

<style>
	.field-name { font-size: var(--text-sm); font-weight: 700; }
	.hint { margin: 0; color: var(--color-secondary); font-size: var(--text-sm); }
</style>
