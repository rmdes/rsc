export const isWeb = (v: string | null | undefined): v is string => !!v && URL.canParse(v) && /^https?:$/.test(new URL(v).protocol)

// A member's own picture, beside what they wrote.
export const ownPicture = (user: { handle: string; avatar?: string | null } | undefined) => (user?.avatar ? `/u/${encodeURIComponent(user.handle)}/avatar.jpg?v=${user.avatar}` : null)

// As core reads an address that somebody types.
export const typed = (v: string) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`)
export const isPage = (v: string) => isWeb(v) && /[^.]\.[^.]/.test(new URL(v).hostname)
export const LATER = 'RSC reads the page when this goes out.' // nothing could be asked
export const unasked = (v: string) => (isPage(typed(v)) ? { kind: 'bare' as const, url: typed(v), why: LATER } : null)

// A link as its host and path, the host in its ASCII form, so a look-alike shows.
export function linkText(link: string): string {
	if (!URL.canParse(link)) return link
	const u = new URL(link)
	return u.host + (u.pathname === '/' ? '' : u.pathname)
}

// The site a feed comes from, by its address. Not what the feed says of its website: it can say any.
export const feedSite = (feed: string) => linkText(new URL(feed).origin).replace(/^(?:www|feeds?|rss)\.(?=[^.]+\.)/, '')

// The same for a small space. The host is never cut, its end says whose it is; a long path is.
export const shortLink = (link: string) => linkText(link).replace(/^([^/]*\/.{24}).+$/, '$1…')

// For the bookmarks bar: opens /reply with the page one is on. `void`, or a browser may show
// the value of the assignment as a page.
export const bookmarklet = (origin: string) => `javascript:void(location.href=${JSON.stringify(`${origin}/reply?to=`)}+encodeURIComponent(location.href))`
