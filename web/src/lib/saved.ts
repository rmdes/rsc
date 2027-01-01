// The pages that the service worker keeps (service-worker/keeper.ts), as a reader sees them.

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

export function savedAt(iso: string, now: Date): string {
	const at = new Date(iso), clock = CLOCK.format(at)
	return at.toDateString() === now.toDateString() ? clock : `${DAY.format(at)}, ${clock}`
}

// A path of this site. Anybody can write a link to the offline page.
export const pathOnly = (v: string | null): string | null =>
	v?.startsWith('/') && URL.parse(v, 'http://here')?.origin === 'http://here' ? v : null

// Something core answers, or 503: whether RSC can be reached at all.
export const reached = (): Promise<boolean> => fetch('/manifest.webmanifest', { cache: 'no-store' }).then((r) => r.ok, () => false)

export async function listSaved(): Promise<{ href: string; title: string; at: string }[]> {
	try {
		const cache = await caches.open('rsc-pages')
		const all = await Promise.all((await cache.keys()).map(async (k) => {
			const { pathname, search } = new URL(k.url), headers = (await cache.match(k))?.headers
			return { href: pathname + search, title: decodeURIComponent(headers?.get('x-rsc-title') ?? '') || pathname + search, at: headers?.get('x-rsc-at') ?? '' }
		}))
		return all.filter((p) => p.at).sort((a, b) => b.at.localeCompare(a.at))
	} catch {
		return []
	}
}

// Without the site's name, which every title ends with. The timelines have nothing else.
export function shortTitle(href: string, title: string, site: string, tabs: Record<string, string> = {}): string {
	if (title !== site) return title.endsWith(` — ${site}`) ? title.slice(0, -3 - site.length) : title
	const tab = tabs[new URL(href, 'http://here').searchParams.get('tab') ?? '']
	return tab ? `Timeline · ${tab}` : 'Timeline'
}

// Whether pressing a button of this form would only lead to the browser's error page. Wi-Fi without internet says that it is
// online, but then the page is a kept one. data-waits: what it sends can wait.
export const needsConnection = (form: { method: string; dataset: DOMStringMap }, { online, kept }: { online: boolean; kept: boolean }): boolean =>
	(!online || kept) && form.method === 'post' && form.dataset.waits === undefined
