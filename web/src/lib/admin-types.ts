import type { SourceProblem } from '#lib/types.ts'

export interface AdminSource {
	source: { id: string; canonicalUrl: string; attributionMode: 'single_publisher' | 'aggregate'; createdAt: string }
	group: 'instance' | 'author' | 'feed'
	status: 'blocked' | 'pending' | 'quarantined' | 'paused' | 'revoked' | 'active'
	name: string
	lastFetchedAt: string | null
	federationStatus: 'none' | 'pending' | 'approved'
	subscriptionCounts: { active: number; pending: number; pendingReview: number }
	addedBy: { handle: string; displayName: string }[]
	problem?: SourceProblem
}
export interface DeleteCounts { posts: number; followers: number; authors: number; keptAuthors: number }
export interface AdminSourceDetail extends AdminSource {
	deletePreview: (DeleteCounts & { ifBlocked: DeleteCounts }) | null
	linkCards: boolean // this feed's own switch
	linkCardsOffBy?: 'instance' | null // on here, but its instance's is off
}

export const VERB_LABEL: Record<string, string> = {
	pause: 'Pause', resume: 'Resume', quarantine: 'Quarantine', allow: 'Allow', approve: 'Approve', reject: 'Reject',
	revoke: 'Revoke', reconnect: 'Reconnect', block: 'Block', unblock: 'Unblock'
}

// What an item offers in its present state: an action or its way back, never both.
export function verbsFor(s: Pick<AdminSource, 'group' | 'status' | 'federationStatus'>): string[] {
	if (s.status === 'blocked') return ['unblock']
	if (s.status === 'pending') return ['approve', 'reject', 'block']
	const link = s.group !== 'instance' ? [] : [s.federationStatus === 'none' ? 'reconnect' : 'revoke']
	if (s.status === 'quarantined') return ['allow', 'block', ...link]
	return [s.status === 'paused' ? 'resume' : 'pause', 'quarantine', 'block', ...link]
}
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
export const followersOf = (s: AdminSource) => s.subscriptionCounts.active + s.subscriptionCounts.pending + s.subscriptionCounts.pendingReview

// The item to open after a delete: the one below, else the one above.
export function nextId(ids: string[], id: string): string {
	const i = ids.indexOf(id)
	return i < 0 ? '' : (ids[i + 1] ?? ids[i - 1] ?? '')
}
export function here(d: { q: string | null; cursor: string | null }, open?: string | null): string {
	const p = new URLSearchParams()
	if (d.q) p.set('q', d.q)
	if (d.cursor) p.set('cursor', d.cursor)
	if (open) p.set('open', open)
	return p.size ? `&${p}` : ''
}
