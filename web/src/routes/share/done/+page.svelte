<script lang="ts">
	import { enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { goto, invalidateAll } from '$app/navigation'
	import AboutCard from '#lib/AboutCard.svelte'
	import CopiesLine from '#lib/CopiesLine.svelte'
	import LeftCopies from '#lib/LeftCopies.svelte'
	import MissedCopies from '#lib/MissedCopies.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import { ANSWERS } from '#lib/events.ts'
	import { saidOf } from '#lib/kinds.ts'
	import { named, troubleText } from '#lib/networks.ts'
	import { answeredPage } from '#lib/wedge.ts'
	import type { ActionData, PageData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const post = $derived(data.post)
	const answered = $derived(post ? answeredPage(post) : null)
	const heading = $derived.by(() => {
		if (data.undone) return 'Taken back'
		if (!post) return 'Waiting'
		const goes = ANSWERS.find((a) => a.is === post.act?.answer)
		if (goes) return `You said: ${goes.label}`
		const words = saidOf(post.postKind ?? 'note', post.act)?.words
		if (!words || !(post.act || answered)) return 'Posted'
		return data.fresh || post.postKind === 'reply' || post.postKind === 'quote' ? words[0].toUpperCase() + words.slice(1) : `You had ${words} this already`
	})
	const onWay = $derived(data.sent.filter((c) => c.state === 'waiting' || c.state === 'sending'))
	const troubles = $derived(data.sent.filter((c) => c.state === 'refused' || c.state === 'unclear'))

	let busy = $state(false)
	let js = $state(false) // then the browser asks, else the page
	$effect(() => void (js = true))
	// The card of the page and the copies come a moment later: looked at twice, as in Post.svelte.
	$effect(() => {
		if (busy || !data.fresh || !post) return
		const age = Date.now() - Date.parse(post.publishedAt)
		const next = [3000, 10_000].find((at) => at > age)
		if (next === undefined) return
		const timer = setTimeout(() => void invalidateAll(), next - age)
		return () => clearTimeout(timer)
	})
	// In place of this page, so that one step back still leaves RSC.
	const undo: SubmitFunction = ({ cancel }) => {
		if (busy || (data.asks && !confirm("Remove this post? This can't be undone."))) return cancel()
		busy = true
		return async ({ result, update }) => {
			if (result.type === 'redirect') await goto(result.location, { replace: true })
			else await update()
			busy = false
		}
	}
</script>

<svelte:head><title>{heading} — {data.site.name}</title></svelte:head>

<div class="lens talk">
	<header class="page-head"><h1>{heading}</h1></header>
	<div class="done">
		{#if data.undone}
			<LeftCopies left={data.left} />
			{#if !data.left.length}<p>Your post is deleted.</p>{/if}
		{:else if !post}
			<p>An admin has to approve you first. Your post is on <a href="/">the front page</a>, where only you see it.</p>
		{:else}
			{#if post.act}<AboutCard {post} brief />{:else if answered}<PageCard url={answered} card={post.pageCard} said />{/if}
			<CopiesLine {post} />
			{#if onWay.length}<p class="field-hint" role="status">On its way to {named(onWay)}.</p>{/if}
			{#each troubles as c (c.network)}<p class="error">{troubleText({ ...c, postGone: false })}</p>{/each}
			<MissedCopies missed={data.missedCopies} />
			{#if form && 'error' in form}<p class="error" role="alert">{form.error}</p>{/if}
			<div class="next">
				<a class="btn" href="/post/{encodeURIComponent(post.id)}">Look at it</a>
				{#if data.fresh}
					<form method="POST" action="?id={encodeURIComponent(post.id)}&/undo" use:enhance={undo}>
						{#if data.asks && !js}
							<details class="confirm-gate">
								<summary class="danger-link">Undo</summary>
								<p class="field-hint">Your post is deleted, with your words and pictures. This can't be undone.</p>
								<button>Delete my post</button>
							</details>
						{:else}
							<button class="outline" disabled={busy}>{busy ? 'One moment…' : 'Undo'}</button>
						{/if}
					</form>
				{/if}
			</div>
		{/if}
		{#if !data.undone}<p class="field-hint">Go back to return to what you were reading.</p>{/if}
	</div>
</div>

<style>
	.done { display: grid; grid-template-columns: minmax(0, 40rem); gap: var(--space-md); }
	.done p { margin: 0; }
	.next { display: flex; flex-wrap: wrap; gap: var(--space-3); }
</style>
