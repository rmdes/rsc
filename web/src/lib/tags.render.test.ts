// Tags on the page: links in the text, a feed's own tags below it, the page of a tag.
import { render } from 'svelte/server'
import { isHttpError, isRedirect } from '@sveltejs/kit'
import { mf2 } from 'microformats-parser'
import { expect, test, vi } from 'vitest'
import type { TimelineEntry } from './types.ts'
import { shownHtml } from './server/render.ts'
import { VIEWS } from './views.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))
const { default: Post } = await import('./Post.svelte')
const { default: Page } = await import('../routes/tag/[tag]/+page.svelte')
const { load, actions } = await import('../routes/tag/[tag]/+page.server.ts')

const far = { id: 'f', handle: '', displayName: 'Tidelog', kind: 'remote' as const, feedUrl: 'https://t.example/feed' }
const post = { id: 'p1', title: null, content: 'Low #TidePools', contentHtml: shownHtml({ content: '<p>Low #TidePools</p>', source: 'remote' }), url: 'https://t.example/1', publishedAt: '2026-07-20T00:00:00.000Z', source: 'remote', author: far, publisherId: 'pub', tags: [{ name: 'TidePools', inText: true }, { name: 'sea', inText: false }] } as TimelineEntry
const html = (props: object) => render(Post as never, { props } as never).body.replace(/<!--.*?-->/g, '')

test('a hashtag is a link in every view, a tag beside the text stands below it, and others can read both', () => {
	expect(post.contentHtml).toBe('<p>Low <a href="/tag/tidepools" rel="tag">#TidePools</a></p>')
	expect(html({ post })).toMatch(/<p class="tags[^>]*><a href="\/tag\/sea" rel="tag"[^>]*>#sea<\/a>/)
	expect(html({ post })).not.toMatch(/p-category/)
	expect(mf2(`<ul>${html({ post, mf: 'entry' })}</ul>`, { baseUrl: 'https://rsc.test/' }).items[0].properties.category).toEqual(['TidePools', 'sea'])
	for (const view of VIEWS) expect(html({ post, view }), view).toContain('/tag/tidepools')
	expect(html({ post, why: { text: 'You follow', tag: 'TidePools', isNew: false } })).toMatch(/You follow <a href="\/tag\/tidepools"[^>]*>#TidePools<\/a>/)
	expect(html({ post: { ...post, tags: [] } })).not.toContain('class="tags')
})

const env = (over: object = {}) => ({ model: 'logical-v2', lens: { kind: 'tag', tag: 'sea' }, timeline: [], nextCursor: null, journalCursor: 'j', ...over })
const open = (path: string, answers: Record<string, unknown>, me: object | null = null) => {
	const url = new URL(`http://web.test${path}`), asked: string[] = []
	const fetch = async (u: string | URL) => { const at = new URL(String(u)); asked.push(at.pathname + at.search); const a = answers[at.pathname]; return a === undefined ? new Response('{}', { status: 404 }) : Response.json(a) }
	const run = load({ fetch, params: { tag: decodeURIComponent(url.pathname.slice(5)) }, url, parent: async () => ({ me, site: { name: 'Site' } }), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] } } as never)
	return Promise.resolve(run).then((data) => ({ data: data as any, asked }), (e) => ({ status: isHttpError(e) || isRedirect(e) ? e.status : e, location: isRedirect(e) ? e.location : undefined }))
}

test('the page of a tag: one spelling, none for a word nobody used, and only of whom it was asked', async () => {
	expect(await open('/tag/SeA?author=ann', {})).toMatchObject({ status: 301, location: '/tag/sea?author=ann' })
	expect(await open('/tag/sea', { '/timeline': env() })).toMatchObject({ status: 404 })
	expect(await open('/tag/sea', {})).toMatchObject({ status: 404 })
	const ann = { id: 'u1', handle: 'ann', displayName: 'Ann' }
	const { data, asked } = (await open('/tag/sea?author=ann', { '/timeline': env({ lens: { kind: 'tag', tag: 'sea', author: ann } }), '/me/tags': { tags: [{ tag: 'sea', author: null, publisher: null }] } }, { isAnonymous: false })) as { data: any; asked: string[] }
	expect(asked).toContain('/timeline?tag=sea&author=ann')
	expect(data).toMatchObject({ from: { name: 'Ann', page: '/u/ann' }, follows: false, query: '?author=ann' }) // everybody's is followed, not ann's
	const page = (d: object) => render(Page as never, { props: { data: { ...data, me: { isAnonymous: false }, ...d }, form: null } } as never).body.replace(/<!--.*?-->/g, '')
	expect(page({})).toMatch(/Only from <a href="\/u\/ann"[^>]*>Ann<\/a>/)
	expect(page({})).toContain('href="/tag/sea/feed.xml?author=ann"')
	expect(page({})).toMatch(/<form method="POST" action="\?author=ann"/)
	expect(page({ follows: true })).toMatch(/name="on" value="0"/)
	expect(page({ follows: null, me: null })).toMatch(/href="\/login"[^>]*>Follow/)
	expect(page({ follows: null, me: { isAnonymous: false, isWaiting: true } })).not.toMatch(/>Follow/)
})

test('Follow sends whose posts are meant', async () => {
	const fetch = vi.fn(async (..._: unknown[]) => Response.json({ on: true }))
	const act = (query: string) => actions.default({ fetch, url: new URL(`http://web.test/tag/sea${query}`), params: { tag: 'sea' }, request: new Request('http://web.test/', { method: 'POST', body: new URLSearchParams({ on: '1' }) }), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] } } as never)
	expect(await act('?publisher=p')).toEqual({ done: true })
	expect(JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string)).toEqual({ tag: 'sea', publisher: 'p', on: true })
})
