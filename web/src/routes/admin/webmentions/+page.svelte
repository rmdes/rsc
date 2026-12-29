<script lang="ts">
	import { enhance } from '$app/forms'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import ResponseList from '#lib/ResponseList.svelte'
	import SenderRules from '#lib/SenderRules.svelte'
	import { place, type ResponsesAnswer } from '#lib/responses.ts'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const answer = $derived(form as ResponsesAnswer | null)
	const s = $derived(data.settings)
	const DID: Record<string, string> = {
		approve: 'Approved', hide: 'Hid', show: 'Showed', 'block-person': 'Blocked a person', 'block-site': 'Blocked a site',
		'allow-site': 'Allowed a site', 'remove-rule': 'Removed a rule', settings: 'Changed the settings'
	}
</script>

<svelte:head><title>Admin · Responses — RSC</title></svelte:head>

<h2>Responses</h2>
<p class="field-hint">What other sites answered to members' posts, by webmention. A member cannot undo what you hide or show.</p>

<form method="GET" role="search" class="auth-form">
	<input type="hidden" name="state" value={data.at.state} />
	<div class="field">
		<label for="q">Search by member or site</label>
		<input id="q" name="q" type="search" maxlength="256" value={data.at.q ?? ''} />
	</div>
</form>

<ResponseList {...data.list} at={data.at} {answer} later admin />

<details class="panel" id="senders" open>
	<summary>Senders, for the whole site</summary>
	<div><SenderRules rules={s.rules} at={data.at} {answer} /></div>
</details>

<details class="panel" id="switch" open>
	<summary>On or off</summary>
	<div>
		{#if answer?.at === 'mode'}
			{#if answer.error}<p class="error" role="alert">{answer.error}</p>{:else}<p class="notice confirm" role="status">{answer.done}</p>{/if}
		{/if}
		<!-- reset:false, or the fields would jump back to what the page was loaded with. -->
		<form method="POST" action="?/settings&{place(data.at)}#switch" class="auth-form" use:enhance={() => async ({ update }) => update({ reset: false })}>
			<div class="field">
				<label class="switch"><input name="on" type="checkbox" checked={s.on} /> Responses from other sites</label>
				<p class="field-hint">Off takes no new ones and pauses telling other sites about our posts. What is shown stays.</p>
			</div>
			<div class="field">
				<label for="default-mode">For members who have not chosen</label>
				<select id="default-mode" name="defaultMode" value={s.defaultMode}>
					<option value="accept">Accept: allowed senders appear, others wait</option>
					<option value="hold">Hold all: every response waits</option>
					<option value="off">Off: take no new ones</option>
				</select>
			</div>
			<button>Save</button>
		</form>
	</div>
</details>

<details class="panel">
	<summary>Latest decisions</summary>
	<div>
		{#if s.audit.length === 0}
			<p class="notice">No decisions yet.</p>
		{:else}
			<table class="table table-records">
				<thead><tr><th>Decision</th><th>About</th><th>By</th><th>When</th></tr></thead>
				<tbody>
					{#each s.audit as a, i (i)}
						<tr>
							<td data-label="Decision">{DID[a.action] ?? a.action}</td>
							<td data-label="About">{a.about}</td>
							<td data-label="By">{a.actorHandle ? `@${a.actorHandle}` : 'deleted account'}</td>
							<td data-label="When"><RelativeTime datetime={a.createdAt} /></td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</div>
</details>

<details class="panel">
	<summary>Pages we could not tell</summary>
	<div>
		{#if s.failures.length === 0}
			<p class="notice">No failures.</p>
		{:else}
			<table class="table table-records">
				<thead><tr><th>Page</th><th>Why</th><th>Post</th></tr></thead>
				<tbody>
					{#each s.failures as f (`${f.postId} ${f.target}`)}
						<tr>
							<td data-label="Page">{f.target}</td>
							<td data-label="Why">{f.error}</td>
							<td data-label="Post"><a href="/post/{f.postId}" aria-label="Our post that names {f.target}">our post</a></td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</div>
</details>

<style>
	.switch {
		display: flex;
		align-items: center;
		gap: var(--space-sm);
		min-height: 44px;
	}
</style>
