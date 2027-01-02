<script lang="ts">
	import { enhance } from '$app/forms'
	import AnswerList from '#lib/AnswerList.svelte'
	import BlockedPeople from '#lib/BlockedPeople.svelte'
	import From from '#lib/From.svelte'
	import ResponseList from '#lib/ResponseList.svelte'
	import Said from '#lib/Said.svelte'
	import SenderRules from '#lib/SenderRules.svelte'
	import { approveThere } from '#lib/networks.ts'
	import { place, reachOf, type ResponsesAnswer } from '#lib/responses.ts'
	import type { PageData, ActionData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	// Two systems (CLAUDE.md): what was done for the websites has `at`, for the networks `there`.
	const answer = $derived(form?.at ? (form as ResponsesAnswer) : null)
	const thereAnswer = $derived(form?.there ?? null)
	const own = $derived(data.own)
	const there = $derived(own?.there)
	const held = $derived(own?.settings.mode === 'hold')
	// Without reset:false the field would jump back to what the page was loaded with.
	const keep = () => async ({ update }: { update: (o: { reset: boolean }) => Promise<void> }) => update({ reset: false })
</script>

<svelte:head><title>Moderation — Settings — RSC</title></svelte:head>

<h2>Moderation</h2>
{#if !own}
	<p>Interactions from other sites are for registered members.{#if data.registrationOpen}{' '}<a href="/register">Register to keep this account.</a>{/if}</p>
{:else}
	<!-- That part is not on the page (any more). -->
	{#if !there && thereAnswer}<Said answer={{ ...thereAnswer, at: 'list' }} at="list" />{/if}

	<section aria-labelledby="new-h">
		<h3 id="new-h">New interactions</h3>
		<div class="choices">
			<div>
				<Said {answer} at="mode" />
				{#if !own.settings.siteOn}<p class="notice">Interactions are off for the whole site. Your choice applies when they are on again.</p>{/if}
				<form method="POST" action="?/mode&{place(own.at)}#said" class="auth-form" use:enhance={keep}>
					<div class="field">
						<label for="mode"><From /></label>
						<select id="mode" name="mode" value={own.settings.mode} aria-describedby="mode-hint">
							<option value="accept">Accept: those you allow appear, others wait</option>
							<option value="hold">Hold all: every interaction waits for you</option>
							<option value="off">Off: take no new ones</option>
						</select>
						<p class="field-hint" id="mode-hint">When somebody responds to your posts on their website. What is already shown stays.</p>
					</div>
					<button aria-label="Save, from websites">Save</button>
				</form>
			</div>
			{#if there}
				<div>
					<Said answer={thereAnswer} at="mode" />
					<form method="POST" action="?/modeThere&{place(own.at)}#said" class="auth-form" use:enhance={keep}>
						<div class="field">
							<label for="mode-there"><From there /></label>
							<select id="mode-there" name="mode" value={there.mode} aria-describedby="mode-there-hint">
								<option value="show">Show at once</option>
								<option value="hold">Hold until I approve</option>
								<option value="off">Off</option>
							</select>
							<p class="field-hint" id="mode-there-hint">When somebody likes, shares or answers a copy of your post. Off shows nothing from there, also not what was shown before.</p>
						</div>
						<button aria-label="Save, from Mastodon and Bluesky">Save</button>
					</form>
				</div>
			{/if}
		</div>
	</section>

	<section id="websites" aria-labelledby="websites-h">
		<h3 id="websites-h"><From /></h3>
		<p class="field-hint">Replies, likes and links to your posts from other websites.</p>
		<ResponseList {...own.list} at={own.at} {answer} waiting={own.settings.waiting} reach={reachOf(own.settings)} hash="#websites" />
	</section>

	{#if there}
		{@const count = Math.max(there.count, there.waiting.length)}
		<section id="networks" aria-labelledby="networks-h">
			<h3 id="networks-h"><From there /></h3>
			<p class="field-hint">Likes, shares and answers to the copies of your posts.</p>
			<Said answer={thereAnswer} at="list" />
			<!-- While it is off nothing waits for an answer: core counts none either. -->
			{#if there.mode === 'off'}
				<p class="notice">This is off: nothing from there is shown.</p>
			{:else if there.waiting.length}
				<h4>Waiting ({count})</h4>
				<p class="field-hint">{approveThere(there.mode)}</p>
				<AnswerList items={there.waiting} state="waiting" action="?/answer&{place(own.at)}" />
				{#if count > there.waiting.length}<p class="notice">The newest {there.waiting.length} of {count}. Decide about these, and the next ones come up.</p>{/if}
			{:else}
				<p class="notice">Nothing is waiting.</p>
			{/if}
			{#if there.mode !== 'off' && there.shown.length}
				<details class="panel">
					<summary>Shown ({there.shown.length})</summary>
					<AnswerList items={there.shown} state="shown" action="?/answer&{place(own.at)}" />
				</details>
			{/if}
			{#if there.removed.length}
				<details class="panel">
					<summary>Hidden ({there.removed.length})</summary>
					<AnswerList items={there.removed} state="removed" action="?/answer&{place(own.at)}" />
				</details>
			{/if}
		</section>
	{:else if own.thereFailed}
		<section aria-labelledby="networks-h">
			<h3 id="networks-h"><From there /></h3>
			<p class="notice" role="alert">What came from Mastodon and Bluesky can't be loaded right now. Try again shortly.</p>
		</section>
	{/if}

	<section id="limits" aria-labelledby="limits-h">
		<h3 id="limits-h">Blocked and allowed</h3>
		<h4><From /></h4>
		<SenderRules rules={own.settings.rules} {held} at={own.at} {answer} />
		{#if there}
			<h4><From there /></h4>
			<Said answer={thereAnswer} at="rules" />
			{#if there.blocked.length}<BlockedPeople people={there.blocked} action="?/lift&{place(own.at)}" />{:else}<p class="notice">Nobody is blocked.</p>{/if}
		{/if}
	</section>
{/if}

<style>
	section { border-top: 1px solid var(--color-border); margin-top: var(--space-lg); padding-top: var(--space-md); }
	h2 + section { margin-top: 0; border-top: 0; padding-top: 0; }
	h3 { margin-top: 0; }
	h4 { margin: var(--space-lg) 0 var(--space-sm); }
	.field-hint + h4 { margin-top: var(--space-md); }
	.choices { display: grid; gap: var(--space-lg); }
	.choices :is(select, button) { min-height: 44px; }
	@media (min-width: 768px) { .choices { grid-template-columns: repeat(auto-fit, minmax(20rem, 1fr)); } }
	.panel { margin-top: var(--space-md); }
</style>
