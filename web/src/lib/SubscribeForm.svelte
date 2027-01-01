<script lang="ts">
	// `commandId`: without JavaScript a resubmit replays the same command instead of subscribing twice.
	// `labelled`: where nothing around it says what the field is for.
	// `channels`: those of the member, to choose one; the first is preset.
	let { id, action, commandId, url = '', labelled = false, channels = [], channel = '' }: { id: string; action: string; commandId?: string; url?: string; labelled?: boolean; channels?: { id: string; name: string }[]; channel?: string } = $props()
</script>

<form method="POST" {action} class="add-remote">
	<label class={labelled ? 'field-name' : 'visually-hidden'} for={id}>Address of a site or a feed</label>
	<input {id} name="url" value={url} type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="their-site.com" required />
	<input type="hidden" name="commandId" value={commandId} />
	{#if channels.length > 1}
		<label class="into">in <select name="channel">{#each channels as c (c.id)}<option value={c.id} selected={c.id === (channel || 'feeds')}>{c.name}</option>{/each}</select></label>
	{/if}
	<button>Subscribe</button>
	{#if labelled}<p class="hint">RSC looks for the feed of that site. New posts then show under “Following”.</p>{/if}
</form>

<style>
	.field-name { font-size: var(--text-sm); font-weight: 700; }
	.into { display: inline-flex; align-items: center; gap: var(--space-sm); margin: 0; }
	.into select { max-width: 14rem; min-height: 44px; }
	.hint { margin: 0; color: var(--color-secondary); font-size: var(--text-sm); }
</style>
