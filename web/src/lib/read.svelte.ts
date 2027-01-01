import { SvelteSet } from 'svelte/reactivity'
import { invalidate } from '$app/navigation'
import { page } from '$app/state'
import { FOLLOWING } from './channels.ts'

// What was read in this window since the page was loaded. Said to core by a POST, and only for what somebody did: a page that was
// loaded ahead, or kept for reading offline, is not read.
const done = new SvelteSet<string>()
export const isRead = (id: string): boolean => done.has(id)

// A page that is shown, when somebody looks at it: a tab in the background is not read.
export function markShown(id: string): () => void {
	const now = () => document.visibilityState === 'visible' && (off(), void markRead(id)), off = () => document.removeEventListener('visibilitychange', now)
	document.addEventListener('visibilitychange', now)
	now()
	return off
}

export async function markRead(id: string): Promise<void> {
	const me = page.data?.me
	if (!me || me.isAnonymous || done.has(id)) return
	done.add(id)
	const body = new FormData()
	body.set('id', id)
	try {
		// keepalive: the press may lead away from this page.
		const res = await fetch('/?/read', { method: 'POST', headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }, body, keepalive: true })
		if (res.ok) return await invalidate(FOLLOWING)
	} catch {} // Offline: it stays unread, and nobody is bothered with that.
	done.delete(id)
}
