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
