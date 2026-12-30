// What people read when logging in with a website does not work (core: website-login-plugin.ts).
// `site` comes back in the address bar, so only a plain https address is repeated.
export interface WebsiteNote { text: string; indieKey: boolean }

export function siteLabel(site: string | null | undefined): string {
	if (!site || !URL.canParse(site)) return 'your website'
	const u = new URL(site)
	return u.protocol === 'https:' && u.host.length <= 100 ? `${u.host}${u.pathname === '/' ? '' : u.pathname}`.slice(0, 120) : 'your website'
}

export function websiteNote(code: string | null | undefined, site: string | null | undefined, adding: boolean): WebsiteNote | null {
	if (!code) return null
	const name = siteLabel(site)
	const instead = adding ? '' : ' Or log in with your email.'
	const texts: Record<string, string> = {
		address: 'Enter the address of your website, for example ann.example. It must use https.',
		'no-login': `RSC found no login on ${name} that it can use.${instead}`,
		unreachable: `RSC could not reach ${name}. Try again later.${instead}`,
		refused: `RSC got no confirmation from ${name}. Nothing has changed.`,
		nobody: `No account here uses ${name}. Log in with your email, then add it under Settings → Your website.`,
		taken: `Another account here already uses ${name}.`,
		'has-one': 'You already have a website here. Remove it first to use another.',
		expired: 'That took too long, or it was started in another browser. Try again.',
		'too-many': 'Too many tries. Wait an hour, or log in with your email.'
	}
	return { text: (Object.hasOwn(texts, code) ? texts[code] : null) ?? 'That did not work. Try again later.', indieKey: code === 'no-login' }
}
