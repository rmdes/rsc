import type { Rsvp } from './events'

export const ACTS = ['repost', 'like', 'bookmark'] as const
export type ActName = (typeof ACTS)[number]

// How often a post was reposted and liked, and the reader's own posts that do so. written: those with
// words, which one press must not delete. answer: whether they go, if it is an event.
export interface Numbers { reposts: number; likes: number; mine: Record<ActName, string | null> | null; written?: ActName[]; answer?: { id: string; is: Rsvp; words: boolean } }

// A press without a connection waits in Drafts.
export const SAVED = "Saved. It goes out when you're connected."
export const NEEDS = 'That needs a connection.'
export const WITH_WORDS = 'It waits in Drafts, with your words.' // not by one press
export const WAITS = 'waits for a connection' // what a button says of itself
// null: there was no answer at all.
export async function sendAct(body: FormData): Promise<{ id?: string | null; ask?: string | null } | null> {
	try {
		const res = await fetch('/act', { method: 'POST', headers: { accept: 'application/json' }, body })
		if ([502, 503, 504].includes(res.status)) return null
		const answer = (await res.json()) as { id?: string | null; ask?: string | null; error?: string }
		if (!res.ok) throw new Error(answer.error || refusal(undefined))
		return answer
	} catch (err) {
		if (err instanceof TypeError) return null
		throw err instanceof SyntaxError ? new Error(refusal(undefined)) : err
	}
}

// Core's own words are for programs.
export function refusal(status: number | undefined, code?: string): string {
	if (code === 'guest') return 'Register to do that.'
	if (code === 'waiting') return 'This comes with your approval.'
	if (status === 401) return 'You are no longer logged in.'
	if (status === 404) return 'That post is no longer here.'
	if (status === 429) return 'That was a lot at once. Try again in a few minutes.'
	return 'That did not work. Try again in a moment.'
}
