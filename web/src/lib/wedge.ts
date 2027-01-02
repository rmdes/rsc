import type { ThereAnswer } from './networks.ts'
import type { ThreadReply, TimelineEntry } from './types'
import { isWeb } from './link'

// Direct children of a post within a flat thread (resolved parent ids only).
export function childrenOf(thread: TimelineEntry[], parentId: string): TimelineEntry[] {
	return thread.filter((e) => e.inReplyToPostId === parentId)
}

// The address a reply answers, for u-in-reply-to. Core decides: the webmention it sends
// names the same one. Without a public address core names a local parent by its bare id.
export function replyTarget(entry: TimelineEntry): string | null {
	if (isWeb(entry.replyAddress)) return entry.replyAddress
	return entry.inReplyToPostId && entry.inReplyToRef === entry.inReplyToPostId ? `/post/${entry.inReplyToPostId}` : null
}

// The page elsewhere that a member's post answers, else null.
export function answeredPage(entry: TimelineEntry): string | null {
	return entry.source === 'local' && !entry.inReplyToPostId && isWeb(entry.replyAddress) ? entry.replyAddress : null
}

// Hangs members' answers under the responses they answer. In core they hang from the post,
// so they are back there once the response is no longer shown. `there`: answers on other networks.
export function underResponses<T extends TimelineEntry>(thread: T[], replies: ThreadReply[], there: ThereAnswer[] = []): T[] {
	const response = new Map(replies.flatMap((r) => r.answers.map((id) => [id, r.id])))
	return thread.map((e) => {
		const answer = there.find((a) => a.url === e.answersThere?.url && a.network === e.answersThere.network)
		return response.has(e.id) ? { ...e, inReplyToPostId: response.get(e.id) } : answer ? { ...e, inReplyToPostId: answer.key } : e
	})
}

export async function fetchThread(id: string): Promise<TimelineEntry[]> {
	const res = await fetch(`/post/${encodeURIComponent(id)}/thread.json`)
	// 410: the post is deleted, but what hangs from it may still be a conversation.
	const thread = res.ok || res.status === 410 ? (await res.json()).thread : []
	if (!res.ok && thread.length === 0) throw new Error(`thread ${res.status}`)
	return thread
}
