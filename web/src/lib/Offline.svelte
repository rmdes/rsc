<script lang="ts">
	import { afterNavigate, beforeNavigate, invalidateAll } from '$app/navigation'
	import { page, updated } from '$app/state'
	import { onMount } from 'svelte'
	import { version } from '$app/env'
	import { addressOf } from '../service-worker/rules.ts'
	import { drafts } from './drafts.svelte.ts'
	import { fetchEditor } from './editor.ts'
	import { reached, savedAt } from './saved.ts'

	// The line on top: whether this is the page itself or a copy from before, and what has just gone out.
	let { member, writes }: { member: string; writes: boolean } = $props()
	let copy = $state.raw<{ at: string; why?: string }>()
	let back = $state(false) // there is a connection again, but somebody writes here
	const out = $derived.by(() => {
		const seen = drafts.went.filter((s) => !s.held), last = (seen.length ? seen : drafts.went).at(-1)
		return last && { location: last.location, words: !seen.length ? 'Your post is waiting for review.' : seen.length > 1 ? `Your ${seen.length} posts are out.` : 'Your post is out.' }
	})

	$effect(() => void drafts.begin(member))

	const writing = () => !!document.querySelector('dialog[open]') || [...document.querySelectorAll('textarea')].some((t) => t.value.trim()) || !!document.activeElement?.matches('input, textarea')
	function current() {
		copy = undefined
		back = false
		delete document.documentElement.dataset.saved
	}
	async function refresh() {
		// Without an answer the browser would load the page again, and what somebody wrote would be gone.
		if (!(await reached())) return void (back = false)
		await invalidateAll()
		current()
	}
	async function connected() {
		if (!(await reached())) return
		drafts.note = ''
		await drafts.flush()
		if (!copy) return
		if (writing()) back = true
		else await refresh()
	}
	// The worker keeps a page opened in full. One reached by a link it is told of, if somebody stays on it.
	const saves = () => !!(navigator as { connection?: { saveData?: boolean } }).connection?.saveData
	function keep() {
		if (saves()) return
		const was = location.href
		setTimeout(() => was === location.href && void navigator.serviceWorker?.ready.then((r) => r.active?.postMessage({ keep: was })), 2000)
	}

	// The editor too, once for each version: then one can write without a connection.
	async function editor() {
		const had = 'rsc:editor'
		if (!writes || saves() || !navigator.serviceWorker || localStorage.getItem(had) === version) return
		await navigator.serviceWorker.ready
		if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }))
		await new Promise<unknown>((r) => (window.requestIdleCallback ?? setTimeout)(r))
		await fetchEditor()
		localStorage.setItem(had, version)
	}

	onMount(() => {
		void editor().catch(() => {}) // the next page tries again
		const { saved, why } = document.documentElement.dataset
		if (saved) copy = { at: saved, why }
		const look = () => void (document.visibilityState === 'visible' && connected())
		const offline = (e: SubmitEvent) => {
			const form = e.target as HTMLFormElement
			if ((navigator.onLine && (!copy || back)) || form.method !== 'post' || form.dataset.waits !== undefined) return // Wi-Fi without internet says it is online
			e.preventDefault()
			e.stopImmediatePropagation()
			drafts.note = 'That needs a connection.'
		}
		const again = setInterval(() => copy && !back && look(), 30_000)
		addEventListener('online', connected)
		document.addEventListener('visibilitychange', look)
		addEventListener('submit', offline, { capture: true })
		void connected()
		return () => {
			clearInterval(again)
			removeEventListener('online', connected)
			document.removeEventListener('visibilitychange', look)
			removeEventListener('submit', offline, { capture: true })
		}
	})

	// To an address with a # the browser only jumps, and the old page would stay.
	beforeNavigate(({ type, to }) => {
		if (type === 'popstate' && (copy || !navigator.onLine) && to?.url.hash) location.reload()
	})
	afterNavigate(({ type }) => {
		drafts.note = ''
		if (type === 'enter') {
			if (!navigator.serviceWorker?.controller) keep() // the first visit: the page came before the worker
			return
		}
		current()
		drafts.went = []
		// Core is down: a page from before is better than an error, and only a full load gives it.
		if (page.status === 503 || page.data.coreDown) return void window.caches?.match(addressOf(new URL(location.href)), { cacheName: 'rsc-pages' }).then((kept) => kept && location.reload())
		keep()
	})
</script>

<!-- A page left open keeps the version it was loaded with. SvelteKit looks for a newer one on every
     load, when the tab is looked at again, and once an hour. It never reloads by itself: somebody may
     be writing. -->
<div class="update" role="status">
	{#if drafts.note}<p>{drafts.note}</p>{/if}
	{#if copy}<p>{#if back}You're connected again. <button type="button" onclick={refresh}>Show what is new</button>{:else}{copy.why === 'server' ? 'RSC does not answer' : "You're offline"}. This page is from {savedAt(copy.at, new Date())}.{/if}</p>
	{:else if out}<p>{out.words} <a href={out.location}>Look at it</a></p>
	{:else if updated.current}<p>RSC was updated. <button type="button" onclick={() => location.reload()}>Reload</button> to get the new version.</p>{/if}
</div>
