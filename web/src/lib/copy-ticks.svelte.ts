import { untrack } from 'svelte'
import type { CopyChoice, Network } from './networks.ts'

// The boxes of one form. They begin with what core remembers. After that only the person changes
// them: the page may load its data anew at any time, and a box must not tick itself while
// somebody writes. Another member starts anew. `uid`: a page can have more than one such form. `start`: those of a draft.
export function copyTicks(of: () => CopyChoice | undefined, uid: string, start?: () => string[] | null | undefined) {
	const member = $derived(of()?.member)
	let form = $derived.by(() => {
		void member
		return untrack(() => `${of()?.form}-${uid}`)
	})
	let ticked = $derived.by<Network[]>(() => {
		void member
		return untrack(() => {
			const kept = start?.()
			return of()?.networks.filter((n) => (kept ? kept.includes(n.network) : n.ticked)).map((n) => n.network) ?? []
		})
	})
	return {
		get form() { return form },
		get list() { return ticked },
		on: (n: Network) => ticked.includes(n),
		set(n: Network, on: boolean) { ticked = [...ticked.filter((x) => x !== n), ...(on ? [n] : [])] },
		// The form is out. Core makes no second copy for the same id, so the next post needs another.
		sent() { form = crypto.randomUUID() }
	}
}
