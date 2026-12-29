// Whom a link in a post's text names: the address of their profile, or null when it is an
// ordinary link. A mention reads `@name` and leads to /u/<that name>, on any site.
export function mentionOf(a: HTMLAnchorElement): string | null {
	const handle = /^@([a-z0-9-]{1,64})$/i.exec(a.textContent)?.[1].toLowerCase()
	if (!handle || !/^https?:$/.test(a.protocol) || a.pathname.toLowerCase() !== `/u/${handle}`) return null
	return `${a.origin}/u/${handle}`
}
