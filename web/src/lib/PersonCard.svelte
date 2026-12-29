<script lang="ts">
	import { tick, type Snippet } from 'svelte'
	import { on } from 'svelte/events'
	import type { Attachment } from 'svelte/attachments'
	import { enhance, type SubmitFunction } from '$app/forms'
	import { beforeNavigate, goto } from '$app/navigation'
	import { page } from '$app/state'
	import Avatar from './Avatar.svelte'
	import VerifiedMark from './VerifiedMark.svelte'
	import { shortLink } from './link'
	import { mentionOf } from './mention-card'
	import { cardOpener, forget, personCard, remember, type PersonCard } from './person-card'

	// The card on a name. `children` puts `names` on the link itself or, for the mentions in
	// a post, on the element around its text: one set of listeners, whatever the text holds.
	// `text` is that text: when it changes, the link may be gone.
	let { children, mentions = false, text }: { children: Snippet<[names: Attachment<HTMLElement>]>; mentions?: boolean; text?: string } = $props()

	let link: HTMLAnchorElement // the name asked for last, and whose it is
	let address = ''
	let box = $state<HTMLElement>()
	let card = $state.raw<PersonCard | null>(null)
	let error = $state('')
	let sending: PersonCard | null = null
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
		},
		(target) => target instanceof Node && (link.contains(target) || !!box?.contains(target))
	)
	beforeNavigate(() => {
		opener.close()
		forget()
	})
	const shown = $derived(text) // the same text again closes nothing
	$effect(() => {
		void shown
		return opener.close
	})

	// The name an event is on, and whose it is.
	function nameAt(e: Event): { a: HTMLAnchorElement; of: string } | null {
		const a = e.target instanceof Element ? e.target.closest('a') : null
		const of = a && (mentions ? mentionOf(a) : a.href)
		return of ? { a, of } : null
	}
	function ask({ a, of }: { a: HTMLAnchorElement; of: string }, how: 'hover' | 'focus' | 'tap', failed?: () => void) {
		if (a !== link) opener.close()
		link = a
		address = of
		opener.ask(of, how, failed)
	}

	const names: Attachment<HTMLElement> = (el) => {
		const off = [
			on(el, 'pointerdown', (e) => void (touched = e.pointerType === 'touch')),
			on(el, 'pointerover', (e) => {
				const name = e.pointerType !== 'touch' && nameAt(e)
				if (name) ask(name, 'hover')
			}),
			on(el, 'pointerout', (e) => {
				const name = nameAt(e)
				if (name && name.a === link && !(e.relatedTarget instanceof Node && link.contains(e.relatedTarget))) leave(e)
			}),
			on(el, 'focusin', (e) => {
				const name = !returning && nameAt(e)
				if (name && name.a.matches(':focus-visible')) ask(name, 'focus')
			}),
			on(el, 'click', click)
		]
		return () => off.forEach((f) => f())
	}

	function leave(e: PointerEvent) {
		// Somebody using the keyboard here keeps the card when the mouse is moved away.
		if (e.pointerType !== 'touch' && !link.matches(':focus-visible') && !box?.querySelector(':focus-visible')) opener.leave()
	}
	function click(e: MouseEvent) {
		// detail is 0 for the keyboard and for screen readers: those follow the link.
		const name = touched && e.detail > 0 && nameAt(e)
		touched = false
		if (!name || (name.a === link && (card || tapped))) return
		e.preventDefault()
		const { href, origin } = name.a
		ask(name, 'tap', () => (origin === location.origin ? goto(href) : location.assign(href)))
		tapped = true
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
		const name = link
		name.after(el) // the next stop of the Tab key, also in the middle of a text
		name.setAttribute('aria-expanded', 'true')
		el.showPopover?.()
		place(el)
		const off = on(window, 'resize', () => place(el))
		return () => {
			off()
			name.removeAttribute('aria-expanded')
		}
	}

	// Not enhance's own way of ending: that goes to the profile page.
	const follow: SubmitFunction = ({ cancel }) => {
		const before = card
		if (!before || sending === before) return cancel()
		const of = address
		sending = before
		error = ''
		return async ({ result }) => {
			let after: PersonCard | null = null
			let problem = ''
			if (result.type !== 'success' && result.type !== 'redirect') {
				problem = (result.type === 'failure' && result.data?.error) || "Can't do that right now. Try again shortly."
			} else if (before.source) {
				// Subscribing answers with a redirect that names no source, so the card is asked for again.
				forget(of)
				after = await personCard(of)
				if (!after) {
					after = { ...before, following: null }
					problem = "That worked, but the card can't be shown again right now."
				}
			} else {
				after = { ...before, following: !before.following }
				// Closed since, perhaps by going to another page or account: ask again next time.
				if (card === before) remember(of, after)
				else forget(of)
			}
			if (sending === before) sending = null
			if (card !== before) return // closed, or on somebody else by now
			error = problem
			if (after) card = after
			await tick()
			// Taller now, perhaps: up as far as needed, not over to the other side of the name,
			// or it would leave the pointer and close.
			if (box) box.style.top = `${Math.max(8, Math.min(box.offsetTop, document.documentElement.clientHeight - box.offsetHeight - 8))}px`
		}
	}
	// Someone on another site is followed by their feed, with the actions the pages have.
	function action({ handle, source, following }: PersonCard): string {
		if (!source) return `/u/${encodeURIComponent(handle)}?/${following ? 'unfollow' : 'follow'}`
		return following ? `/u/${encodeURIComponent(page.data.me?.user.handle)}/following?/unsubscribe` : '/?/subscribe'
	}
</script>

{@render children(names)}{#if card}<div
	bind:this={box}
	class="person-card"
	popover="manual"
	role="group"
	aria-label="About {card.displayName}"
	onpointerenter={(e) => e.pointerType !== 'touch' && opener.ask(address, 'hover')}
	onpointerleave={leave}
	{@attach opened}
>
	<div class="who">
		<Avatar author={{ id: '', handle: card.handle, displayName: card.displayName, kind: 'local', avatar: card.avatar }} site={card.site ? new URL(card.profile).origin : ''} />
		<div>
			<div class="name">{card.displayName}</div>
			<div class="own">@{card.handle}</div>
		</div>
	</div>
	{#if card.bio}<p>{card.bio}</p>{/if}
	{#if mentions || card.link || card.place || card.following !== null}
		<div class="foot">
			{#if card.site}<div class="wide site">On <b>{card.site}</b></div>{/if}
			{#if !mentions || card.link || card.place}
				<div class={['where', { wide: mentions }]}>
					{#if card.link}
						<a href={card.link} rel="me nofollow noopener">{shortLink(card.link)}</a>{#if card.verified}<VerifiedMark />{/if}
					{:else}
						{card.place}
					{/if}
				</div>
			{/if}
			{#if mentions}<a class="open" href={card.profile}>Open profile</a>{/if}
			{#if card.following !== null}
				<form method="POST" action={action(card)} use:enhance={follow}>
					{#if card.source}<input type="hidden" name={card.following ? 'sourceId' : 'url'} value={card.following ? card.source.sourceId : card.source.feedUrl} />{/if}
					<button class:quiet={card.following}>{#if card.following}{card.source?.pending ? 'Waiting for review' : 'Following'}<span class="visually-hidden">. Press to unfollow</span>{:else}Follow{/if}</button>
				</form>
			{/if}
		</div>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</div>{/if}

<style>
	/* In the top layer, but still inside a byline or a post: text styles are set anew. Not scoped,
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
			font-style: normal;
			font-weight: 400;
			line-height: 1.45;
			text-align: start;
			white-space: normal;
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
			/* On a mention "Open profile" stands beside Follow, the rest above it. */
			.wide {
				flex-basis: 100%;
			}
			.site {
				color: var(--color-secondary);
			}
			.site b {
				color: var(--color-foreground);
				font-weight: var(--font-heading-weight);
			}
			.open {
				padding-block: var(--space-sm);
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
