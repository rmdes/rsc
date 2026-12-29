<script lang="ts">
	import { enhance } from '$app/forms'
	import Said from '#lib/Said.svelte'
	import ResponseList from '#lib/ResponseList.svelte'
	import SenderRules from '#lib/SenderRules.svelte'
	import { place, type ResponsesAnswer } from '#lib/responses.ts'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const answer = $derived(form as ResponsesAnswer | null)
	const own = $derived(data.own)
	const held = $derived(own?.settings.mode === 'hold')
	const reach = $derived(held ? 'one' : own?.settings.mode === 'accept' && own.settings.siteOn ? 'later' : 'now')
</script>

<svelte:head><title>Responses — RSC</title></svelte:head>

<div class="lens">
	<h1>Responses</h1>
	{#if !own}
		<p>Responses from other sites are for registered members.{#if data.registrationOpen}{' '}<a href="/register">Register to keep this account.</a>{/if}</p>
	{:else}
		<p class="field-hint">What people on other sites answer to your posts, sent by webmention.</p>
		<ResponseList {...own.list} at={own.at} {answer} waiting={own.settings.waiting} {reach} />

		<details class="panel" open>
			<summary>Senders</summary>
			<div><SenderRules rules={own.settings.rules} {held} at={own.at} {answer} /></div>
		</details>

		<details class="panel" open>
			<summary>New responses</summary>
			<div>
				<Said {answer} at="mode" />
				{#if !own.settings.siteOn}<p class="notice">Responses are off for the whole site. Your choice applies when they are on again.</p>{/if}
				<!-- reset:false, or the field would jump back to what the page was loaded with. -->
				<form method="POST" action="?/mode&{place(own.at)}#said" class="auth-form" use:enhance={() => async ({ update }) => update({ reset: false })}>
					<div class="field">
						<label for="mode">When somebody responds to your posts</label>
						<select id="mode" name="mode" value={own.settings.mode}>
							<option value="accept">Accept: those you allow appear, others wait</option>
							<option value="hold">Hold all: every response waits for you</option>
							<option value="off">Off: take no new ones</option>
						</select>
						<p class="field-hint">What is already shown stays.</p>
					</div>
					<button>Save</button>
				</form>
			</div>
		</details>
	{/if}
</div>
