// How a timeline shows its posts. Each place remembers its own view in a cookie, because the server
// draws the page. The whole post is in the page in every view.
export const VIEWS = ['list', 'cards', 'rich', 'short', 'full'] as const
export type View = (typeof VIEWS)[number]
export const VIEW_NAMES: Record<View, string> = { list: 'List', cards: 'Cards', rich: 'Rich cards', short: 'Shortened', full: 'Full' }

// The tabs, For you, and the pages of members and feeds, which share one.
const FIRST = { local: 'full', federated: 'cards', personal: 'short', public: 'list', 'for-you': 'short', pages: 'short' } satisfies Record<string, View>
export type Place = keyof typeof FIRST

export const VIEWS_COOKIE = 'rsc.views'
export const isView = (v: unknown): v is View => (VIEWS as readonly unknown[]).includes(v)
export const isPlace = (p: unknown): p is Place => typeof p === 'string' && Object.hasOwn(FIRST, p)

// "public.cards_personal.full"
export function readViews(cookie: string | undefined): Record<Place, View> {
	const views: Record<Place, View> = { ...FIRST }
	for (const pair of (cookie ?? '').split('_')) {
		const [place, view] = pair.split('.')
		if (isPlace(place) && isView(view)) views[place] = view
	}
	return views
}
export const writeViews = (views: Record<Place, View>): string => Object.entries(views).map(([p, v]) => `${p}.${v}`).join('_')
