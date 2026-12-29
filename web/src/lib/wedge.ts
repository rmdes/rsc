import type { TimelineEntry } from './types'

// Direct children of a post within a flat thread (resolved parent ids only).
export function childrenOf(thread: TimelineEntry[], parentId: string): TimelineEntry[] {
	return thread.filter((e) => e.inReplyToPostId === parentId)
}

const isWeb = (v: string | null | undefined): v is string => !!v && URL.canParse(v) && /^https?:$/.test(new URL(v).protocol)

// The address a reply answers, for u-in-reply-to: a remote parent's own, a local parent's
// here, else what the reply itself names. Null rather than a bare guid.
export function replyTarget(entry: TimelineEntry, known: TimelineEntry[]): string | null {
	const parent = entry.inReplyToPostId ? known.find((e) => e.id === entry.inReplyToPostId && !e.placeholder) : undefined
	if (parent?.source === 'local') return `/post/${parent.id}`
	const address = [parent?.url, entry.inReplyTo, entry.inReplyToRef].find(isWeb)
	if (address) return address
	// Core names a local parent by its bare id when it knows no public address.
	return entry.inReplyToPostId && entry.inReplyToRef === entry.inReplyToPostId ? `/post/${entry.inReplyToPostId}` : null
}

export async function fetchThread(id: string): Promise<TimelineEntry[]> {
	const res = await fetch(`/post/${encodeURIComponent(id)}/thread.json`)
	if (!res.ok) throw new Error(`thread ${res.status}`)
	return (await res.json()).thread
}
