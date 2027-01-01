// What the service worker may keep (spec 2027-01-01-offline §1). A new route is not kept until it is added here.
const KEPT = [/^\/$/, /^\/for-you$/, /^\/about$/, /^\/post\/[^/]+$/, /^\/u\/[^/]+(\/following)?$/, /^\/p\/[^/]+$/, /^\/tag\/[^/]+$/]
export const savable = (url: URL): boolean => KEPT.some((r) => r.test(url.pathname))
// A page opened in full. A frame in a stranger's post keeps its own headers, by which the server knows it (lib/server/opened.ts).
export const opensPage = ({ mode, destination }: Pick<Request, 'mode' | 'destination'>, url: URL): boolean =>
	mode === 'navigate' && destination === 'document' && !url.pathname.startsWith('/api/')
// Without what is only said once.
export function addressOf(url: URL): string {
	const q = new URLSearchParams(url.search)
	for (const k of ['replied', 'missed', 'held', 'left', 'feed', 'sub']) q.delete(k)
	return url.pathname + (q.size ? `?${q}` : '')
}
// No "..": the words of a post are in the page too.
export const filesIn = (html: string): string[] => [...new Set([...html.matchAll(/_app\/immutable\/[\w/-]+(\.[\w-]+)+/g)].map(([f]) => `/${f}`))]
export const isSilent = (res: Response): boolean => [502, 503, 504].includes(res.status) || res.headers.get('x-rsc-page') === 'down'
export const withMark = (html: string, at: string, why: 'offline' | 'server'): string => html.replace('<html', `<html data-saved="${at}" data-why="${why}"`)
// Svelte writes only these two as entities in a title.
export const titleIn = (html: string): string => (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '').trim().replaceAll('&lt;', '<').replaceAll('&amp;', '&')
