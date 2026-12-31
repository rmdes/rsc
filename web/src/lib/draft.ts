// Compose drafts in the browser's storage: closing the dialog (backdrop, Esc, reload)
// never loses writing. Callers clear on confirmed submit success only.
// `sent`: a plain form with it is on its way (reply/+page.svelte).
// The rest are the fields of an event (events.ts).
export type Draft = { content?: string; title?: string; sent?: string } & { [more: string]: string | undefined }

const PREFIX = 'rsc:draft:'

// 'tab' (sessionStorage): for a draft without a post of its own, or two tabs would overwrite
// each other's. Call it inside try: a browser may refuse the storage itself.
type Where = 'browser' | 'tab'
const storage = (where: Where) => (where === 'tab' ? sessionStorage : localStorage)

export function loadDraft(key: string, where: Where = 'browser'): Draft {
	try {
		const parsed = JSON.parse(storage(where).getItem(PREFIX + key) ?? '{}')
		return typeof parsed === 'object' && parsed !== null ? parsed : {}
	} catch {
		return {}
	}
}

export function saveDraft(key: string, draft: Draft, where: Where = 'browser'): void {
	try {
		if (Object.values(draft).some((v) => v?.trim())) storage(where).setItem(PREFIX + key, JSON.stringify(draft))
		else storage(where).removeItem(PREFIX + key)
	} catch {
		// quota/private-mode failures degrade to no persistence
	}
}

// For the field once the scripts run. `now` is what it holds, `refused` the text the server sent
// back in it, `given` a text that was shared: if they differ, somebody typed before the scripts were
// there. That stays, below an older draft. A draft comes in place of what was only given.
export function restoredText(key: string, now: string, refused: string | undefined, where: Where = 'browser', given = ''): string {
	if (refused !== undefined) return now
	const draft = loadDraft(key, where).content
	if (now === given) return draft ?? now
	return now.includes(draft ?? '') ? now : [draft, now].join('\n\n')
}

// The draft of what was shared: of its page, or else of its text. '' for neither, which has none.
export const shareKey = (to: string, text = '') => (to || text ? `share:${to || text}` : '')

// Takes the words along to the draft of another address; what that one has stays. Says what it had, or null if nothing went.
// `before`: the time before, from the same page. That address was not opened, so it gets back what it had.
export type Moved = { to: string; had: Draft }
export const putBack = (before: Moved | null) => before && saveDraft(before.to, before.had, 'tab')
export function moveDraft(from: string, to: string, { content, title }: { content: string; title: string }, before: Moved | null = null): Moved | null {
	putBack(before)
	if (!to || to === from || !(content.trim() || title.trim())) return null
	const had = loadDraft(to, 'tab')
	saveDraft(to, { content: restoredText(to, content, undefined, 'tab'), title: had.title?.trim() ? had.title : title }, 'tab')
	saveDraft(from, {}, 'tab')
	return { to, had }
}
