export const isWeb = (v: string | null | undefined): v is string => !!v && URL.canParse(v) && /^https?:$/.test(new URL(v).protocol)

// A link as its host and path, the host in its ASCII form, so a look-alike shows.
export function linkText(link: string): string {
	if (!URL.canParse(link)) return link
	const u = new URL(link)
	return u.host + (u.pathname === '/' ? '' : u.pathname)
}

// The same for a small space. The host is never cut, its end says whose it is; a long path is.
export const shortLink = (link: string) => linkText(link).replace(/^([^/]*\/.{24}).+$/, '$1…')
