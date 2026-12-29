// What /u/:handle/card.json answers. `following` null means no button.
export interface PersonCard {
	handle: string
	displayName: string
	avatar: string | null
	bio: string
	link: string | null
	verified: boolean
	place: string
	following: boolean | null
}

// Asked once per person, shared by all their names on the page; forgotten on navigation.
const cards = new Map<string, Promise<PersonCard | null>>()

export function personCard(handle: string): Promise<PersonCard | null> {
	let card = cards.get(handle)
	if (!card) {
		const unknown = () => {
			if (cards.get(handle) === card) cards.delete(handle) // may work next time
			return null
		}
		card = fetch(`/u/${encodeURIComponent(handle)}/card.json`).then((res) => (res.ok ? (res.json() as Promise<PersonCard>) : res.status === 404 ? null : unknown())).catch(unknown)
		cards.set(handle, card)
	}
	return card
}
export const remember = (card: PersonCard) => void cards.set(card.handle, Promise.resolve(card))
export const forget = () => cards.clear()

const LEAVE_MS = 200 // time to get from the name to the card
let closeOther = () => {}

// When one name's card opens and closes. At most one on the page is open.
export function cardOpener(show: (card: PersonCard) => void, hide: () => void) {
	let timer: ReturnType<typeof setTimeout> | undefined
	let open = false
	let asked = 0 // a later ask or a close makes an earlier answer count for nothing

	function close() {
		clearTimeout(timer)
		asked++
		if (!open) return
		open = false
		hide()
	}
	return {
		close,
		ask(handle: string, delay: number, failed?: () => void) {
			clearTimeout(timer) // also the one that would close it
			if (open) return
			const mine = ++asked
			timer = setTimeout(async () => {
				const card = await personCard(handle)
				if (mine !== asked) return
				if (!card) return failed?.()
				if (closeOther !== close) closeOther()
				closeOther = close
				open = true
				show(card)
			}, delay)
		},
		leave() {
			if (!open) return close()
			clearTimeout(timer)
			timer = setTimeout(close, LEAVE_MS)
		}
	}
}
