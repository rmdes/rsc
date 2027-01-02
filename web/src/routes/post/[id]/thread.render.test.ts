import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import type { Row, Somebody, ThreadReply, TimelineEntry } from '#lib/types.ts'
import { underResponses } from '#lib/wedge.ts'
import { readEndpoint, readResponse } from '../../../../../core/src/webmentions/read.ts'
import { postPage } from '../../../../../core/test/post-page.ts'
import { mf2 } from 'microformats-parser'

// SvelteKit virtual modules the page's import graph pulls in (ThemeToggle →
// $app/env, the reply form → $app/forms). Test-only stubs, not deps.
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
const at_ = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown>, url: new URL('http://x/') } }))
vi.mock('$app/state', () => at_)

const { default: Page } = await import('./+page.svelte')

// D11: a thread whose ROOT is an unavailable ancestor (a placeholder) must
// still render its live replies under a neutral marker.

const card = (over: Partial<TimelineEntry> & { contentHtml?: string } = {}): TimelineEntry & { contentHtml?: string } => ({
	id: 'r1',
	title: null,
	content: 'reply text',
	contentHtml: '<p>reply text</p>',
	url: null,
	publishedAt: '2026-07-20T00:00:00.000Z',
	source: 'local',
	author: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' },
	inReplyToPostId: 'gap',
	...over
})

const placeholder = (over: Partial<TimelineEntry> = {}): TimelineEntry => ({
	id: 'gap',
	title: null,
	content: '',
	url: null,
	publishedAt: '2026-07-20T12:00:00.000Z',
	source: 'remote',
	author: { id: '', handle: '', displayName: '', kind: 'remote' },
	inReplyToPostId: null,
	placeholder: true,
	...over
})

test('a placeholder ROOT renders the marker + live replies', () => {
	const data = { rows: [], responses: { replies: [] }, postId: 'gap', thread: [placeholder(), card()], rootId: 'gap' }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('Post unavailable') // the root marker
	expect(body).toContain('reply text') // the live reply under it
})

// The server refuses a reply to a deleted post, which shows as a placeholder
// while replies hang below it, so the composer must not be offered.
test('the reply composer is absent when the viewed post is a placeholder', () => {
	const data = { rows: [], responses: { replies: [] }, postId: 'gap', thread: [placeholder(), card()], rootId: 'gap' }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('write a reply')
})

test('the reply composer is present for an ordinary (not removed) post', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { rows: [], responses: { replies: [] }, postId: 'p1', thread: [root], rootId: 'p1' }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('write a reply')
})

test('Edit is present for an ordinary (not removed) post owned by the viewer', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { rows: [], responses: { replies: [] }, postId: 'p1', thread: [root], rootId: 'p1', me: { user: root.author, isAnonymous: false } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('/post/p1/edit')
})

// Coverage gap: nothing asserted the moderation category <select> renders on
// this page's Remove form either — deleting it would leave the suite green
// while every admin removal 400s (core's DELETE /admin/posts/:id requires
// {category, note?}), the same class of bug this branch's Critical fixed.
test('an admin removing someone else\'s post gets a category select', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined, author: { id: 'u2', handle: 'bob', displayName: 'Bob', kind: 'local' } })
	const data = { rows: [], responses: { replies: [] }, postId: 'p1', thread: [root], rootId: 'p1', me: { user: { id: 'u1', handle: 'alice', displayName: 'Alice', kind: 'local' }, isAnonymous: false, isAdmin: true } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).toContain('name="category"')
	expect(body).toContain('remove-cat-p1')
})

test('the author\'s own plain Remove has no category select', () => {
	const root = card({ id: 'p1', inReplyToPostId: undefined })
	const data = { rows: [], responses: { replies: [] }, postId: 'p1', thread: [root], rootId: 'p1', me: { user: root.author, isAnonymous: false } }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('name="category"')
})

test('guest posting off: the composer gives way to a login link', () => {
	const data = { rows: [], responses: { replies: [] }, postId: 'p1', thread: [card({ id: 'p1', inReplyToPostId: undefined })], rootId: 'p1', mustLogInToPost: true }
	const { body } = render(Page, { props: { data, form: null } } as never)
	expect(body).not.toContain('write a reply')
	expect(body).toContain('to reply.')
})

// What another site reads here: the asked-for post, never the conversation around it.
const thread = [
	card({ id: 'root', inReplyToPostId: null, contentHtml: '<p>root text</p>', author: { id: 'u9', handle: 'rootie', displayName: 'Rootie', kind: 'local' } }),
	card({ id: 'far', inReplyToPostId: 'root', source: 'remote', url: 'https://far.example/1', contentHtml: '<p>far text</p>', author: { id: 'f', handle: '', displayName: 'Far', kind: 'remote' }, publisherId: 'pub' }),
	card({ id: 'side', inReplyToPostId: 'root', replyAddress: 'https://rsc.test/post/root', contentHtml: '<p>side text</p>' }),
	card({ id: 'mine', inReplyToPostId: 'far', replyAddress: 'https://far.example/1', title: 'My title', contentHtml: '<p>my text</p>', editedAt: '2026-07-21T00:00:00.000Z' }),
	card({ id: 'below', inReplyToPostId: 'mine', contentHtml: '<p>below text</p>', author: { id: 'b', handle: '', displayName: 'Bo', kind: 'remote' }, source: 'remote' }),
	placeholder({ id: 'gone', inReplyToPostId: 'mine' }),
	card({ id: 'under', inReplyToPostId: 'gone', contentHtml: '<p>under text</p>' })
]
type Item = { type: string[]; properties: Record<string, unknown[]>; children?: unknown[] }
const read = (postId: string): Item[] => {
	const { body } = render(Page, { props: { data: { rows: [], responses: { replies: [] }, postId, thread, rootId: 'root' }, form: null } } as never)
	return mf2(`<html><body>${body}</body></html>`, { baseUrl: `https://rsc.test/post/${postId}` }).items as Item[]
}
const at = (path: string) => `https://rsc.test${path}`

test('microformats: a reply is the only top-level entry, with its own author, text and target', () => {
	const items = read('mine')
	expect(items).toHaveLength(1)
	const [{ type, properties, children }] = items
	expect(type).toEqual(['h-entry'])
	expect(children).toBeUndefined()
	expect(properties).toMatchObject({
		name: ['My title'], url: [at('/post/mine')], published: ['2026-07-20T00:00:00.000Z'], updated: ['2026-07-21T00:00:00.000Z'],
		content: [{ value: 'my text' }], 'in-reply-to': ['https://far.example/1'],
		author: [{ type: ['h-card'], properties: { name: ['Alice'], url: [at('/u/alice')] } }]
	})
	expect(properties.comment).toMatchObject([
		{ type: ['h-cite'], properties: { url: [at('/post/below')], published: ['2026-07-20T00:00:00.000Z'], content: [{ value: 'below text' }], author: [{ properties: { name: ['Bo'] } }] } },
		{ type: ['h-cite'], properties: { url: [at('/post/under')], content: [{ value: 'under text' }] } }
	])
	for (const above of ['root text', 'far text', 'side text', 'Rootie']) expect(JSON.stringify(items)).not.toContain(above)
})

test('microformats: a root holds its whole conversation; a comment without comments holds none', () => {
	const [root, ...more] = read('root')
	expect(more).toEqual([])
	expect(root.properties).toMatchObject({ content: [{ value: 'root text' }], author: [{ properties: { name: ['Rootie'] } }] })
	expect(root.properties['in-reply-to']).toBeUndefined()
	expect(root.properties.comment).toHaveLength(2)
	expect(root.properties.comment[0]).toMatchObject({ properties: { url: [at('/post/far')], author: [{ properties: { name: ['Far'], url: [at('/p/pub')] } }], comment: [{ properties: { url: [at('/post/mine')] } }] } })
	const [side] = read('side')
	expect(side.properties['in-reply-to']).toEqual([at('/post/root')])
	expect(side.properties.comment).toBeUndefined()
	expect(read('gone')).toEqual([])
})

// --- webmention responses -----------------------------------------------------

const response = (over: Partial<ThreadReply> = {}): ThreadReply => ({
	id: 'w1', postId: 'mine', page: 'https://jane.example/1', site: 'jane.example', authorName: 'Jane', authorUrl: 'https://jane.example/',
	content: '', contentHtml: '<p>Jane text</p>', publishedAt: '2026-07-22T00:00:00.000Z', picture: null, network: null, answers: [], ...over
})
const people = (...names: string[]): Somebody[] => names.map((name) => ({ name, from: 'web', handle: null, site: `${name.toLowerCase()}.example`, url: `https://${name.toLowerCase()}.example/`, picture: null }))
// The page as load gives it. entries: the thread as core lists it.
const show = (postId: string, over: Record<string, unknown> & { replies?: ThreadReply[]; rows?: Row[] } = {}, entries = thread, rootId = 'root') => {
	const { replies = [], rows = [], ...rest } = over
	const data = { postId, rootId, thread: underResponses(entries, replies), responses: { replies }, rows, ...rest }
	const { head, body } = render(Page, { props: { data, form: null } } as never)
	return { head, body, html: `<!doctype html><html><head>${head}</head><body>${body}</body></html>` }
}
// Its words, without markup.
const words = (html: string) => html.replace(/<!--.*?-->/gs, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

test('responses and members\' replies stand in order of time, each answer under its own; gone, the answer is under the post', () => {
	const entries = [...thread, card({ id: 'answer', inReplyToPostId: 'mine', contentHtml: '<p>answer text</p>' })]
	const shown = show('mine', { replies: [response({ answers: ['answer'] }), response({ id: 'w2', postId: 'below', contentHtml: '<p>deep text</p>' })] }, entries).body
	const order = ['my text', 'below text', 'deep text', 'under text', 'Jane text', 'answer text', 'side text'].map((t) => shown.indexOf(t))
	expect(order).toEqual([...order].sort((a, b) => a - b))
	expect(order).not.toContain(-1)
	expect(shown.match(/answer text/g)).toHaveLength(1)

	const under = (html: string) => (mf2(html, { baseUrl: at('/post/mine') }).items[0] as Item).properties.comment as Item[]
	const all = under(show('mine', { replies: [response({ answers: ['answer'] })] }, entries).html)
	expect(all).toHaveLength(3)
	expect(all[2]).toMatchObject({
		type: ['h-cite'],
		properties: {
			url: ['https://jane.example/1'], published: ['2026-07-22T00:00:00.000Z'], content: [{ value: 'Jane text' }],
			author: [{ type: ['h-card'], properties: { name: ['Jane'], url: ['https://jane.example/'] } }],
			comment: [{ type: ['h-cite'], properties: { url: [at('/post/answer')] } }]
		}
	})
	const gone = under(show('mine', {}, entries).html)
	expect(gone.map((c) => c.properties.url[0])).toEqual([at('/post/below'), at('/post/answer'), at('/post/under')])
})

test('a response says who, from where and when, and leads to its page and to the reply form', () => {
	const { body } = show('root', { replies: [response({ postId: 'root' })] })
	const one = body.slice(body.lastIndexOf('<li', body.indexOf('Jane text')))
	expect(words(one)).toContain('J Jane on jane.example')
	expect(one).toMatch(/<span class="avatar" style="--hue: ?\d+;?" aria-hidden="true">J</)
	expect(one).toMatch(/<a [^>]*href="https:\/\/jane\.example\/"[^>]*rel="nofollow noopener"/)
	expect(one).toMatch(/<a [^>]*href="https:\/\/jane\.example\/1"[^>]*rel="nofollow noopener"[^>]*>(<!--.*?-->)*<time/)
	expect(one).toContain('href="/post/root?to=w1#reply"')
	expect(body).toContain('id="reply"')
	expect(one).not.toContain('<img')
	expect(one).toContain('class="source web')
	// With a picture, and from a network that a bridge speaks for.
	const bridged = show('root', { replies: [response({ postId: 'root', site: 'brid.gy', network: 'bluesky', authorUrl: 'https://bsky.app/profile/jane.example', picture: 'https://cdn.example/jane.jpg' })] }).body
	const two = bridged.slice(bridged.lastIndexOf('<li', bridged.indexOf('Jane text')))
	expect(words(two)).toContain('Jane @jane.example on Bluesky')
	expect(two).toMatch(/<img src="https:\/\/cdn\.example\/jane\.jpg"[^>]*referrerpolicy="no-referrer"/)
	expect(two).toContain('class="source bluesky')
})

test('a deleted post: responses below it are plain, like members\' replies', () => {
	const { html, body } = show('gone', { replies: [response({ postId: 'under' })] })
	expect(body).toContain('Jane text')
	expect(mf2(html, { baseUrl: at('/post/gone') }).items).toEqual([])
})

test('a stranger\'s name and addresses stay text', () => {
	const evil = '<img src=x onerror=alert(1)>"\'</strong>{@html}'
	const { body } = show('root', {
		replies: [response({ postId: 'root', authorName: evil, authorUrl: 'javascript:alert(1)', page: 'javascript:alert(2)', site: 'bücher.example' })],
		rows: [{ kind: 'like', count: 2, people: [{ ...people('x')[0], name: evil, site: evil, url: 'javascript:alert(3)', picture: 'javascript:alert(5)' }, { ...people('Bo')[0], url: 'data:text/html,x', picture: 'data:image/png,x' }] }],
		answerTo: response({ authorName: evil })
	})
	expect(body).not.toMatch(/<img|javascript:|data:text/)
	expect(body).toContain('&lt;img src=x onerror=alert(1)>')
	expect(words(body)).toContain('on xn--bcher-kva.example') // a look-alike shows
	expect(words(body)).toContain('Bo')
})

test('a row for each kind, below the post of the page only: twenty pictures, and the names behind a fold', () => {
	const many = people(...Array.from({ length: 25 }, (_, i) => `P${i}`))
	const rows: Row[] = [
		{ kind: 'like', count: 31, people: [{ ...people('Ann')[0], from: null, handle: '@ann', site: null, url: '/u/ann', picture: '/u/ann/avatar.jpg?v=1' }, ...many.slice(0, 23), { name: 'Sol', from: 'mastodon', handle: '@sol@m.example', site: null, url: 'https://m.example/@sol', picture: 'https://m.example/sol.png' }] },
		{ kind: 'repost', count: 2, people: [] }, { kind: 'quote', count: 1, people: [{ ...people('Cy')[0], url: '/post/q' }] }
	]
	const { body, html } = show('mine', { rows })
	const part = /<section class="responders[\s\S]*?<\/section>/.exec(body)![0], [faces, names] = part.split('<details')
	expect(body.match(/class="responders/g)).toHaveLength(1)
	expect(body.indexOf('my text')).toBeLessThan(body.indexOf('class="responders'))
	expect(body.indexOf('class="responders')).toBeLessThan(body.indexOf('below text'))
	expect(words(faces)).toMatch(/31 likes .*and 11 more .*2 reposts .*1 quote/)
	expect(faces.match(/<li class="[^"]*more/g)).toHaveLength(1)
	expect(faces.match(/<li/g)).toHaveLength(20 + 1 + 1)
	expect(faces).toMatch(/<a href="\/u\/ann" title="Ann, @ann" aria-label="Ann, @ann"[^>]*>/)
	expect(faces).toContain('href="/post/q"')
	expect(words(names)).toMatch(/Show names 31 likes .*Ann @ann .*P0 p0\.example .*Sol @sol@m\.example on Mastodon and 6 more 1 quote/)
	expect(names).toMatch(/<a href="https:\/\/m\.example\/@sol" rel="nofollow noopener"/)
	expect(names.match(/class="source (\w+)/g)?.slice(-2)).toEqual(['class="source mastodon', 'class="source web'])
	expect(names.slice(0, names.indexOf('@ann<'))).not.toContain('class="source') // a member here
	// Nothing for another site to read, and nothing at all without anybody.
	expect(part).not.toMatch(/class="[^"]*\b(h|p|u|dt|e)-[a-z]/)
	expect(mf2(html, { baseUrl: at('/post/mine') }).items).toHaveLength(1)
	expect(show('mine').body).not.toContain('responders')
})

test('the fold control counts the responses it hides, also when there are only those', () => {
	const count = (id: string, replies: ThreadReply[]) =>
		show('root', { replies }).body.match(new RegExp(`aria-describedby="rt-by-${id}".*?<span aria-hidden="true">(\\d+)</span>`, 's'))?.[1]
	expect(count('below', [])).toBeUndefined()
	expect(count('below', [response({ postId: 'below' }), response({ id: 'w2', postId: 'below' })])).toBe('2')
	expect(count('far', [response({ postId: 'far' })])).toBe('2') // one member's, one from elsewhere
})

test('the typed text is still there after a refusal, also without JavaScript', () => {
	const data = { postId: 'root', rootId: 'root', thread, responses: { replies: [] }, rows: [] }
	const { body } = render(Page, { props: { data, form: { error: 'no', content: 'my <long> text' } } } as never)
	expect(body).toMatch(/<textarea[^>]*>my &lt;long(>|&gt;) text<\/textarea>/)
	expect(show('root', { answerTo: response({ postId: 'root' }) }).body).toMatch(/<details[^>]*id="reply"[^>]*\bopen\b/)
})

test('the form answers a response when asked, else the post', () => {
	const { body } = show('root', { replies: [response({ postId: 'root' })], answerTo: response({ postId: 'root' }) })
	expect(words(body)).toContain('Answering Jane (jane.example)')
	expect(body).toContain('<input type="hidden" name="answers" value="w1"')
	expect(body).toContain('action="?to=w1&amp;/reply"') // still answering after a refusal without JavaScript
	expect(body).toContain('href="/post/root#reply"')
	const plain = show('root', { answerTo: null }).body
	expect(plain).not.toContain('name="answers"')
	expect(plain).not.toContain('Answering')
	expect(plain).toContain('action="?/reply"')
	const there = show('root', { answerThere: { key: 'mastodon:9', network: 'mastodon', name: 'Jo', text: 'hi' } }).body
	expect(words(there)).toContain('Answering Jo on Mastodon')
	expect(there).toContain('<input type="hidden" name="answerThere" value="mastodon:9"')
	expect(there).toContain('action="?answer=mastodon%3A9&amp;/reply"')
})

test('the webmention address: a link in the head and a plain form, or neither', () => {
	const { head, body, html } = show('root', { webmentionEndpoint: 'https://rsc.test/sub/webmention' })
	expect(head).toContain('<link rel="webmention" href="https://rsc.test/sub/webmention"')
	expect(readEndpoint(html, at('/post/root'))).toBe('https://rsc.test/sub/webmention')
	const form = body.slice(body.indexOf('Answered on your own site?'))
	expect(form).toMatch(/<form method="POST" action="https:\/\/rsc\.test\/sub\/webmention"/)
	expect(form).toMatch(/<input [^>]*name="source" type="url"/)
	expect(form).toContain('<input type="hidden" name="target" value="https://rsc.test/sub/post/root"')
	expect(body.indexOf('Answered on your own site?')).toBeGreaterThan(body.indexOf('write a reply'))
	// Somebody with a site of their own needs no account here.
	expect(show('root', { webmentionEndpoint: 'https://rsc.test/webmention', mustLogInToPost: true }).body).toContain('Answered on your own site?')
	const off = show('root', { webmentionEndpoint: null })
	expect(off.head + off.body).not.toContain('webmention')
	expect(off.body).not.toContain('Answered on your own site?')
})

test('the page of a reply leads down to it, and it says whom it answers, as its in-reply-to for other sites', () => {
	const whom = { name: 'Jane', from: 'web' as const, handle: null, site: 'jane.example', picture: null, person: true, text: 'Jane text', url: 'https://jane.example/1', address: 'https://rsc.test/post/root', gone: false, start: null }
	const entries = thread.map((e) => (e.id === 'side' ? { ...e, answers: whom } : e))
	const { body } = show('side', {}, entries)
	expect(words(body)).toMatch(/You opened a reply by \S+ ↓/)
	expect(body).toContain('href="#rt-by-side"')
	expect(body).toContain('id="rt-by-side"')
	expect(words(body)).toContain('replied to Jane on jane.example')
	expect(body).toMatch(/class="u-url[^"]*" href="https:\/\/rsc\.test\/post\/root" hidden/)
	expect(body.match(/u-in-reply-to/g)).toHaveLength(1)
	expect(readResponse(show('side', {}, entries).html, at('/post/side'), 'https://rsc.test/post/root')).toMatchObject({ kind: 'reply', content: expect.not.stringContaining('Jane') })
	// Its words would be somebody else's, where the in-reply-to names another address: an answer on Mastodon, whose page is not ours.
	const { html } = show('side', {}, thread.map((e) => (e.id === 'side' ? { ...e, answers: { ...whom, address: null } } : e)))
	expect(words(html)).toContain('replied to Jane')
	expect(html).toContain('class="u-in-reply-to" href="https://rsc.test/post/root" hidden')
	expect(html).not.toContain('u-in-reply-to h-cite')
	// Said of no other post, and of none when core does not say it: then the bare address stays.
	expect(words(show('mine', {}, entries).body)).not.toContain('replied to')
	expect(show('side').body).toContain('class="u-in-reply-to" href="https://rsc.test/post/root" hidden')
	expect(words(show('root').body)).not.toContain('You opened')
})

test('the receiver reads a reply\'s page as that reply, whatever hangs around it', () => {
	const { html } = show('mine', { replies: [response()], rows: [{ kind: 'like', count: 1, people: people('Bob') }], webmentionEndpoint: 'https://rsc.test/webmention' })
	expect(readResponse(html, at('/post/mine'), 'https://far.example/1')).toMatchObject({
		kind: 'reply', authorName: 'Alice', authorUrl: at('/u/alice'), content: expect.stringContaining('my text'), publishedAt: '2026-07-20T00:00:00.000Z'
	})
	// What others said is theirs: Alice says nothing to Jane here.
	expect(readResponse(html, at('/post/mine'), 'https://jane.example/1')).toBeNull()
})

// core/test/post-page.ts stands in for this page in core's test between two sites.
test('core\'s copy of this page reads the same to another site', () => {
	const entries = [...thread, card({ id: 'answer', inReplyToPostId: 'mine', contentHtml: '<p>answer text</p>' })]
	const replies = [response({ answers: ['answer'] }), response({ id: 'w2', postId: 'root', authorUrl: null })]
	const read = (html: string, postId: string) => JSON.parse(JSON.stringify(mf2(html, { baseUrl: at(`/post/${postId}`) }).items).replaceAll(/<!--.*?-->/g, ''), (_k, v) => (typeof v === 'string' ? v.trim() : v)) as Item[]
	const webmentionEndpoint = 'https://rsc.test/webmention'
	for (const postId of ['root', 'side', 'mine', 'below', 'gone', 'answer']) {
		const real = show(postId, { replies, webmentionEndpoint }, entries).html
		const copy = postPage({ postId, rootId: 'root', thread: entries, replies, webmentionEndpoint })
		expect(read(copy, postId), postId).toEqual(read(real, postId))
		expect(readEndpoint(copy, at(`/post/${postId}`))).toBe(readEndpoint(real, at(`/post/${postId}`)))
	}
	// The page a post answers: with a title, as a note, without an author, and the address alone.
	for (const shown of [pageCard, { ...pageCard, title: null, authorPhoto: false }, { ...pageCard, author: null, summary: null }, null]) {
		const entries = [answering({ pageCard: shown })]
		const copy = postPage({ postId: 'p1', rootId: 'p1', thread: entries, replies: [], webmentionEndpoint: null })
		expect(read(copy, 'p1')).toEqual(read(pageOf('p1', entries).html, 'p1'))
	}
})

test('the number of replies stands above them, also of those from elsewhere', () => {
	expect(words(show('root', {}).body)).toMatch(/\d+ replies/)
	expect(words(show('root', { replies: [response({ postId: 'root' })] }, thread.filter((e) => e.id === 'root')).body)).toContain('1 reply')
	expect(words(show('root', {}, thread.filter((e) => e.id === 'root')).body)).not.toMatch(/\d+ repl/)
})

const answered = 'https://jane.example/moving'
const pageCard = { id: 'c1', url: 'https://jane.example/moving', site: 'jane.example', title: 'Moving day', summary: 'Boxes everywhere.', author: { name: 'Jane Doe', url: 'https://jane.example/' }, authorPhoto: true, picture: true }
const answering = (over: Partial<TimelineEntry> = {}) => card({ id: 'p1', inReplyToPostId: undefined, contentHtml: '<p>I agree</p>', replyAddress: answered, pageCard, ...over })
const pageOf = (postId: string, entries: TimelineEntry[]) => {
	const { head, body } = render(Page, { props: { data: { postId, rootId: 'p1', thread: entries, responses: { replies: [] }, rows: [] }, form: null } } as never)
	return { body, html: `<!doctype html><html><head>${head}</head><body>${body}</body></html>` }
}

test('the asked-for post names the page it answers once, as an h-cite', () => {
	for (const shown of [pageCard, null]) {
		const { body, html } = pageOf('p1', [answering({ pageCard: shown })])
		const [entry] = mf2(html, { baseUrl: 'https://rsc.test/post/p1' }).items
		expect(entry.properties['in-reply-to']).toMatchObject([{ type: ['h-cite'], properties: { url: [answered], ...(shown && { name: ['Moving day'] }) } }])
		expect(body.match(/u-in-reply-to/g)).toHaveLength(1)
		expect(readResponse(html.replace(/<!--.*?-->/g, ''), 'https://rsc.test/post/p1', answered)).toMatchObject({ kind: 'reply', authorName: 'Alice', content: '<p>I agree</p>' })
	}
})

test('above another post the card is shown, but the page answers nothing by it', () => {
	const reply = card({ id: 'r', inReplyToPostId: 'p1', replyAddress: 'https://rsc.test/post/p1' })
	const { body, html } = pageOf('r', [answering(), reply])
	expect(body).toContain('Moving day')
	const [entry, ...rest] = mf2(html, { baseUrl: 'https://rsc.test/post/r' }).items
	expect(rest).toEqual([])
	expect(entry.properties['in-reply-to']).toEqual(['https://rsc.test/post/p1'])
	expect(body.slice(0, body.indexOf('<ul class="replies'))).not.toMatch(/u-|p-name|p-author|h-c/)
})

test('what a connected site tells of the conversation: below what it answers, without Reply, and only an admin can hide it', () => {
	const far = [response({ id: 'f1', postId: 'mine', authorName: 'Paul', network: 'bluesky', handle: '@paul.example', far: true }), response({ id: 'f2', postId: 'f1', authorName: 'Pia', contentHtml: '<p>deeper</p>', far: true })]
	const { body } = show('mine', { replies: far })
	expect(words(body)).toContain('Paul @paul.example on Bluesky')
	expect(body.indexOf('deeper')).toBeGreaterThan(body.indexOf('Jane text'))
	expect(body).not.toContain('?to=f1')
	expect(body).not.toContain('Hide for everybody')
	at_.page.data = { me: { user: { id: 'boss' }, isAdmin: true } }
	try {
		const seen = show('mine', { replies: [...far, response({ id: 'w1' })] }).body
		expect(seen.match(/action="\?\/far"/g)).toHaveLength(2) // not for what came here itself
		expect(seen).toContain('aria-label="Hide Paul for everybody"')
	} finally {
		at_.page.data = {}
	}
})
