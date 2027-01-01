import type { TypeName } from './post-types.ts'

// Opens the New window from anywhere: its list of drafts, or a new post with what is given. Read by ComposerDialog.svelte.
export type Ask = { list: true } | { type?: TypeName; to?: string; text?: string }
let ask = $state.raw<Ask | null>(null)
export const composer = {
	get ask() { return ask },
	set ask(v: Ask | null) { ask = v }
}
