// Core sends a code; these are the words. One list for subscribing, the following page and Admin.
const TEXT: Record<string, (status: string) => string> = {
	cloudflare: () => "This site uses Cloudflare to block automated readers. RSC can't read it.",
	refused: (s) => `The site refused RSC${s}.`,
	not_found: (s) => `There is nothing at this address${s}.`,
	not_a_feed: () => 'This is a web page, and RSC found no feed on it.',
	too_large: () => 'This feed is too large for RSC.',
	redirects: () => 'The address forwards too often, or in circles.',
	too_many: (s) => `The site asks RSC to come back later${s}.`,
	site_error: (s) => `The site has a problem${s}.`,
	timeout: () => 'The site took too long to answer.',
	no_answer: () => 'The site did not answer.',
	unavailable: () => "RSC can't subscribe to this address. Either nothing is there, or this RSC site does not take it.",
	forwards: () => 'This address forwards to a feed that is already here.'
}
export const reasonText = (reason: string | null, status: number | null): string =>
	(reason && Object.hasOwn(TEXT, reason) ? TEXT[reason] : () => 'RSC could not read this feed.')(status ? ` (error ${status})` : '')
