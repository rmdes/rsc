<script lang="ts">
	import type { ClassValue } from 'svelte/elements'
	import { tick } from 'svelte'
	import { on } from 'svelte/events'
	import { enhance, type SubmitFunction } from '$app/forms'
	import { beforeNavigate, goto } from '$app/navigation'
	import Avatar from './Avatar.svelte'
	import VerifiedMark from './VerifiedMark.svelte'
	import { shortLink } from './link'
	import { cardOpener, forget, remember, type PersonCard } from './person-card'

	// A member's name: a link to their profile. With JavaScript a small card opens on it.
	let { handle, class: cls, id }: { handle: string; class?: ClassValue; id?: string } = $props()

	const HOVER_MS = 300
	// Tabbing past a row of names asks for none of them, and the browser has scrolled to
	// the name before the card is placed under it.
	const FOCUS_MS = 100

	let link: HTMLAnchorElement
	let box = $state<HTMLElement>()
	let card = $state.raw<PersonCard | null>(null)
	let error = $state('')
	let sending = false
	let touched = false // the click about to come is a tap
	let tapped = false // and it was already used to ask for the card
	let returning = false // focus comes back from a card that closes

	const opener = cardOpener(
		(found) => {
			error = ''
			card = found
		},
		() => {
			tapped = false
			if (box?.contains(document.activeElement)) {
				returning = true
				link.focus({ preventScroll: true })
				returning = false
			}
			card = null
		}
	)
	beforeNavigate(() => {
		opener.close()
		forget()
	})
	$effect(() => opener.close)

	const enter = (e: PointerEvent) => e.pointerType !== 'touch' && opener.ask(handle, HOVER_MS)
	function leave(e: PointerEvent) {
		// Somebody using the keyboard here keeps the card when the mouse is moved away.
		if (e.pointerType !== 'touch' && !link.matches(':focus-visible') && !box?.querySelector(':focus-visible')) opener.leave()
	}
	function focusout(e: FocusEvent) {
		const to = e.relatedTarget as Node | null // null: nothing took it, or another window
		if (to && !link.contains(to) && !box?.contains(to)) opener.close()
	}
	function click(e: MouseEvent) {
		// detail is 0 for the keyboard and for screen readers: those follow the link.
		const tap = touched && e.detail > 0
		touched = false
		if (!tap || card || tapped) return
		e.preventDefault()
		tapped = true
		opener.ask(handle, 0, () => {
			tapped = false
			goto(link.href)
		})
	}

	// Under the name, or above it when there is no room; always inside the window.
	function place(el: HTMLElement) {
		const name = link.getBoundingClientRect()
		const { clientWidth, clientHeight } = document.documentElement
		const [edge, gap] = [8, 4]
		const below = name.bottom + gap
		const fits = below + el.offsetHeight <= clientHeight - edge
		el.style.left = `${Math.max(edge, Math.min(name.left, clientWidth - el.offsetWidth - edge))}px`
		el.style.top = `${Math.max(edge, fits ? below : name.top - gap - el.offsetHeight)}px`
	}
	function opened(el: HTMLElement) {
		el.showPopover?.()
		place(el)
		const off = [
			on(window, 'keydown', (e) => e.key === 'Escape' && opener.close()),
			on(window, 'scroll', opener.close),
			on(window, 'resize', () => place(el)),
			on(window, 'pointerdown', (e) => !e.composedPath().some((t) => t === el || t === link) && opener.close())
		]
		return () => off.forEach((f) => f())
	}

	// Not enhance's own way of ending: that goes to the profile page.
	const follow: SubmitFunction = ({ cancel }) => {
		if (sending || !card) return cancel()
		const changed = { ...card, following: !card.following }
		sending = true
		error = ''
		return async ({ result }) => {
			sending = false
			if (result.type === 'success') {
				remember(changed)
				if (card) card = changed
			} else {
				error = (result.type === 'failure' && result.data?.error) || "Can't do that right now. Try again shortly."
			}
			await tick()
			// Taller now, perhaps: up as far as needed, not over to the other side of the name,
			// or it would leave the pointer and close.
			if (box) box.style.top = `${Math.max(8, Math.min(box.offsetTop, document.documentElement.clientHeight - box.offsetHeight - 8))}px`
		}
	}
</script>

<a
	bind:this={link}
	class={cls}
	{id}
	href="/u/{encodeURIComponent(handle)}"
	aria-expanded={card ? true : undefined}
	onpointerdown={(e) => (touched = e.pointerType === 'touch')}
	onpointerenter={enter}
	onpointerleave={leave}
	onfocus={() => !returning && link.matches(':focus-visible') && opener.ask(handle, FOCUS_MS)}
	onfocusout={focusout}
	onclick={click}>@{handle}</a>{#if card}<div
	bind:this={box}
	class="person-card"
	popover="manual"
	role="group"
	aria-label="About {card.displayName}"
	onpointerenter={enter}
	onpointerleave={leave}
	onfocusout={focusout}
	{@attach opened}
>
	<div class="who">
		<Avatar author={{ id: '', handle: card.handle, displayName: card.displayName, kind: 'local', avatar: card.avatar }} />
		<div>
			<div class="name">{card.displayName}</div>
			<div class="own">@{card.handle}</div>
		</div>
	</div>
	{#if card.bio}<p>{card.bio}</p>{/if}
	{#if card.link || card.place || card.following !== null}
		<div class="foot">
			<div class="where">
				{#if card.link}
					<a href={card.link} rel="me nofollow noopener">{shortLink(card.link)}</a>{#if card.verified}<VerifiedMark />{/if}
				{:else}
					{card.place}
				{/if}
			</div>
			{#if card.following !== null}
				<form method="POST" action="/u/{encodeURIComponent(card.handle)}?/{card.following ? 'unfollow' : 'follow'}" use:enhance={follow}>
					<button class:quiet={card.following}>{#if card.following}Following<span class="visually-hidden">. Press to unfollow</span>{:else}Follow{/if}</button>
				</form>
			{/if}
		</div>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</div>{/if}

<style>
	/* In the top layer, but still inside a byline: text styles are set anew. Not scoped,
	   or the served link would get a class. */
	:global {
		.person-card {
			position: fixed;
			inset: auto;
			z-index: 10;
			width: min(380px, calc(100vw - 16px));
			max-height: calc(100dvh - 16px);
			overflow: auto;
			margin: 0;
			padding: var(--space-md);
			border: 2px solid var(--color-foreground);
			border-radius: var(--radius);
			background: var(--color-background);
			color: var(--color-foreground);
			box-shadow: var(--shadow-lg);
			font-family: var(--font-body);
			font-size: 0.9375rem;
			font-weight: 400;
			line-height: 1.45;
			letter-spacing: normal;
			text-transform: none;
			overflow-wrap: anywhere;

			.who {
				display: grid;
				grid-template-columns: auto minmax(0, 1fr);
				gap: var(--space-3);
			}
			.who .avatar {
				align-self: start;
				width: 64px;
				height: 64px;
				font-size: 1.75rem;
			}
			.name {
				font-family: var(--font-heading);
				font-size: 1.125rem;
				font-weight: var(--font-heading-weight);
				line-height: 1.2;
			}
			.own {
				font-weight: 600;
				color: var(--color-secondary);
			}
			p {
				margin: var(--space-3) 0 0;
			}
			.foot {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				justify-content: space-between;
				gap: var(--space-sm) var(--space-3);
				margin-top: var(--space-3);
				padding-top: var(--space-3);
				border-top: 1px solid var(--color-border);
			}
			.where {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				column-gap: var(--space-sm);
				flex: 1;
				min-width: 0;
				color: var(--color-secondary);
			}
			/* Colour and line again: a table takes them off its links. */
			.where a {
				color: var(--color-accent-text);
				text-decoration: underline;
				padding-block: var(--space-sm);
			}
			button {
				min-height: 44px;
			}
			.quiet {
				background: transparent;
				color: var(--color-foreground);
				border: 2px solid var(--color-foreground);
			}
			.quiet:hover {
				background: color-mix(in srgb, var(--color-foreground) 7%, transparent);
			}
		}
	}
</style>
