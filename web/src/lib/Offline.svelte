<script lang="ts">
	import { afterNavigate, beforeNavigate, invalidateAll } from '$app/navigation'
	import { page, updated } from '$app/state'
	import { onMount } from 'svelte'
	import { addressOf } from '../service-worker/rules.ts'
	import { drafts } from './drafts.svelte.ts'
	import { needsConnection, reached, savedAt } from './saved.ts'

	// The line on top: whether this is the page itself or a copy from before, and what has just gone out.
	let { member }: { member: string } = $props()
	let copy = $state.raw<{ at: string; why?: string }>()
	let back = $state(false) // there is a connection again, but somebody writes here
	let said = $state('') // about a button that needs a connection
	let out = $state.raw<{ location: string; words: string }>()

	$effect(() => void drafts.begin(member))

	// Also an open reply, and pictures without words: they are nowhere but on the page.
	const writing = () => !!document.querySelector('dialog[open], section.writing, form.composer li img') || [...document.querySelectorAll('textarea')].some((t) => t.value.trim()) || !!document.activeElement?.matches('input, textarea')
	function current() {
		copy = undefined
		back = false
		delete document.documentElement.dataset.saved
	}
	// One at a time: the later of two would stop the first, and the line would go while the old page stands.
	let asking = false
	async function once(work: () => Promise<void>) {
		if (asking) return
		asking = true
		await work().finally(() => (asking = false))
	}
	async function refresh() {
		// Without an answer the browser would load the page again, and what somebody wrote would be gone.
		if (!(await reached())) return void (back = false)
		await invalidateAll() // it may say that it cannot be loaded; loading it in full from here could go on for ever
		current()
		keep()
	}
	let trying = false // the browser said that there is a connection, often before there is one
	async function connected() {
		if (copy || said || trying) {
			let there = false
			await once(async () => {
				if (!(there = await reached())) return
				said = ''
				trying = false
				if (!copy) return
				if (writing()) back = true
				else await refresh()
			})
			if (!there) return
		}
		// Last: one draft may take minutes.
		const { sent } = await drafts.flush(), seen = sent.filter((s) => !s.held), last = (seen.length ? seen : sent).at(-1)
		if (last) out = { location: last.location, words: !seen.length ? 'Your post is waiting for review.' : seen.length > 1 ? `Your ${seen.length} posts are out.` : 'Your post is out.' }
	}
	// The worker keeps a page opened in full. One reached by a link it is told of, if somebody stays on it.
	function keep() {
		if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return
		const was = location.href
		setTimeout(() => was === location.href && void navigator.serviceWorker?.ready.then((r) => r.active?.postMessage({ keep: was })), 2000)
	}

	onMount(() => {
		const { saved, why } = document.documentElement.dataset
		if (saved) copy = { at: saved, why }
		const look = () => void (document.visibilityState === 'visible' && connected())
		const offline = (e: SubmitEvent) => {
			const form = e.target as HTMLFormElement
			if (!needsConnection(form, { online: navigator.onLine, kept: !!copy && !back })) return
			e.preventDefault()
			e.stopImmediatePropagation()
			said = 'That needs a connection.'
			if (navigator.onLine) void connected() // it may be back already
		}
		const online = () => {
			trying = true
			void connected()
		}
		const again = setInterval(() => ((copy && !back) || trying) && look(), 30_000)
		addEventListener('online', online)
		document.addEventListener('visibilitychange', look)
		addEventListener('submit', offline, { capture: true })
		void connected()
		return () => {
			clearInterval(again)
			removeEventListener('online', online)
			document.removeEventListener('visibilitychange', look)
			removeEventListener('submit', offline, { capture: true })
		}
	})

	// To an address with a # the browser only jumps, and the old page would stay.
	beforeNavigate(({ type, to }) => {
		if (type === 'popstate' && (copy || !navigator.onLine) && to?.url.hash) location.reload()
	})
	afterNavigate(({ type }) => {
		said = drafts.note = ''
		if (type === 'enter') {
			if (!navigator.serviceWorker?.controller) keep() // the first visit: the page came before the worker
			return
		}
		current()
		out = undefined
		// Core is down: a page from before is better than an error, and only a full load gives it.
		if (page.status === 503 || page.data.coreDown) return void window.caches?.match(addressOf(new URL(location.href)), { cacheName: 'rsc-pages' }).then((kept) => kept && location.reload())
		keep()
	})
</script>

<!-- A page left open keeps the version it was loaded with. SvelteKit looks for a newer one on every
     load, when the tab is looked at again, and once an hour. It never reloads by itself: somebody may
     be writing. -->
<div class="update" role="status">
	{#if said || drafts.note}<p>{said || drafts.note}</p>{/if}
	{#if copy}<p>{#if back}You're connected again. <button type="button" onclick={() => once(refresh)}>Show what is new</button>{:else}{copy.why === 'server' ? 'RSC does not answer' : "You're offline"}. This page is from {savedAt(copy.at, new Date())}.{/if}</p>
	{:else if out}<p>{out.words} <a href={out.location}>Look at it</a></p>
	{:else if updated.current}<p>RSC was updated. <button type="button" onclick={() => location.reload()}>Reload</button> to get the new version.</p>{/if}
</div>
