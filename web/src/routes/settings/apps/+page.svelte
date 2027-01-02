<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import ApiKeys from '#lib/ApiKeys.svelte'
	import RelativeTime from '#lib/RelativeTime.svelte'
	import { mayDo } from '#lib/apps.ts'
	import { PERMISSION_OPTIONS } from './permissions.ts'

	let { data, form }: { data: PageData; form: ActionData } = $props()
</script>

<svelte:head><title>Apps — Settings — RSC</title></svelte:head>

<h2>Apps</h2>
{#if data.me?.isWaiting}
	<p>You can allow apps as soon as an admin has approved your account.</p>
{:else}
	<p>Post to RSC from another app, or read your channels there. Give it the address <strong class="address">{data.address}</strong>.</p>
{/if}

{#if form && 'appError' in form}<p class="error" role="alert">{form.appError}</p>{/if}
{#if data.apps.length}
	<ul class="apps">
		{#each data.apps as app (app.id)}
			<li>
				<div>
					<p><strong>{app.name}</strong> <span class="place">{app.place}</span></p>
					<p class="field-hint">{mayDo(app)}. Used <RelativeTime datetime={app.usedAt} />.</p>
				</div>
				<form method="POST" action="?/remove" class="unfollow-form">
					<input type="hidden" name="id" value={app.id} />
					<details class="confirm-gate">
						<summary aria-label="Remove {app.name}, {app.place}"><span class="action-name">Remove</span></summary>
						<p class="consequence">Remove {app.name}? It can then do nothing more here. What it posted stays.</p>
						<button type="submit">Confirm remove</button>
					</details>
				</form>
			</li>
		{/each}
	</ul>
{/if}

<h2 class="keys">API keys</h2>
<p class="field-hint">
	Personal keys for scripts and tools to read your own timeline and posts. Each key is shown in full exactly once, right
	after you create it.
</p>

<ApiKeys keys={data.keys} form={form && 'appError' in form ? null : form} options={PERMISSION_OPTIONS} placeholder="e.g. my reading script" />

<style>
	.apps {
		list-style: none;
		margin: var(--space-md) 0;
		padding: 0;
	}
	.apps li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-sm) var(--space-md);
		border-top: 1px solid var(--color-border);
		padding: var(--space-md) 0;
	}
	.apps li:last-child {
		border-bottom: 1px solid var(--color-border);
	}
	.apps li > div {
		flex: 1 1 16rem;
	}
	.apps p {
		margin: 0;
	}
	.apps p,
	.address {
		overflow-wrap: anywhere;
	}
	.apps summary {
		min-height: 44px;
		align-content: center;
	}
	.place {
		color: var(--color-secondary);
	}
	.keys {
		margin-top: var(--space-xl);
	}
</style>
