<script lang="ts">
	import AnswerList from '#lib/AnswerList.svelte'
	import BlockedPeople from '#lib/BlockedPeople.svelte'
	import Said from '#lib/Said.svelte'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	// A form without JavaScript comes back to the same page of the list.
	const at = $derived(data.before ? `?before=${encodeURIComponent(data.before)}&` : '?')
</script>

<svelte:head><title>Admin · Other networks — RSC</title></svelte:head>

<h2>Other networks</h2>
<p class="field-hint">Answers, likes and shares on Mastodon and Bluesky to copies of members' posts. A member cannot undo what you remove or block.</p>

<Said answer={form?.there ?? null} at="list" />
{#if data.answers.length}
	<AnswerList items={data.answers} action="{at}/answer" />
{:else}
	<p class="notice">{data.before ? 'Nothing older.' : 'Nothing yet.'}</p>
{/if}
{#if data.before || data.nextCursor}
	<p class="subnav">
		{#if data.before}<a href="/admin/networks">Newest</a>{/if}
		{#if data.nextCursor}<a href="?before={encodeURIComponent(data.nextCursor)}">Older</a>{/if}
	</p>
{/if}

<details class="panel" open>
	<summary>Blocked for all members</summary>
	<div>
		{#if data.blocked.length}<BlockedPeople people={data.blocked} action="{at}/lift" />{:else}<p class="notice">Nobody is blocked.</p>{/if}
	</div>
</details>

<style>
	.subnav a { display: inline-flex; align-items: center; min-height: 44px; }
</style>
