// Apart from hcard.ts, whose parser must not load in the main thread.

// One page under its usual spellings: http or https, www., a trailing slash.
export function pageKey(v: string): string | null {
  if (!URL.canParse(v)) return null
  const u = new URL(v)
  let end = u.pathname.length
  while (u.pathname[end - 1] === '/') end-- // not /\/+$/, whose time grows with the square of the slashes
  return `${u.host.replace(/^www\./, '')}${u.pathname.slice(0, end)}${u.search}`
}
export function samePage(a: string, b: string): boolean {
  const k = pageKey(a)
  return k !== null && k === pageKey(b)
}
// Whether two addresses are of one site; www. is no other one.
export function sameHost(a: string, b: string): boolean {
  return URL.canParse(a) && URL.canParse(b) && samePage(new URL(a).origin, new URL(b).origin)
}

// The site of an address below /users/. RSC and rss.chat publish a post in two feeds there,
// everybody's and the author's; only such feeds of one site can carry the same post.
export function usersSite(url: string): string | null {
  if (!URL.canParse(url)) return null
  const u = new URL(url)
  // /u/<handle>/feed.xml is the author's feed again, as an RSC profile page names it.
  return u.pathname.startsWith('/users/') || /^\/u\/[^/]+\/feed\.xml$/.test(u.pathname) ? u.host.replace(/^www\./, '') : null
}
// The identity key that joins an entry to a post by its link: per site for those feeds, per
// feed for any other. Somebody else's entry with the same link is a post of its own.
export const linkKey = (sourceUrl: string, sourceId: string): string => `permalink:${usersSite(sourceUrl) ?? sourceId}`

// The key that joins them by guid. A kind of its own: a post can link to another one's guid.
export const guidKey = (sourceUrl: string): string | null => {
  const site = usersSite(sourceUrl)
  return site === null ? null : `guid:${site}`
}

// Parsing a long host of other characters takes time that grows with its square and would
// block the process. RSC sends addresses in this form.
const SHORT_ASCII = /^[\x21-\x7e]{1,2048}$/
export const parseable = (v: unknown): v is string => typeof v === 'string' && SHORT_ASCII.test(v)
