import type { Rsvp } from './events.ts'
import { POST_TYPES, type TypeName } from './post-types.ts'

// Opens the New window from anywhere: its list of drafts, one of them, or a new post with what is given. Read by ComposerDialog.svelte.
export type Ask = { list: true } | { draft: string } | { type?: TypeName; to?: string; text?: string; cut?: boolean; lost?: boolean }
let ask = $state.raw<Ask | null>(null)
export const composer = {
	get ask() { return ask },
	set ask(v: Ask | null) { ask = v }
}

// "Next" had no answer: none at all, or one that only says that core gave none.
export const unanswered = (r: { type: string; status?: number }): boolean => r.type === 'error' || (r.type === 'failure' && [502, 503, 504].includes(r.status ?? 0))

// What the server would refuse. Without a connection that would come too late. event: it answers one.
export function lacks({ type, title, content, goes, event, pictures }: { type: TypeName; title: string; content: string; goes: Rsvp | ''; event: boolean; pictures: number }): string {
	if (type === 'article' && !title.trim()) return 'Give your article a title.'
	if (type === 'event' && !title.trim()) return 'Give your event a name.'
	if (type === 'photo' && !pictures) return 'Add a picture first.'
	if (type === 'rsvp') return goes ? '' : 'Choose an answer.'
	if (!POST_TYPES[type].words || content.trim() || (goes && event)) return ''
	return event ? 'Choose an answer or write something.' : 'Write something first.'
}
