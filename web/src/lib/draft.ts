// Compose drafts in the browser's storage: closing the dialog (backdrop, Esc, reload)
// never loses writing. Callers clear on confirmed submit success only.
// `sent`: a plain form with it is on its way (reply/+page.svelte).
export type Draft = { content?: string; title?: string; sent?: string }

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

// For the field once the scripts run. `now` is what it holds and `refused` the text the server
// sent back in it: if they differ, somebody typed before the scripts were there. That stays,
// below an older draft.
export function restoredText(key: string, now: string, refused: string | undefined, where: Where = 'browser'): string {
	if (refused !== undefined) return now
	const draft = loadDraft(key, where).content ?? ''
	return now.includes(draft) ? now : [draft, now].filter(Boolean).join('\n\n')
}
