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
	return { open, loading, toggle }
}
