// The apps that may post or read as a member (core/src/apps).
export type Right = 'create' | 'update' | 'delete' | 'media' | 'read' | 'follow' | 'channels'
export interface AllowedApp { id: string; name: string; place: string; rights: Right[]; networks: boolean; addedAt: string; usedAt: string }
// other: what else it asked for, which RSC does not give; an app's own words.
// back: where the app hears that this did not work.
export type AppAsks = { name: string; place: string; rights: Right[]; other: string[]; no: string } | { error: string; back?: string }

const WORDS: Record<Right, string> = { create: 'posts', update: 'changes', delete: 'deletes', media: 'adds pictures', read: 'reads your channels', follow: 'changes what you follow', channels: 'changes what you follow' }
export function mayDo({ rights, networks }: Pick<AllowedApp, 'rights' | 'networks'>): string {
	const all = [...new Set(rights.map((r) => WORDS[r])), ...(networks ? ['posts to your networks'] : [])].join(', ')
	return all.charAt(0).toUpperCase() + all.slice(1)
}

const WHY: Record<string, string> = {
	app: 'This link does not say which app asks. Start again in the app.',
	back: 'The app wants the answer at an address that its own page does not name. So RSC sends nothing there.',
	busy: 'Too many apps asked in the last hour. Try again later.',
	request: 'The app asked in a way that RSC does not know. Whoever makes the app can fix that.'
}
export const whyNot = (code: string): string => WHY[code] ?? 'That did not work. Try again shortly.'
