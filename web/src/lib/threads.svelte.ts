import type { TimelineEntry } from './types.ts'
import { fetchThread } from './wedge.ts'

// The threads opened in a list of posts, by post id. Snapshots only: reload repairs.
export function openThreads() {
	const open = $state<Record<string, TimelineEntry[]>>({})
	const loading = $state<Record<string, boolean>>({})
	async function toggle(id: string) {
		if (open[id]) {
			delete open[id]
			return
		}
		if (loading[id]) return
		loading[id] = true
		try {
			open[id] = await fetchThread(id)
		} catch {
			// Leave it closed; the href is still a live link to the conversation.
		} finally {
			delete loading[id]
		}
	}
	// After a reply was sent into it.
	async function reload(id: string) {
		if (open[id]) open[id] = await fetchThread(id).catch(() => open[id])
	}
	// What Post.svelte takes as `replies`; null without any.
	const of = (post: TimelineEntry) =>
		post.replyCount ? { count: post.replyCount, expanded: !!open[post.id], busy: !!loading[post.id], toggle: () => toggle(post.id), reload: () => reload(post.id), thread: open[post.id] } : null
	return { of }
}
