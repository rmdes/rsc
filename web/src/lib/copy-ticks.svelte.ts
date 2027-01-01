import { untrack } from 'svelte'
import type { CopyChoice, Network } from './networks.ts'

type Told = (ticked: string[], byHand: boolean) => void
// The boxes of one form. They begin with `start`, the ticks of a draft, or with what core remembers. After that only the
// person changes them: the page may load its data anew at any time, or without them for a while, and a box must not tick
// itself while somebody writes. Another member starts anew. `uid`: a page can have more than one such form. `off`: unticked
// elsewhere in this form; `hand`: told of each press. `changed`: told which are ticked, at first and with each change; nothing while there are no boxes.
export function copyTicks(of: () => CopyChoice | undefined, uid: string, { start, off = () => [], hand, changed }: { start?: () => string[] | null | undefined; off?: () => string[]; hand?: (n: Network, on: boolean) => void; changed?: Told } = {}) {
	const member = $derived(of()?.member)
	let form = $derived.by(() => {
		void member
		return untrack(() => `${of()?.form}-${uid}`)
	})
	let own: { of: string; list: Network[] } | undefined
	let ticked = $derived.by<Network[]>(() => {
		const who = member
		return untrack(() => {
			if (who && own?.of !== who) {
				const kept = start?.()
				own = { of: who, list: of()!.networks.filter((n) => (kept ? kept.includes(n.network) : n.ticked)).map((n) => n.network) }
			}
			return own?.list ?? []
		})
	})
	const list = $derived(ticked.filter((n) => !off().includes(n) && of()?.networks.some((c) => c.network === n)))
	let byHand = false
	$effect(() => {
		if (!of()) return
		const now = list
		untrack(() => changed?.(now, byHand))
		byHand = false
	})
	return {
		get form() { return form },
		get list() { return list },
		on: (n: Network) => list.includes(n),
		set(n: Network, on: boolean) {
			byHand = true
			ticked = [...ticked.filter((x) => x !== n), ...(on ? [n] : [])]
			if (own) own.list = ticked
			hand?.(n, on)
		},
		// The form is out. Core makes no second copy for the same id, so the next post needs another.
		sent() { form = crypto.randomUUID() }
	}
}

// The boxes of New: those of a post (`copied`) and those of a like, one kind at a time. kept: the ticks of a draft, which are of
// one kind; the other then begins without any. What a member unticked in one is unticked in the other too: RSC never ticks it again.
export function bothKinds(copied: () => boolean, kept: string[] | null | undefined, ticked?: Told) {
	const first = untrack(copied)
	let off = $state.raw<string[]>([])
	const kind = (is: boolean) => {
		const box = {
			ticks: null as string[] | null,
			start: is === first ? kept : kept && [],
			changed(list: string[], byHand: boolean) {
				box.ticks = list
				if (is === copied()) ticked?.(list, byHand)
			}
		}
		return box
	}
	const post = kind(true), act = kind(false)
	$effect(() => {
		const { ticks } = copied() ? post : act
		untrack(() => ticks && ticked?.(ticks, false)) // no boxes: the draft keeps what it has
	})
	return {
		post, act,
		get off() { return off },
		hand(n: string, on: boolean) { off = [...off.filter((x) => x !== n), ...(on ? [] : [n])] }
	}
}
