import type { Rsvp } from './events'

export const ACTS = ['repost', 'like', 'bookmark'] as const
export type ActName = (typeof ACTS)[number]

// How often a post was reposted and liked, and the reader's own posts that do so. written: those with
// words, which one press must not delete. answer: whether they go, if it is an event.
export interface Numbers { reposts: number; likes: number; mine: Record<ActName, string | null> | null; written?: ActName[]; answer?: { id: string; is: Rsvp; words: boolean } }

// Core's own words are for programs.
export function refusal(status: number | undefined, code?: string): string {
	if (code === 'guest') return 'Register to do that.'
	if (code === 'waiting') return 'This comes with your approval.'
	if (status === 401) return 'You are no longer logged in.'
	if (status === 404) return 'That post is no longer here.'
	if (status === 429) return 'That was a lot at once. Try again in a few minutes.'
	return 'That did not work. Try again in a moment.'
}
