// The page a form was sent from, on this site only. One slash: "//evil.example" is another site.
export function backTo(to: unknown, url: URL): string {
	const at = to ? URL.parse(String(to), url) : null
	return at?.origin === url.origin && /^\/(?!\/)/.test(at.pathname) ? at.pathname + at.search : '/'
}
