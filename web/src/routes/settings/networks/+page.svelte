<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { enhance } from '$app/forms'
	import AnswerList from '#lib/AnswerList.svelte'
	import BlockedPeople from '#lib/BlockedPeople.svelte'
	import Said from '#lib/Said.svelte'
	import CopyTrouble from '#lib/CopyTrouble.svelte'
	import { NETWORK_NAMES, accountName, type Connection } from '#lib/networks.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	const devices = $derived(data.who === 'member' ? data.devices : [])
	const here = $derived(data.who === 'member' && data.networks.some((n) => n.here))
	// A device that is not connected can join the others, and so can one that has connections of its own.
	const others = $derived(devices.some((d) => !d.here && d.connected && !d.together))
	const deviceError = $derived(form && 'deviceError' in form ? form.deviceError : null)
	const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
	// From the link that another device showed.
	const fromLink = (el: HTMLInputElement) => {
		const code = /^#add=([\w-]{1,40})$/.exec(location.hash)?.[1]
		if (code) el.value = code
	}

	const ASK = {
		site: { label: 'Address of your website', example: 'ann.example', autocomplete: 'url' },
		mastodon: { label: 'Your server', example: 'mastodon.social', autocomplete: 'off' },
		bluesky: { label: 'Your handle', example: 'ann.bsky.social', autocomplete: 'username' }
	} as const
	const problemOf = ({ network }: Connection) =>
		form && 'network' in form && form.network === network ? form.problem : !form && data.problem?.network === network ? data.problem.text : null
	// For the account that another device is connected to, the field is filled in.
	const typed = ({ network, elsewhere }: Connection) =>
		form && 'typed' in form && form.network === network ? form.typed
			: !elsewhere && network === 'site' && data.who === 'member' ? (data.knownSite?.replace(/^https:\/\/|\/$/g, '') ?? '')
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
	<p>This site has no public address yet. Mastodon, Bluesky and your website need one to send you back here, so nothing can be connected.</p>
{:else}
	<p>Connect your website and your accounts, and you can tick a box to post there too. Nothing goes out without a tick.</p>
	{#if data.done && !form}<p class="notice confirm" role="status">{data.done}</p>{/if}

	{#if form && 'removed' in form}<p class="notice confirm" role="status">Removed, and logged out.</p>{/if}
	{#if others}
		<section class="join" aria-labelledby="join-h">
			<h3 id="join-h">{here ? 'Use the connections of your other device' : 'This device is not connected'}</h3>
			<p>{here ? 'Your devices are connected each by itself.' : 'Another device of yours is.'} Open this page on the other one, press <strong>Add a device</strong>, and enter the code it shows.</p>
			{#if deviceError}<p id="code-why" class="error" role="alert">{deviceError}</p>{/if}
			<form method="POST" action="?/add" class="auth-form">
				<div class="field">
					<label for="code">Code</label>
					<input id="code" name="code" class="code" maxlength="20" autocapitalize="characters" autocorrect="off" spellcheck="false" autocomplete="one-time-code" required aria-invalid={deviceError ? 'true' : undefined} aria-describedby={deviceError ? 'code-why' : undefined} {@attach fromLink} />
				</div>
				<button>Add this device</button>
			</form>
			{#if !here}<p class="field-hint">No other device at hand? Connect this one by itself below.</p>{/if}
		</section>
	{/if}

	<ul class="networks">
		{#each data.networks as n (n.network)}
			{@const name = NETWORK_NAMES[n.network]}
			{@const ask = ASK[n.network]}
			{@const problem = problemOf(n)}
			<li>
				<h3>{n.network === 'site' ? 'Your website' : name}</h3>
				{#if n.here}
					<p class="account">Connected on this device as {accountName(n.here.address, n.network)}.</p>
				{:else if n.elsewhere}
					<p class="account"><strong>Not connected on this device.</strong> Another device is connected as {accountName(n.elsewhere, n.network)}.</p>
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
				{#if n.network === 'site' && !n.here}<p class="field-hint">For a website of your own that takes posts by Micropub. This is not the login under <a href="/settings/website">Your website</a>: here you also allow RSC to post there.</p>{/if}
				{#if n.network === 'site' && n.here}
					<form method="POST" action="?/acts#acts" class="auth-form" id="acts">
						<label class="check"><input type="checkbox" name="on" checked={data.acts === true} /> Likes, reposts and bookmarks go there too</label>
						<button class="outline">Save</button>
						{#if form && 'acts' in form}<p class="field-hint" role="status">Saved.</p>{/if}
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

	<p class="field-hint">You approve on their page or on your own website, then you come back here. RSC never sees your password.</p>
	<p class="field-hint">You allow RSC to write, change and delete posts there and to add pictures, and on Mastodon also to search, to find the post you reply to. It can never read your direct messages.</p>

	{#if devices.length}
		<section aria-labelledby="devices-h" id="devices">
			<h3 id="devices-h">Your devices</h3>
			{#if deviceError && !others}<p class="error" role="alert">{deviceError}</p>{/if}
			<ul class="networks">
				{#each devices as d (d.id)}
					<li>
						<p class="account"><strong>{d.name || 'A device'}</strong> {#if d.here}<span class="field-hint">This device</span>{/if}</p>
						<p class="field-hint">Added {day(d.addedAt)}, last used {day(d.usedAt)}.{#if !d.connected}{' '}Not connected.{:else if here && !d.together}{' '}Connected by itself: it does not share the connections of this one.{/if}</p>
						{#if !d.here}
							<form method="POST" action="?/remove#devices" class="unfollow-form">
								<input type="hidden" name="id" value={d.id} />
								<details class="confirm-gate">
									<summary aria-label="Remove {d.name || 'this device'}, added {day(d.addedAt)}"><span class="action-name">Remove</span></summary>
									<p class="consequence">Remove {d.name || 'this device'}? It is logged out of RSC and can no longer post to your networks. Apps that were allowed stay, under Settings, Apps.</p>
									<button type="submit">Confirm remove</button>
								</details>
							</form>
						{/if}
					</li>
				{/each}
			</ul>
			{#if form && 'code' in form}
				<div class="shown" role="status">
					{#if form.qr}<svg class="qr" viewBox="-4 -4 {form.qr.size + 8} {form.qr.size + 8}" role="img" aria-label="The code below, to scan"><path d={form.qr.path} /></svg>{/if}
					<div>
						<p>Scan this with the other device, or open this page there and enter</p>
						<p class="code">{form.code}</p>
						<p class="field-hint">Log in there to the same account first. The code works once, for ten minutes. Give it to nobody else.</p>
					</div>
				</div>
			{/if}
			{#if here}
				<form method="POST" action="?/code#devices"><button class={form && 'code' in form ? 'outline' : ''}>{form && 'code' in form ? 'New code' : 'Add a device'}</button></form>
			{/if}
			<p class="field-hint">RSC keeps no key that opens your accounts there: each device holds its own. If you clear the cookies of a device, add it again.</p>
		</section>
	{/if}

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
	.check { display: flex; align-items: center; gap: var(--space-sm); min-height: 44px; }
	.join { border: 0; border-radius: var(--radius-lg); background: var(--color-surface); padding: var(--space-md); }
	.code { font-family: var(--font-mono, monospace); letter-spacing: .12em; text-transform: uppercase; }
	p.code { margin: 0; font-size: var(--text-xl); font-weight: 700; }
	form + .field-hint { margin-top: var(--space-sm); }
	.shown { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-md); margin-block: var(--space-md); }
	.shown > div { flex: 1 1 16rem; }
	/* Black on white in every palette, or no camera reads it. */
	.qr { width: 12rem; border-radius: var(--radius); background: white; fill: black; shape-rendering: crispEdges; }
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
