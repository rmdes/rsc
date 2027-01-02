import { test, expect, vi, onTestFinished } from 'vitest'
import { GET } from '../routes/u/[handle]/card.json/+server.ts'
import { mentionOf } from './mention-card.ts'
import { personCard } from './person-card.ts'
import { enrichReplies } from './server/render.ts'

const of = (textContent: string, href: string) => {
	const { protocol, origin, pathname } = new URL(href)
	return mentionOf({ textContent, protocol, origin, pathname } as HTMLAnchorElement)
}

test('a mention is a link that reads @name and leads to /u/<that name>', () => {
	expect(of('@paul', 'https://rsc.example/u/paul')).toBe('https://rsc.example/u/paul')
	expect(of('@Paul', 'http://rsc.example:8080/u/pAUL')).toBe('http://rsc.example:8080/u/paul')
	expect(of('@' + 'a'.repeat(64), 'https://rsc.example/u/' + 'a'.repeat(64))).not.toBeNull()
})

test.each([
	['@paul', 'https://rsc.example/u/mira'],
	['paul', 'https://rsc.example/u/paul'],
	['@paul ', 'https://rsc.example/u/paul'],
	['see @paul', 'https://rsc.example/u/paul'],
	['@paul', 'https://rsc.example/u/paul/'],
	['@paul', 'https://rsc.example/u/paul/following'],
	['@paul', 'https://rsc.example/x/u/paul'],
	['@paul', 'https://rsc.example/@paul'],
	['@paul', 'ftp://rsc.example/u/paul'],
	['@..', 'https://rsc.example/u/..'],
	['@' + 'a'.repeat(65), 'https://rsc.example/u/' + 'a'.repeat(65)],
	['@', 'https://rsc.example/u/']
])('%j to %s is no mention', (text, href) => expect(of(text, href)).toBeNull())

// PostBody opens cards in responses too, and anybody can write one. Ann is a member here.
test('a stranger\'s @ann shows nobody\'s card, and their site is not asked', async () => {
	onTestFinished(() => void vi.unstubAllGlobals())
	const core = vi.fn(async (url: string) => new URL(url).pathname === '/users/ann/profile'
		? Response.json({ handle: 'ann', displayName: 'Ann Example', profile: { bio: '', role: '', pronouns: '', place: '', avatar: null, links: [] } })
		: Response.json({}, { status: 404 }))
	const browser = vi.fn(async (path: string) => {
		const url = new URL(path, 'https://rsc.example')
		return GET({ fetch: core, cookies: { getAll: () => [] }, params: { handle: url.pathname.split('/')[2] }, url } as never)
	})
	vi.stubGlobal('fetch', browser)
	vi.stubGlobal('location', new URL('https://rsc.example'))

	const hosts = ['evil.example', 'rsc.example@evil.example', 'rsc.example.evil.example', 'www.rsc.example', 'rsc.example:8443']
	const content = hosts.map((host) => `<a href="https://${host}/u/ann" class="person-card">@ann</a>`).join(' ')
	const [{ contentHtml }] = enrichReplies([{ id: 'w1', postId: 'p', page: 'https://evil.example/1', site: 'evil.example', authorName: 'Ann', authorUrl: null, content, publishedAt: '', picture: null, network: null, answers: [] }])
	const links = [...contentHtml.matchAll(/<a href="([^"]*)" rel="noreferrer">([^<]*)<\/a>/g)]
	expect(links).toHaveLength(hosts.length)
	for (const [, href, text] of links) expect([href, await personCard(of(text, href)!)]).toEqual([href, null])
	expect(browser.mock.calls.map(([path]) => path)).toEqual(
		['evil.example', 'rsc.example.evil.example', 'www.rsc.example', 'rsc.example%3A8443'].map((site) => `/u/ann/card.json?site=${site}`)
	)
	expect((await personCard('https://rsc.example/u/ann'))?.displayName).toBe('Ann Example') // herself
})
