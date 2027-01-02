import { isId, shareIn } from '../lib/share.ts'

// What the service worker may keep (spec 2027-01-01-offline §1). A new route is not kept until it is added here.
const KEPT = [/^\/$/, /^\/for-you$/, /^\/about$/, /^\/post\/[^/]+$/, /^\/u\/[^/]+(\/(following|feeds|channels))?$/, /^\/p\/[^/]+$/, /^\/tag\/[^/]+$/]
export const savable = (url: URL): boolean => KEPT.some((r) => r.test(url.pathname))
// A page opened in full. A frame in a stranger's post keeps its own headers, by which the server knows it (lib/server/opened.ts).
export const opensPage = ({ mode, destination }: Pick<Request, 'mode' | 'destination'>, url: URL): boolean =>
	mode === 'navigate' && destination === 'document' && !url.pathname.startsWith('/api/')
// What a phone shares (take.ts). Not in a frame: a page of a stranger would do it unseen.
export const isShare = (request: Pick<Request, 'method' | 'mode' | 'destination'>, url: URL, own: string): boolean =>
	request.method === 'POST' && url.origin === own && url.pathname === '/share' && opensPage(request, url)
// Without what is only said once.
export function addressOf(url: URL): string {
	const q = new URLSearchParams(url.search)
	for (const k of ['replied', 'missed', 'held', 'left', 'feed', 'sub']) q.delete(k)
	return url.pathname + (q.size ? `?${q}` : '')
}
// The offline page for an address: for a share, and for New, with what it opens New with there.
export function offlineAt({ pathname, search, searchParams: q }: URL): string {
	const draft = q.get('draft'), photos = isId(draft) && { type: 'photo', draft } // made by take.ts
	const own = () => Object.fromEntries(['type', 'to', 'text', 'lost', ...(q.get('text') ? ['cut'] : [])].flatMap((k) => (q.get(k) ? [[k, q.get(k)!]] : [])))
	const wanted: Record<string, string> = pathname === '/share' ? photos || (shareIn(q) ?? { type: 'note' }) : pathname === '/new' ? photos || { type: 'note', ...own() } : { from: pathname + search }
	return `/offline?${new URLSearchParams(wanted)}`
}
// Only from the tags that SvelteKit writes in the head: the words of a post are in the page too, and may look the same.
export const filesIn = (html: string): string[] =>
	[...new Set([...html.split('</head>', 1)[0].matchAll(/<(?:link|script)\s[^>]*?(?:href|src)="[./]*(\/_app\/immutable\/[\w/-]+(?:\.[\w-]+)+)"/g)].map(([, f]) => f))].slice(0, 200)
export const isSilent = (res: Response): boolean => [502, 503, 504].includes(res.status) || res.headers.get('x-rsc-page') === 'down'
export const withMark = (html: string, at: string, why: 'offline' | 'server'): string => html.replace('<html', `<html data-saved="${at}" data-why="${why}"`)
// Svelte writes only these two as entities in a title.
export const titleIn = (html: string): string => (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '').trim().replaceAll('&lt;', '<').replaceAll('&amp;', '&')
export const PATIENT = 5000 // without an answer of the server, a slow store is all there is
// undefined: it failed, or took too long. The stores may do either, and no page waits for that.
export const within = <T>(work: Promise<T>, ms = 1000, fails = false): Promise<T | undefined> =>
	new Promise((done, fail) => {
		const slow = setTimeout(done, ms, undefined)
		work.then(done, fails ? fail : () => done(undefined)).finally(() => clearTimeout(slow))
	})
// What the keeper needs of an answer. A copy that nobody reads would stay in memory, so it has a body only if that is kept.
export function copyOf(url: URL, res: Response): Response | null {
	const { status, headers } = res
	if (res.redirected || ![200, 404, 410].includes(status) || !headers.has('x-rsc-page')) return null
	return status === 200 && savable(url) ? res.clone() : new Response(null, { status, headers })
}
