import { addressIn } from './address.ts'
import { POST_TYPES, typeOf, type TypeName } from './post-types.ts'

// What was shared is known by its page, or else by its text: a draft of one is not put below another. '' for neither.
export const shareKey = (to: string, text = '') => (to || text ? `share:${to || text}` : '')

export const MOST = 3000 // bytes as they stand in an address: servers on the way refuse longer headers

// What New opens with for what an app shares. last: the type a page was last shared as. Also for the service worker.
export function shareIn(q: URLSearchParams, last?: string): { type: TypeName; to: string } | { type: 'note'; text: string } | null {
	const to = addressIn(q.get('url'), q.get('text'), q.get('title'))
	if (to && encodeURIComponent(to).length <= MOST) return { type: [q.get('type'), last].map(typeOf).find((t) => POST_TYPES[t].about) ?? 'bookmark', to }
	const text = (q.get('text') || q.get('title') || '').trim()
	return text ? { type: 'note', text } : null
}

export const LOST = 'What you shared did not arrive. Add it here.'
export const CUT = 'The text was too long to be shared. Only the beginning is here.'
// A draft the worker made of a share (service-worker/take.ts).
export const isId = (v: unknown): v is string => typeof v === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(v)
// Whole characters, as many as fit.
export function fitting(text: string): string {
	let out = '', bytes = 0
	for (const { segment } of new Intl.Segmenter().segment(text.slice(0, MOST))) {
		bytes += encodeURIComponent(segment.toWellFormed()).length
		if (bytes > MOST) break
		out += segment
	}
	return out
}
const withText = (text: string): string => {
	const some = fitting(text)
	return `&text=${encodeURIComponent(some)}${some === text ? '' : '&cut=1'}`
}
export const noteAt = (text: string): string => `/new?type=note&shared=1${withText(text)}`
// Also in cloudron/nginx.conf and the Caddyfile, for a share that no worker took.
export const lostAt = (text = ''): string => `/new?shared=1&lost=1${text && withText(text)}`
