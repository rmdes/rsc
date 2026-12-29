// What the two screens for responses from other sites share (/responses, /admin/webmentions).
export const STATES = ['waiting', 'shown', 'hidden'] as const
export type State = (typeof STATES)[number]
export type Mode = 'accept' | 'hold' | 'off'

// `text` and `postText` are plain text. Every word and address but the post's is a stranger's.
export interface ListedResponse {
	id: string
	postId: string
	page: string
	site: string
	kind: string
	authorName: string
	authorUrl: string
	text: string
	publishedAt: string
	changedAt: string
	decidedByAdmin: boolean
	postText: string
	ownerHandle: string
}
// As core sends it: `content` is the stranger's HTML and stays on the server.
export type ModeratedResponse = Omit<ListedResponse, 'text'> & { content: string }
export interface SenderRule { id: number; action: 'allow' | 'block'; covers: 'person' | 'site'; site: string; authorUrl: string; createdAt: string }

// What a button sends back: the response as it was shown. `named`: it gives an author address.
// `later`: approving also shows what this sender sends later.
export interface SeenResponse { id: string; changedAt: string; name: string; site: string; named: boolean; later: boolean }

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
