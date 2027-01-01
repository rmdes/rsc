<script lang="ts">
	import { beforeNavigate } from '$app/navigation'
	import { tick } from 'svelte'
	import { on } from 'svelte/events'

	// Where a tag leads: all posts with it, or only those of whoever wrote this one. Opened by a press on any tag in the
	// post `at`; a link that is opened in a new tab, or without JavaScript, goes to all.
	let { at, whose }: { at: HTMLElement; whose: { name: string; query: string } } = $props()
	let link = $state.raw<HTMLAnchorElement | null>(null)
	const close = () => (link = null)
	beforeNavigate(close)

	$effect(() =>
		on(at, 'click', (e) => {
			if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !(e.target instanceof Element)) return
			// Our own links only: the sanitizer gives every other one another rel. And of this post, not of one inside it.
			const a = e.target.closest<HTMLAnchorElement>('a[rel="tag"]')
			if (!a || a.closest('li.post') !== at) return
			e.preventDefault()
			const again = a === link
			link = null
			if (!again) void tick().then(() => (link = a))
		})
	)

	// Under the tag, or above it when there is no room; always inside the window.
	function opened(el: HTMLElement) {
		const a = link!, place = () => {
			const r = a.getBoundingClientRect(), { clientWidth, clientHeight } = document.documentElement, below = r.bottom + 4
			el.style.left = `${Math.max(8, Math.min(r.left, clientWidth - el.offsetWidth - 8))}px`
			el.style.top = `${Math.max(8, below + el.offsetHeight <= clientHeight - 8 ? below : r.top - 4 - el.offsetHeight)}px`
		}
		a.after(el) // the next stop of the Tab key
		a.setAttribute('aria-expanded', 'true')
		el.showPopover()
		place()
		el.querySelector('a')!.focus({ preventScroll: true })
		const off = [on(window, 'resize', place), on(window, 'scroll', close), on(el, 'toggle', (e) => e.newState === 'closed' && close())]
		return () => {
			off.forEach((f) => f())
			a.removeAttribute('aria-expanded')
			if (el.contains(document.activeElement)) a.focus({ preventScroll: true })
		}
	}
</script>

<!-- One element and nothing around it: it is moved to stand behind the tag. -->
{#if link}<div class="post-menu tag-menu" popover="auto" role="group" aria-label="Posts with this tag" {@attach opened}>
	<a href={link.pathname}>All posts with #{decodeURIComponent(link.pathname.slice(5))}</a>
	<a href={link.pathname + whose.query}>Only from {whose.name}</a>
</div>{/if}

<style>
	/* In a text it would take the looks of the text's links; and it has no button to be anchored at. */
	:global(.tag-menu) { position: fixed; inset: auto; position-area: none; width: auto; min-width: 15rem; margin: 0; font-family: var(--font-body); font-size: var(--text-md); font-style: normal; line-height: 1.3; text-align: start; }
	:global(.post-menu.tag-menu > a) { width: auto; text-decoration: none; }
</style>
