// What /u/:handle/card.json answers. `following` null means no button.
export interface PersonCard {
	handle: string
	displayName: string
	avatar: string | null
	bio: string
	link: string | null
	verified: boolean
	place: string
	site: string | null // host of the connected site they are on; null here
	profile: string // address
	// For someone on another site: their feed, and your subscription to it.
	source: { feedUrl: string; sourceId: string | null; pending: boolean } | null
	following: boolean | null
}

// Asked once per person, shared by all their names on the page; forgotten on navigation.
// By the address of their profile: the same handle can be somebody else on another site.
const cards = new Map<string, Promise<PersonCard | null>>()

export function personCard(address: string): Promise<PersonCard | null> {
	let card = cards.get(address)
	if (!card) {
		const unknown = () => {
			if (cards.get(address) === card) cards.delete(address) // may work next time
			return null
		}
		const { host, pathname } = new URL(address)
		const site = host === location.host ? '' : `?site=${encodeURIComponent(host)}`
		card = fetch(`${pathname}/card.json${site}`, { signal: AbortSignal.timeout(5000) }).then((res) => (res.ok ? (res.json() as Promise<PersonCard>) : res.status === 404 ? null : unknown())).catch(unknown)
		cards.set(address, card)
	}
	return card
}
export const remember = (address: string, card: PersonCard) => void cards.set(address, Promise.resolve(card))
export const forget = (address?: string) => void (address === undefined ? cards.clear() : cards.delete(address))

// Focus waits a little too: tabbing past a row of names asks for none of them, and the
// browser has scrolled to the name before the card is placed under it.
const WAIT_MS = { hover: 300, focus: 100, tap: 0 }
const LEAVE_MS = 200 // time to get from the name to the card
let closeOther = () => {}

// When one name's card opens and closes. One name on the page at a time has a card open
// or on its way: the last that asked, until the person moves on. `done` is called when that
// ends, card or not; `inside` tells whether something is part of the name or its card.
export function cardOpener(show: (card: PersonCard) => void, done: () => void, inside: (target: EventTarget | null) => boolean) {
	let timer: ReturnType<typeof setTimeout> | undefined
	let current: AbortController | null = null // one ask and its card; aborting takes its listeners off
	let open = false

	function close() {
		clearTimeout(timer)
		if (!current) return
		current.abort()
		current = null
		open = false
		done()
	}
	return {
		close,
		// `failed`: there is no card, and this is still what the person waits for.
		ask(address: string, how: keyof typeof WAIT_MS, failed?: () => void) {
			clearTimeout(timer) // also the one that would close it
			if (open) return
			current?.abort()
			if (closeOther !== close) closeOther()
			closeOther = close
			const mine = (current = new AbortController())
			let waiting = true

			const { signal } = mine
			const outside = (e: Event) => !inside(e.target) && close()
			window.addEventListener('scroll', () => (how === 'focus' && waiting) || close(), { signal })
			window.addEventListener('keydown', (e) => e.key === 'Escape' && close(), { signal })
			window.addEventListener('pointerdown', outside, { signal })
			window.addEventListener('focusin', outside, { signal })
			window.addEventListener('pagehide', close, { signal })

			timer = setTimeout(async () => {
				waiting = false
				const card = await personCard(address)
				if (mine !== current) return
				if (!card) {
					close()
					return failed?.()
				}
				open = true
				show(card)
			}, WAIT_MS[how])
		},
		leave() {
			if (!open) return close()
			clearTimeout(timer)
			timer = setTimeout(close, LEAVE_MS)
		}
	}
}
