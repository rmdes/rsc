<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { enhance } from '$app/forms'
	import AnswerList from '#lib/AnswerList.svelte'
	import BlockedPeople from '#lib/BlockedPeople.svelte'
	import Said from '#lib/Said.svelte'
	import CopyTrouble from '#lib/CopyTrouble.svelte'
	import { NETWORK_NAMES, accountName, type Connection } from '#lib/networks.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const ASK = {
		mastodon: { label: 'Your server', example: 'mastodon.social', autocomplete: 'off' },
		bluesky: { label: 'Your handle', example: 'ann.bsky.social', autocomplete: 'username' }
	} as const
	const problemOf = ({ network }: Connection) =>
		form && 'network' in form && form.network === network ? form.problem : !form && data.problem?.network === network ? data.problem.text : null
	// For the account that another device is connected to, the field is filled in.
	const typed = ({ network, elsewhere }: Connection) =>
		form && 'typed' in form && form.network === network ? form.typed
			: !elsewhere || elsewhere.startsWith('did:') ? ''
			: network === 'mastodon' ? elsewhere.slice(elsewhere.lastIndexOf('@') + 1) : elsewhere
</script>

<svelte:head><title>Other networks — Settings — RSC</title></svelte:head>

<h2>Other networks</h2>
{#if data.who === 'guest'}
	<p>Copies of your posts on Mastodon and Bluesky are for registered members.{#if data.registrationOpen}{' '}<a href="/register">Register to keep this account.</a>{/if}</p>
{:else if data.who === 'waiting'}
	<p>You can connect Mastodon and Bluesky here once your account is approved.</p>
{:else if !data.available}
	<p>This site has no public address yet. Mastodon and Bluesky need one to send you back here, so nothing can be connected.</p>
{:else}
	<p>Connect your own accounts, and you can tick a box to post a copy there too. Nothing goes out without a tick.</p>
	{#if data.done && !form}<p class="notice confirm" role="status">{data.done}</p>{/if}

	<ul class="networks">
		{#each data.networks as n (n.network)}
			{@const name = NETWORK_NAMES[n.network]}
			{@const ask = ASK[n.network]}
			{@const problem = problemOf(n)}
			<li>
				<h3>{name}</h3>
				{#if n.here}
					<p class="account">Connected on this device as {accountName(n.here.address)}.</p>
				{:else if n.elsewhere}
					<p class="account"><strong>Not connected on this device.</strong> Another device is connected as {accountName(n.elsewhere)}.</p>
				{/if}
				{#if problem}<p id="{n.network}-problem" class="error" role="alert">{problem}</p>{/if}
				{#if !n.here}
					<form method="POST" action="?/connect" class="auth-form">
						<input type="hidden" name="network" value={n.network} />
						<div class="field">
							<label for={n.network}>{ask.label}, for example {ask.example}</label>
							<input id={n.network} name="address" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete={ask.autocomplete} value={typed(n)} required aria-invalid={problem ? 'true' : undefined} aria-describedby={problem ? `${n.network}-problem` : undefined} />
						</div>
						<button aria-label="{n.elsewhere ? 'Connect this device' : 'Connect'}: {name}">{n.elsewhere ? 'Connect this device' : 'Connect'}</button>
					</form>
				{/if}
				{#if n.here || n.elsewhere}
					<form method="POST" action="?/disconnect" class="unfollow-form">
						<input type="hidden" name="network" value={n.network} />
						<details class="confirm-gate">
							<summary aria-label="Disconnect {name}"><span class="action-name">Disconnect</span></summary>
							<p class="consequence">Disconnect {name} on all your devices? Copies that are already there stay.</p>
							<button type="submit">Confirm disconnect</button>
						</details>
					</form>
				{/if}
			</li>
		{/each}
	</ul>

	<p class="field-hint">You approve on their page, then you come back here. RSC never sees your password. Connect once on each device, in each browser you write in.</p>
	<p class="field-hint">You allow RSC to write, change and delete posts there and to add pictures, and on Mastodon also to search, to find the post you reply to. It can never read your direct messages.</p>

	{#if form && 'copy' in form}<p class="notice confirm" role="status">{form.copy}</p>{/if}
	{#if form && 'error' in form}<p class="error" role="alert">{form.error}</p>{/if}
	{#if data.open.length}
		<section aria-labelledby="open-h">
			<h3 id="open-h">Unfinished copies</h3>
			<ul class="networks">
				{#each data.open as copy (`${copy.postId} ${copy.network}`)}
					<li>
						{#if !copy.postGone}<a class="post-link" href="/post/{encodeURIComponent(copy.postId)}">{copy.text || 'Your post'}</a>{/if}
						<CopyTrouble {copy} action="?/copy" />
					</li>
				{/each}
			</ul>
			<p class="field-hint">Forget takes a copy off this list and changes nothing on the other network.</p>
		</section>
	{/if}

	{#if data.answers}
		{@const { mode, waiting, shown, removed, blocked } = data.answers}
		<section aria-labelledby="back-h">
			<h3 id="back-h">From Mastodon and Bluesky</h3>
			<p class="field-hint">Likes, shares and answers to your copies, shown below your posts.</p>
			<Said answer={(form && 'there' in form && form.there) || null} at="list" />
			<!-- reset:false, or the field would jump back to what the page was loaded with. -->
			<form method="POST" action="?/mode#said" class="auth-form" use:enhance={() => async ({ update }) => update({ reset: false })}>
				<div class="field">
					<label for="mode">When somebody likes, shares or answers a copy</label>
					<select id="mode" name="mode" value={mode}>
						<option value="show">Show at once</option>
						<option value="hold">Hold until I approve</option>
						<option value="off">Off</option>
					</select>
					<p class="field-hint">Off shows nothing from there, also not what was shown before.</p>
				</div>
				<button>Save</button>
			</form>
			{#if waiting.length}
				<h4>Waiting</h4>
				<AnswerList items={waiting} state="waiting" action="?/answer" />
			{/if}
			{#if shown.length}
				<details class="panel">
					<summary>Shown ({shown.length})</summary>
					<AnswerList items={shown} state="shown" action="?/answer" />
				</details>
			{/if}
			{#if removed.length}
				<details class="panel">
					<summary>Removed ({removed.length})</summary>
					<AnswerList items={removed} state="removed" action="?/answer" />
				</details>
			{/if}
			{#if blocked.length}
				<details class="panel">
					<summary>Blocked people ({blocked.length})</summary>
					<BlockedPeople people={blocked} action="?/lift" />
				</details>
			{/if}
		</section>
	{/if}
{/if}

<style>
	.networks { list-style: none; margin: var(--space-md) 0; padding: 0; }
	.networks li { display: grid; gap: var(--space-sm); border-top: 1px solid var(--color-border); padding: var(--space-md) 0; }
	.networks li:last-child { border-bottom: 1px solid var(--color-border); }
	h3, .account { margin: 0; }
	.account, .post-link { overflow-wrap: anywhere; }
	.error { margin: 0; }
	h4 { margin: var(--space-md) 0 0; }
	.panel { margin-top: var(--space-md); }
	.auth-form :is(input:not([type='hidden']), select, button) { min-height: 44px; }
	summary { min-height: 44px; align-content: center; }
	.field-hint { max-width: 68ch; margin-bottom: var(--space-sm); font-size: var(--text-xs); }
	.post-link { padding-block: 11px; font-size: var(--text-sm); }
	section { border-top: 1px solid var(--color-border); margin-top: var(--space-lg); padding-top: var(--space-md); }
</style>
