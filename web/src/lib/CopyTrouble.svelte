<script lang="ts">
	import { enhance } from '$app/forms'
	import { reloadAfter } from './confirm'
	import { isWeb, linkText } from './link'
	import { NETWORK_NAMES, troubleText, type Trouble } from './networks.ts'

	// A copy that failed or is left over, for its author: below the post and in the settings.
	let { copy, action }: { copy: Trouble; action: string } = $props()
	const uid = $props.id()
	const name = $derived(NETWORK_NAMES[copy.network])
	const what = $derived(!copy.postGone ? 'again' : copy.state === 'sent' ? 'delete' : null)
</script>

<div class="trouble">
	<p id="{uid}-said">{troubleText(copy)}{#if isWeb(copy.url)}{' '}<a href={copy.url} rel="nofollow noopener">{linkText(copy.url)}</a>{/if}</p>
	{#if what && !copy.here}
		<p class="field-hint"><a href="/settings/networks">Connect {copy.network === 'site' ? name : `this ${name} account`}</a> on this device to {what === 'again' ? 'try again' : 'delete it there'}.</p>
	{/if}
	<form method="POST" {action} class="do" use:enhance={reloadAfter} aria-describedby="{uid}-said">
		<input type="hidden" name="id" value={copy.postId} />
		<input type="hidden" name="network" value={copy.network} />
		{#if what === 'again' && copy.here && copy.state === 'unclear'}
			<details class="confirm-gate">
				<summary><span class="action-name">Try again</span></summary>
				<p class="consequence">Look on {name} first. If your post is there already, this can post it twice.</p>
				<button name="do" value="again" class="outline">Post it again</button>
			</details>
		{:else if what === 'again' && copy.here}
			<button name="do" value="again" class="outline">Try again</button>
		{:else if what === 'delete' && copy.here}
			<button name="do" value="delete" class="danger-link">Delete there</button>
		{/if}
		<button name="do" value="forget" class="forget">Forget</button>
	</form>
</div>

<style>
	.trouble { display: grid; gap: var(--space-xs); font-size: var(--text-sm); }
	p { margin: 0; overflow-wrap: anywhere; }
	a { padding-block: 12px; }
	.do { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 0 var(--space-md); }
	button { min-height: 44px; }
	summary { min-height: 44px; align-content: center; }
	.forget { padding: 0; border: 0; background: none; color: var(--color-accent); }
	.forget:hover { background: none; text-decoration: underline; }
</style>
