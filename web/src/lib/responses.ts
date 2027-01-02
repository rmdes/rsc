import type { Rsvp } from './events.ts'
import type { Start } from './types.ts'

// What the two screens for interactions from other sites share (/settings/interactions, /admin/webmentions).
export const STATES = ['waiting', 'shown', 'hidden'] as const
export type State = (typeof STATES)[number]
export type Mode = 'accept' | 'hold' | 'off'

// `text` and `postText` are plain text, `links` and `pictures` the addresses in the text. Every word and address but the post's is a stranger's.
export interface ListedResponse {
	id: string
	postId: string
	page: string
	site: string
	kind: string
	answer?: Rsvp // of an RSVP to an event
	authorName: string
	authorUrl: string
	text: string
	links: string[]
	pictures: string[]
	publishedAt: string
	picture: string | null
	network: 'mastodon' | 'bluesky' | null // if a bridge sent it from there
	changedAt: string
	decidedByAdmin: boolean
	postText: string
	start: Start | null // what began the conversation of that post
	ownerHandle: string
}
// As core sends it: `content` is the stranger's HTML and stays on the server.
export type ModeratedResponse = Omit<ListedResponse, 'text' | 'links' | 'pictures'> & { content: string }
export interface SenderRule { id: number; action: 'allow' | 'block'; covers: 'person' | 'site'; site: string; authorUrl: string; createdAt: string }

// How far an approval reaches (WebmentionStore.addRule): only that response, also what else
// waits from its sender, also what comes later, or for the admin all members who accept.
export type Reach = 'one' | 'now' | 'later' | 'members'
export const reachOf = ({ mode, siteOn }: { mode: Mode; siteOn: boolean }): Reach => (mode === 'hold' ? 'one' : mode === 'accept' && siteOn ? 'later' : 'now')
// What a button sends back: the response as it was shown. `named`: it gives an author address.
export interface SeenResponse { id: string; changedAt: string; name: string; site: string; named: boolean; reach: Reach }

// `at` is the part of the page that shows the answer, `id` the response it is about.
export interface ResponsesAnswer { at: 'list' | 'rules' | 'mode'; done?: string; error?: string; id?: string; site?: string }

export interface Place { state: State; q?: string; cursor?: string }
// The query of a place in the list: for core, for the tabs, and in a form's action, so that
// a form without JavaScript comes back to the same tab.
export function place({ state, q, cursor }: Place): string {
	const p = new URLSearchParams({ state })
	if (q) p.set('q', q)
	if (cursor) p.set('cursor', cursor)
	return p.toString()
}
