import { test, expect } from 'vitest'
import { reasonText } from './feed-reasons.ts'

test.each([
	['cloudflare', 403, "This site uses Cloudflare to block automated readers. RSC can't read it."],
	['refused', 403, 'The site refused RSC (error 403).'],
	['not_found', 404, 'There is nothing at this address (error 404).'],
	['not_a_feed', null, 'This is a web page, and RSC found no feed on it.'],
	['too_large', null, 'This feed is too large for RSC.'],
	['redirects', null, 'The address forwards too often, or in circles.'],
	['too_many', 429, 'The site asks RSC to come back later (error 429).'],
	['site_error', 503, 'The site has a problem (error 503).'],
	['timeout', null, 'The site took too long to answer.'],
	['no_answer', null, 'The site did not answer.'],
	['unavailable', null, "RSC can't subscribe to this address. Either nothing is there, or this RSC site does not take it."],
	['forwards', null, 'This address forwards to a feed that is already here.'],
	[null, null, 'RSC could not read this feed.'],
	['constructor', null, 'RSC could not read this feed.']
])('%s', (reason, status, text) => {
	expect(reasonText(reason, status)).toBe(text)
})
