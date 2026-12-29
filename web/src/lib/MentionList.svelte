<script lang="ts">
	import { on } from 'svelte/events'
	import type { Attachment } from 'svelte/attachments'
	import type { Carta } from 'carta-md'
	import { page } from '$app/state'
	import Avatar from './Avatar.svelte'
	import { tokenAt } from './mention-token'
	import type { NamedPerson } from './types'

	// The people that match the name being typed. `post`: the one being edited, whose names
	// keep their people.
	let { carta, post }: { carta: Carta; post?: string } = $props()
	const id = $props.id()

	let people = $state.raw<NamedPerson[]>([])
	let at = $state(0)
	let token: ReturnType<typeof tokenAt> = null
	let dismissed = -1 // where the name starts on which Escape was pressed
	let timer: ReturnType<typeof setTimeout> | undefined
	let asking: AbortController | undefined

	function stop() {
		clearTimeout(timer)
		asking?.abort()
	}
	function close() {
		stop()
		token = null
		people = []
	}
	const current = () => tokenAt(carta.input!.textarea.value, carta.input!.textarea.selectionStart)

	function typed(e: Event) {
		// An input method shows its candidates at the caret and needs the same keys. On a phone
		// they are in the keyboard, and there plain English is "composed" too.
		if ((e as InputEvent).isComposing && !matchMedia('(pointer: coarse)').matches) return close()
		const found = current()
		if (found?.start !== dismissed) dismissed = -1
		if (!found || dismissed >= 0 || !page.data.me || page.data.me.isAnonymous) return close()
		stop()
		token = found
		// Until the answer is here: those of the last one who still match, so that Enter never
		// picks somebody else.
		const q = found.q.toLowerCase()
		people = people.filter((p) => p.handle.startsWith(q) || p.displayName.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).some((word) => word.startsWith(q)))
		at = 0
		timer = setTimeout(() => ask(found.q), 150)
	}

	async function ask(q: string) {
		const { signal } = (asking = new AbortController())
		let found: NamedPerson[] = []
		try {
			const res = await fetch(`/people.json?${new URLSearchParams({ q, ...(post && { post }) })}`, { signal })
			if (res.ok) found = await res.json()
		} catch {
			// no list, then: a typed name works too
		}
		if (signal.aborted) return
		const chosen = at > 0 ? people[at] : undefined
		people = found
		at = Math.max(0, found.findIndex((p) => p.handle === chosen?.handle && p.site === chosen.site))
	}

	// The caret has moved without typing.
	function moved() {
		if (token && current()?.start !== token.start) close()
	}

	function pick(person: NamedPerson) {
		const { textarea, history } = carta.input!
		const { start } = token!
		const text = textarea.value
		// All of the name if it stands there already, and the space behind it: `insert` has one.
		let end = textarea.selectionStart
		if (text.slice(start + 1, start + 1 + person.handle.length).toLowerCase() === person.handle) end = Math.max(end, start + 1 + person.handle.length)
		if (text[end] === ' ') end++
		close()
		// Two steps of their own, so that undo brings back exactly what was typed.
		history.saveState(text, textarea.selectionStart, { force: true })
		carta.input!.removeAt(start, end - start)
		carta.input!.insertAt(start, person.insert)
		textarea.setSelectionRange(start + person.insert.length, start + person.insert.length)
		history.saveState(textarea.value, textarea.selectionStart, { force: true })
		carta.input!.update()
	}

	function key(e: KeyboardEvent) {
		if (!people.length || e.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
		if (e.key === 'ArrowDown') at = (at + 1) % people.length
		else if (e.key === 'ArrowUp') at = (at - 1 + people.length) % people.length
		else if (e.key === 'Enter' || e.key === 'Tab') pick(people[at])
		else if (e.key === 'Escape') {
			dismissed = token!.start
			close()
		} else return
		// Not a new line or an indent of Carta's, and Escape leaves the dialog open.
		e.preventDefault()
		e.stopImmediatePropagation()
	}

	$effect(() => {
		const { textarea } = carta.input!
		const off = [
			on(textarea, 'input', typed),
			on(textarea, 'compositionend', typed),
			on(textarea, 'keydown', key, { capture: true }), // before Carta's own
			on(textarea, 'keyup', moved),
			on(textarea, 'click', moved),
			on(textarea, 'blur', close)
		]
		return () => {
			off.forEach((f) => f())
			stop()
		}
	})

	const open = $derived(people.length > 0)
	$effect(() => {
		const { textarea } = carta.input!
		if (!open) return
		textarea.setAttribute('aria-autocomplete', 'list')
		textarea.setAttribute('aria-controls', id)
		return () => {
			for (const name of ['aria-autocomplete', 'aria-controls', 'aria-activedescendant']) textarea.removeAttribute(name)
		}
	})
	$effect(() => {
		if (open) carta.input!.textarea.setAttribute('aria-activedescendant', `${id}-${at}`)
	})

	// Under the line, or above it where there is more room; always inside what the keyboard of
	// a phone leaves free. Carta's bindToCaret does neither, and leaves a narrow window.
	function place(el: HTMLElement) {
		if (!token) return
		const [edge, gap] = [8, 4]
		const input = carta.input!
		const box = input.textarea.getBoundingClientRect()
		const caret = input.getCursorXY(token.start)
		const row = input.getRowHeight()
		const view = window.visualViewport!
		// The page can be scrolled until the line is out of sight; the list stays.
		const line = Math.max(view.offsetTop, Math.min(box.top + caret.top, view.offsetTop + view.height - row))
		const under = line + row + gap
		const above = line - gap - view.offsetTop - edge
		const below = view.offsetTop + view.height - edge - under
		const height = el.scrollHeight + el.offsetHeight - el.clientHeight
		const up = height > below && above > below
		const shown = Math.min(height, Math.max(up ? above : below, 0))
		el.style.maxHeight = `${shown}px`
		el.style.top = `${up ? line - gap - shown : under}px`
		el.style.left = `${Math.max(edge, Math.min(box.left + caret.left, document.documentElement.clientWidth - el.offsetWidth - edge))}px`
	}
	// In the top layer, so nothing has to be moved out of the dialog.
	const opened: Attachment<HTMLElement> = (el) => {
		el.showPopover?.()
		$effect(() => {
			void people
			place(el)
			el.children[at]?.scrollIntoView({ block: 'nearest' })
		})
		const again = (e: Event) => void (e.target !== el && place(el))
		const off = [
			on(window, 'resize', again),
			on(window, 'scroll', again, { capture: true }),
			on(window.visualViewport!, 'resize', again),
			on(window.visualViewport!, 'scroll', again)
		]
		return () => off.forEach((f) => f())
	}

	// mousedown, not click: the text keeps the focus.
	function press(e: MouseEvent) {
		e.preventDefault()
		const row = e.target instanceof Element ? e.target.closest('li') : null
		if (row && e.button === 0) pick(people[[...row.parentElement!.children].indexOf(row)])
	}
</script>

<div class="visually-hidden" role="status">{open ? `${people.length === 1 ? '1 person' : `${people.length} people`}. Arrow keys to choose, Enter to pick.` : ''}</div>
{#if open}
	<ul {id} class="mention-list" popover="manual" role="listbox" aria-label="People" tabindex="-1" onmousedown={press} {@attach opened}>
		{#each people as person, i (`${person.handle}@${person.site ?? ''}`)}
			<li id="{id}-{i}" role="option" aria-selected={i === at}>
				<Avatar author={{ id: '', kind: 'local', handle: person.handle, displayName: person.displayName, avatar: person.avatar }} site={person.site ? `https://${person.site}` : ''} />
				<span class="who"><b>{person.displayName}</b><span>@{person.handle}</span></span>
				{#if person.site}<span class="site">{person.site}</span>{/if}
			</li>
		{/each}
	</ul>
{/if}
