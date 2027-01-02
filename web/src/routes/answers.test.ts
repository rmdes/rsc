import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { actions as home, load as homeLoad } from './+page.server.ts'
import { actions as post, load as postLoad } from './post/[id]/+page.server.ts'
import { actions as page } from './new/+page.server.ts'
import { load as forYouLoad } from './for-you/+page.server.ts'
import { actions as settings, load as settingsLoad } from './settings/moderation/+page.server.ts'
import { actions as admin, load as adminLoad } from './admin/networks/+page.server.ts'
import { mf2 } from 'microformats-parser'

vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, afterNavigate: () => {}, goto: () => {}, invalidate: () => {}, invalidateAll: () => {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/admin/networks') } }))
const { default: Home } = await import('./+page.svelte')
const { default: Post } = await import('./post/[id]/+page.svelte')
const { default: ForYou } = await import('./for-you/+page.svelte')
const { default: Settings } = await import('./settings/moderation/+page.svelte')
const { default: Admin } = await import('./admin/networks/+page.svelte')
const { default: AdminMenu } = await import('./admin/+layout.svelte')

const T = '2026-12-30T10:00:00.000Z'
const ann = { user: { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' }, isAnonymous: false }
const bob = { user: { ...ann.user, id: 'u2' }, isAnonymous: false }
const site = { name: 'RSC', description: '', imageUrl: null }
type Core = (path: string, init?: RequestInit) => Response | void
function event(o: { fields?: [string, string][]; core?: Core; url?: string; me?: object | null } = {}) {
	return {
		fetch: vi.fn(async (u: unknown, init?: RequestInit) => o.core?.(new URL(String(u)).pathname, init) ?? Response.json({ ok: true })),
		params: { id: 'p1' }, locals: {}, depends: () => {}, isDataRequest: false, url: new URL(o.url ?? 'http://x/post/p1'),
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(o.fields ?? []) }),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }], get: () => undefined, set: vi.fn(), delete: vi.fn() },
		parent: async () => ({ me: o.me === undefined ? ann : o.me, tab: 'local', site })
	}
}
const asked = (e: ReturnType<typeof event>) => e.fetch.mock.calls.map(([u, i]) => `${i?.method ?? 'GET'} ${String(u).replace(/^https?:\/\/[^/]+/, '')}${i?.body ? ` ${i.body}` : ''}`)
const goes = (p: unknown) => Promise.resolve(p).then((r) => r, (e) => e.location ?? Promise.reject(e))
const html = (c: unknown, data: object, form: object | null = null) => render(c as never, { props: { data: { site, ...data }, form } } as never).body.replace(/<!--.*?-->/g, '')
const words = (s: string) => s.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/ ([.,:])/g, '$1').trim()

const dto = (id: string, over = {}) => ({
	kind: 'logical_item', id, origin: 'local', parentResolutionState: 'none', parentLogicalItemId: null, threadRootId: null,
	selectedAuthor: ann.user, title: null, content: 'My ferns', contentMarkdown: null, permalink: `/post/${id}`,
	sourceLink: null, replyContext: null, enclosures: [], publishedAt: T, updatedAt: null, updatedAtProvenance: null,
	directReplyCount: 0, conversationReplyCount: 0, classification: { personal: false, federated: false }, ...over
})
const answer = (key: string, over = {}) => ({ key, postId: 'p1', network: 'bluesky', parentKey: null, name: 'Mia Fern', handle: 'mia.example', profile: 'https://bsky.app/profile/mia', text: 'Nice\nferns', url: `https://bsky.app/${key}`, publishedAt: T, picture: 'https://cdn.example/mia.jpg', ...over })
const thread = (fromNetworks: unknown, more: object[] = []): Core => (path) =>
	path === '/post/p1/thread' ? Response.json({ model: 'logical-v2', requestedLogicalItemId: 'p1', rootId: 'p1', nodes: [dto('p1'), ...more].map((item) => ({ kind: 'item', item })), truncated: {}, fromNetworks }) : Response.json({ copies: [] })
async function shown(fromNetworks: unknown, o: { me?: object | null; url?: string; form?: object; more?: object[] } = {}) {
	const me = o.me === undefined ? null : o.me
	const data = (await postLoad(event({ core: thread(fromNetworks, o.more), me, url: o.url }) as never)) as Record<string, any>
	const body = html(Post, { ...data, me }, o.form)
	// What stands below the post.
	return { data, body, part: /<ul class="replies[\s\S]*(?=<details class="panel")/.exec(body)?.[0] ?? body.slice(body.indexOf('<ul class="replies')) }
}

test('post: nothing there, nothing new; malformed is nothing and never costs the page', async () => {
	const plain = (await shown(null)).body
	expect(plain).not.toContain('on Bluesky')
	for (const odd of [undefined, 5, {}, { answers: [] }, { answers: [answer('a', { network: 'constructor' }), answer('b', { publishedAt: 'never' }), { key: 'c' }] }]) expect((await shown(odd)).body).toBe(plain)
})

test('post: an answer is plain text, linked to its place there, without microformats', async () => {
	const evil = '<img src=x onerror=alert(1)> **bold** [x](https://evil.example)\nsecond line'
	const { part, body } = await shown({ answers: [answer('a', { text: evil, name: '<b>Mia</b>' }), answer('b', { url: 'javascript:alert(1)', profile: 'data:text/html,x' })] })
	expect(part).toContain('&lt;img src=x onerror=alert(1)> **bold** [x](https://evil.example)\nsecond line')
	expect(part).not.toMatch(/<img src="?x|<b>|javascript:|data:|href="https:\/\/evil/)
	expect(part).toMatch(/<img src="https:\/\/cdn\.example\/mia\.jpg"[^>]*referrerpolicy="no-referrer"/)
	expect(part).toContain('class="source bluesky')
	expect(part).toMatch(/<a class="permalink[^"]*" href="https:\/\/bsky\.app\/a" rel="nofollow noopener"/)
	expect(words(part)).toContain('@mia.example on Bluesky')
	expect(part).not.toMatch(/class="[^"]*\b(h|p|u|dt|e)-[a-z]/)
	// Another site reads the post and nothing of them.
	const [entry, ...more] = mf2(`<html><body>${body}</body></html>`, { baseUrl: 'http://x/post/p1' }).items
	expect([entry.properties.comment, entry.properties.content.length, more]).toEqual([undefined, 1, []])
	expect(JSON.stringify(entry)).not.toMatch(/Mia|second line/)
})

test('post: answers stand in the conversation by time, under what they answer, and a reply of ours under the one it is to', async () => {
	const at = (min: number) => new Date(Date.parse(T) + min * 60_000).toISOString()
	const ours = (id: string, min: number, over = {}) => dto(id, { content: id, parentLogicalItemId: 'p1', parentResolutionState: 'resolved', threadRootId: 'p1', publishedAt: at(min), ...over })
	const { part } = await shown(
		{ answers: [answer('a', { text: 'first', publishedAt: at(1) }), answer('b', { text: 'last', network: 'mastodon', publishedAt: at(9) }), answer('c', { parentKey: 'a', text: 'deeper', publishedAt: at(8) }), answer('x', { parentKey: 'gone', text: 'orphan', publishedAt: at(5) }), answer('y', { parentKey: 'ours-between', text: 'to ours', publishedAt: at(10) })] },
		{ more: [ours('ours-between', 3), ours('ours-to-a', 7, { answersThere: { network: 'bluesky', name: 'Mia Fern', url: 'https://bsky.app/a' } })] })
	const order = ['first', 'ours-to-a', 'deeper', 'ours-between', 'to ours', 'orphan', 'last'].map((t) => part.indexOf(`>${t}`))
	expect(order).not.toContain(-1)
	expect(order).toEqual([...order].sort((a, b) => a - b))
	const depth = (t: string) => { const before = part.slice(0, part.indexOf(`>${t}`)); return before.split('<ul class="replies').length - before.split('</ul>').length }
	expect([depth('deeper') - depth('orphan'), depth('to ours') - depth('orphan')]).toEqual([1, 1])
	const long = (await shown({ answers: [answer('a', { text: 'word '.repeat(4000) })] })).part
	expect(long).toMatch(/<details[\s\S]*Show the whole text/)
})

const both = { answers: [answer('a')] }
const verbs = (s: string) => [...s.matchAll(/name="do" value="(\w+)"/g)].map((m) => m[1])
test('post: Hide and Block for the author as a member, for another admin for all members, for nobody else', async () => {
	const as = async (me: object | null) => (await shown(both, { me })).part
	for (const who of [null, bob, { ...ann, isAnonymous: true }]) expect(await as(who)).not.toContain('<form')
	for (const own of [await as(ann), await as({ ...ann, isAdmin: true })]) {
		expect(verbs(own)).toEqual(['remove', 'block'])
		expect(words(own)).toMatch(/ Hide Block Block Mia Fern\?/)
		expect(words(own)).not.toContain('Remove')
		expect(own).toMatch(/<details class="confirm-gate[\s\S]*Block Mia Fern\? Everything from them disappears below all your posts[\s\S]*value="block"/)
		expect(own).not.toContain('name="as"')
	}
	const other = await as({ ...bob, isAdmin: true })
	expect(verbs(other)).toEqual(['remove', 'block'])
	expect(other).toContain('name="as" value="admin"')
	expect(words(other)).toContain('for all members')
	expect(words(other)).toContain(' Remove Block for all')
})

test('Remove, Block and Show go to the member’s or the admin’s address in core, and a refusal is said in words', async () => {
	const act = (fields: [string, string][], core?: Core, actions = post as Record<string, any>) => { const e = event({ fields, core }); return goes(actions.answer(e)).then((out) => ({ out: out as any, asked: asked(e) })) }
	expect(await act([['key', 'a/../b'], ['do', 'remove'], ['name', 'Mia'], ['network', 'bluesky']])).toEqual({ asked: ['POST /me/networks/answers/a%2F..%2Fb {"do":"remove"}'], out: { there: { at: 'list', done: 'Hidden: the interaction from Mia on Bluesky. Under Settings, Moderation it can be shown again.' } } })
	const says = async (what: string, ...more: [string, string][]) => (await act([['key', 'a'], ['do', what], ...more])).out.there.done
	expect(await says('show', ['name', 'Mia'], ['network', 'mastodon'])).toBe('Shown: the interaction from Mia on Mastodon.')
	expect(await says('block', ['name', 'Mia'], ['network', 'mastodon'])).toBe('Blocked Mia. Their interactions are hidden. Under Settings, Moderation the block can be lifted.')
	expect(await says('remove', ['name', 'Mia'], ['network', 'constructor'])).toBe('Hidden. Under Settings, Moderation it can be shown again.')
	const there = event({ url: 'http://x/settings/moderation?/answer', fields: [['key', 'a'], ['do', 'remove'], ['name', 'Mia'], ['network', 'bluesky']] })
	expect(await settings.answer(there as never)).toEqual({ there: { at: 'list', done: 'Hidden: the interaction from Mia on Bluesky.' } })
	expect(await says('remove', ['as', 'admin'], ['name', 'Mia'], ['network', 'bluesky'])).toBe('Removed. Under Other networks it can be shown again.')
	expect((await act([['key', 'a'], ['do', 'block'], ['as', 'admin']])).asked).toEqual(['POST /admin/networks/answers/a {"do":"block"}'])
	expect((await act([['key', 'a'], ['do', 'show']], undefined, settings)).asked).toEqual(['POST /me/networks/answers/a {"do":"show"}'])
	expect((await act([['key', 'a'], ['do', 'show'], ['as', 'admin']], undefined, admin)).asked).toEqual(['POST /admin/networks/answers/a {"do":"show"}'])
	for (const what of ['', 'constructor']) expect(await act([['key', 'a'], ['do', what]])).toMatchObject({ asked: [], out: { status: 400 } })
	for (const [error, status, said] of [['by-admin', 409, /administrator/], ['blocked', 409, /blocked/i], ['by-member', 409, /member removed/], ['unknown answer', 404, /no longer/], ['constructor', 500, /Try again later/]] as const)
		expect(await act([['key', 'a'], ['do', 'show']], () => Response.json({ error }, { status }))).toMatchObject({ out: { status, data: { there: { error: expect.stringMatching(said) } } } })
	expect((await act([['key', 'a'], ['do', 'remove']], () => Response.json({}, { status: 401 }))).out).toBe('/login')
})

test('post: what came of it is said, also when that was the last answer, and only once', async () => {
	const { body } = await shown(null, { me: ann, form: { there: { at: 'list', done: 'Removed.' } } })
	expect(body).toMatch(/id="said"[^>]*role="status"[^>]*>Removed\./)
	expect(body.match(/Removed\./g)).toHaveLength(1)
})

test('Reply opens the editor for the post with whom it answers, without JavaScript; an unknown one leaves the ordinary form', async () => {
	const { part } = await shown({ answers: [answer('at://a b')] })
	expect(part).toContain('href="/post/p1?answer=at%3A%2F%2Fa%20b#reply"')
	const { body } = await shown(both, { url: 'http://x/post/p1?answer=a' })
	expect(words(body)).toContain('Answering Mia Fern on Bluesky Cancel')
	expect(body).toMatch(/<input type="hidden" name="answerThere" value="a"/)
	expect(body).toContain('action="?answer=a&amp;/reply"')
	for (const url of ['http://x/post/p1?answer=other', 'http://x/post/p1']) expect((await shown(both, { url })).body).not.toContain('answerThere')
	const e = event({ fields: [['content', 'hi'], ['answerThere', 'a']] })
	await goes(post.reply(e as never))
	expect(JSON.parse(String(e.fetch.mock.calls.at(-1)![1]?.body))).toEqual({ content: 'hi', inReplyTo: 'p1', answerThere: 'a' })
	const plain = event({ fields: [['content', 'hi']] })
	await goes(post.reply(plain as never))
	expect(JSON.parse(String(plain.fetch.mock.calls.at(-1)![1]?.body))).not.toHaveProperty('answerThere')
})

test('the page of a reply to an answer there shows that answer above it, and says whom it is to', async () => {
	const at = (min: number) => new Date(Date.parse(T) + min * 60_000).toISOString(), root = dto('p1')
	const mine = dto('r1', { content: 'my reply', publishedAt: at(9), parentResolutionState: 'resolved', parentLogicalItemId: 'p1', threadRootId: 'p1', answersThere: { network: 'bluesky', name: 'Mia Fern', url: 'https://bsky.app/a' }, answers: { name: 'Mia Fern', from: 'bluesky', handle: '@mia.example', site: null, picture: null, person: true, text: 'Nice', url: 'https://bsky.app/a', gone: false, start: null } })
	const core: Core = (path) => (path === '/post/r1/thread' ? Response.json({ model: 'logical-v2', requestedLogicalItemId: 'r1', rootId: 'p1', nodes: [root, mine].map((item) => ({ kind: 'item', item })), truncated: {}, fromNetworks: { answers: [answer('a')] } }) : Response.json({ copies: [] }))
	const e = { ...event({ core, me: ann, url: 'http://x/post/r1' }), params: { id: 'r1' } }
	const body = html(Post, { ...((await postLoad(e as never)) as object), me: ann })
	expect(body.indexOf('>Nice')).toBeLessThan(body.indexOf('>my reply'))
	expect(words(body)).toContain('You opened a reply by Ann ↓')
	expect(words(body)).toMatch(/replied to Mia Fern @mia\.example on Bluesky/)
	// Removing is for whoever the answered post is from, also on this page.
	expect(verbs(body)).toEqual(['remove', 'block'])
})

test('For you: who answered where, to which post, and what they wrote', async () => {
	const there = { ...answer('a', { text: '<i>hi</i>' }), postId: 'p1' }
	const load = async (entry: object) => (await forYouLoad(event({ core: () => Response.json({ entries: [{ why: 'reply', arrivedAt: T, item: null, response: null, yours: { id: 'p1', text: 'My ferns' }, there, ...entry }], nextCursor: null, asOf: T, seenAt: null }) }) as never)) as Record<string, any>
	const body = html(ForYou, await load({}))
	expect(words(body)).toMatch(/new Answered on Bluesky Mia Fern @\S+ on Bluesky .*You My ferns/)
	expect(body).toContain('&lt;i>hi&lt;/i>')
	for (const href of ['/post/p1"', '/post/p1?answer=a#reply"', 'https://bsky.app/a"']) expect(body).toContain(`href="${href}`)
	expect(body).not.toContain('value="remove"')
	expect(await load({ there: { ...there, postId: 5 } })).toMatchObject({ coreDown: true })
})

const listed = (key: string, over = {}) => ({ ...answer(key), parentKey: undefined, kind: 'answer', postId: 'p1', postText: 'My ferns', byAdmin: false, ...over })
const EMPTY = { mode: 'show', count: 0, waiting: [], shown: [], removed: [], blocked: [] }
const FROM_WEB: Record<string, unknown> = { '/me/webmentions': { items: [], nextCursor: null }, '/me/webmentions/settings': { mode: 'accept', siteOn: true, rules: [], waiting: 0 } }
// The page without its part for websites. Any other question to core is an error: one for the connections would send the key.
async function mine(answers: object | null, networks: string[] = [], form: object | null = null, more: object = {}) {
	const core: Core = (path) => path in FROM_WEB ? Response.json(FROM_WEB[path]) : path === '/me/networks/answers' && answers ? Response.json({ ...EMPTY, ...answers }) : Response.json({ error: 'no' }, { status: 500 })
	const e = event({ url: 'http://x/settings/moderation', me: { ...ann, networks, ...more }, core })
	const body = html(Settings, (await settingsLoad(e as never)) as object, form)
	expect(asked(e).filter((a) => a.includes('/me/networks'))).toEqual(more && 'isWaiting' in more ? [] : ['GET /me/networks/answers'])
	return body.replace(/<section[^>]*id="websites"[\s\S]*?<\/section>/, '')
}
const BLOCK = { id: 7, network: 'mastodon', person: 'spam@garden.example', name: '<b>Cheap</b>', createdAt: T }

test('settings: nothing about answers without a connection or anything there', async () => {
	const choice = 'action="?/modeThere&amp;state=waiting#said"'
	for (const none of [await mine({}), await mine(null, ['mastodon'], null, { isWaiting: true })]) {
		expect(none).not.toContain(choice)
		expect(none).not.toMatch(/Mastodon|role="alert"/)
	}
	for (const body of [await mine({}, ['mastodon']), await mine({ mode: 'off' }), await mine({ blocked: [BLOCK] }), await mine({ shown: [listed('s')] })]) expect(body).toContain(choice)
	expect(await mine({ mode: 'hold' })).toMatch(/<option value="hold" selected[^>]*>Hold until I approve/)
	const guest = event({ me: { ...ann, isAnonymous: true } })
	await settingsLoad(guest as never)
	expect(guest.fetch).not.toHaveBeenCalled()
})

test('settings: if what came from the networks does not load, the rest stands and the page says so', async () => {
	const body = await mine(null, ['mastodon'])
	expect(words(body)).toMatch(/From Mastodon and Bluesky can't be loaded right now/i)
	expect(body).toContain('action="?/mode&amp;state=waiting#said"')
	expect(body).not.toContain('?/modeThere')
})

test('settings: what Approve does there, and how many wait beyond the list', async () => {
	const many = words(await mine({ mode: 'hold', count: 250, waiting: [listed('a'), listed('b')] }))
	expect(many).toContain('Waiting (250)')
	expect(many).toContain('Approve shows only this one. Others from that person wait too. Another setting only counts for what comes later.')
	expect(many).toContain('The newest 2 of 250. Decide about these, and the next ones come up.')
	const few = words(await mine({ mode: 'hold', count: 2, waiting: [listed('a'), listed('b')] }))
	expect(few).toContain('Waiting (2)')
	expect(few).not.toContain('The newest')
	// Left from a time when everything was held.
	expect(words(await mine({ mode: 'show', count: 1, waiting: [listed('a')] }))).toContain('Approve shows only this one. New ones are shown at once.')
	expect(words(await mine({ mode: 'hold' }))).toContain('Nothing is waiting.')
	// Off: core counts none, as the number at the tab.
	const off = words(await mine({ mode: 'off', count: 0, waiting: [listed('a')], shown: [listed('s')] }))
	expect(off).toContain('This is off: nothing from there is shown.')
	expect(off).not.toMatch(/Approve|Waiting/)
})

test('settings: what was done is said once, where it was pressed, also if nothing is left of that part', async () => {
	const all = { mode: 'hold', count: 1, waiting: [listed('w')], blocked: [BLOCK] }
	for (const [at, before, after] of [['mode', 'id="mode-there"', 'id="networks"'], ['list', 'id="networks"', '>Mia Fern<'], ['rules', 'id="limits"', 'Cheap']]) {
		const body = await mine(all, ['mastodon'], { there: { at, done: 'Well done.' } })
		expect(body.match(/id="said"/g), at).toHaveLength(1)
		const place = body.indexOf('Well done.')
		if (at === 'mode') expect(place).toBeLessThan(body.indexOf(before))
		else expect(place).toBeGreaterThan(body.indexOf(before))
		expect(place).toBeLessThan(body.indexOf(after))
		expect((await mine({}, [], { there: { at, done: 'Well done.' } })).match(/id="said"[^>]*>Well done\./g), at).toHaveLength(1)
		expect((await mine(null, [], { there: { at, done: 'Well done.' } })).match(/id="said"[^>]*>Well done\./g), at).toHaveLength(1)
	}
	expect((await mine(all, ['mastodon'], { at: 'mode', done: 'Saved.' })).match(/id="said"/g)).toHaveLength(1)
})

test('settings: what waits, what was removed, who is blocked, each with only what can be done', async () => {
	const waits = await mine({ waiting: [listed('w'), listed('l', { kind: 'like', text: null, url: null })] })
	expect(verbs(waits)).toEqual(['show', 'remove', 'block', 'show', 'remove', 'block'])
	expect(words(waits).match(/Approve Hide Block /g)).toHaveLength(2)
	expect(words(waits)).toMatch(/Mia Fern @mia\.example liked on Bluesky/)
	const shown = await mine({ shown: [listed('s'), listed('l', { kind: 'like', text: null, url: null })] })
	expect(verbs(shown)).toEqual(['remove', 'block', 'remove', 'block'])
	expect(words(shown).match(/ Hide Block /g)).toHaveLength(2)
	expect(shown).toMatch(/<details class="panel[^"]*">\s*<summary[^>]*>Shown \(2\)<\/summary>/)
	const gone = await mine({ removed: [listed('r'), listed('b', { byAdmin: true })] })
	expect(verbs(gone)).toEqual(['show'])
	expect(words(gone)).toMatch(/Hidden \(2\).* Show .*Decided by an administrator/)
	expect(words(gone + waits + shown)).not.toMatch(/Remove[d ]/)
	const blocked = await mine({ blocked: [BLOCK] }, [], { there: { at: 'rules', done: 'Lifted.' } })
	expect(blocked).toContain('&lt;b>Cheap&lt;/b>')
	expect(blocked).toMatch(/action="\?\/lift&amp;state=waiting#said"[\s\S]*name="id" value="7"[\s\S]*Lift/)
	expect(blocked).toMatch(/id="said"[^>]*>Lifted\./)
})

test('settings: the choice and the lifting go to core', async () => {
	const mode = event({ fields: [['mode', 'hold']] })
	expect(await settings.modeThere(mode as never)).toEqual({ there: { at: 'mode', done: 'Saved.' } })
	expect(await settings.modeThere(event({ fields: [['mode', 'constructor']] }) as never)).toMatchObject({ status: 400, data: { there: { at: 'mode' } } })
	expect(asked(mode)).toEqual(['PUT /me/networks/mode {"mode":"hold"}'])
	const lift = event({ fields: [['id', '7']] })
	expect(await settings.lift(lift as never)).toEqual({ there: { at: 'rules', done: expect.stringContaining('Lifted') } })
	expect(asked(lift)).toEqual(['DELETE /me/networks/blocks/7'])
	const all = event({ fields: [['id', '7']] })
	expect(await admin.lift(all as never)).toMatchObject({ there: { at: 'list' } })
	expect(asked(all)).toEqual(['DELETE /admin/networks/blocks/7'])
})

test('admin: the newest of all members, with whose post it is, and older pages', async () => {
	const rows = [listed('s', { state: 'shown' }), listed('w', { state: 'waiting' }), listed('a', { state: 'removed', byAdmin: true }), listed('m', { state: 'removed' })].map((r) => ({ ...r, owner: 'ann' }))
	const e = event({ url: 'http://x/admin/networks?before=c~1&x=2', core: () => Response.json({ answers: rows, nextCursor: 'c~2', blocked: [BLOCK] }) })
	const body = html(Admin, (await adminLoad(e as never)) as object)
	expect(asked(e)).toEqual(['GET /admin/networks?before=c~1'])
	expect(verbs(body)).toEqual(['remove', 'block', 'remove', 'block', 'show', 'block', 'block'])
	expect(body).toContain('href="/u/ann"')
	expect(words(body)).toContain('Removed by the member')
	expect(words(body)).toContain('Removed by an administrator')
	expect(words(body)).toContain(' Remove Block for all')
	expect(words(body)).not.toMatch(/Approve|Hide/)
	expect(words(body)).toContain('Block for all')
	expect(body).toContain('href="?before=c~2"')
	expect(body).toContain('action="?before=c~1&amp;/answer#said"')
	const menu = render(AdminMenu as never, { props: { data: { waiting: 0 }, children: () => {} } } as never).body
	expect(words(menu)).toContain('Webmentions Other networks')
})

test('a ticked copy that did not go out is told after the redirect, on all three ways to post', async () => {
	const core = (body: object, status = 201): Core => () => Response.json(body, { status })
	const missed = { post: { id: 'n' }, missed: ['bluesky', 'evil', 'mastodon'] }
	const go = (act: any, body: object, url?: string, status?: number) => goes(act(event({ fields: [['content', 'hi']], core: core(body, status), url })))
	expect(await go(home.compose, missed, 'http://x/?tab=local&/compose')).toBe('/?tab=local&missed=bluesky&missed=mastodon')
	expect(await go(home.compose, { held: true, missed: ['bluesky'] }, 'http://x/', 202)).toBe('/?held=1&missed=bluesky')
	expect(await go(home.compose, { post: { id: 'n' }, missed: [] }, 'http://x/')).toBe('/')
	expect(await go(post.reply, missed)).toBe('/post/p1?missed=bluesky&missed=mastodon')
	expect(await go(page.publish, missed)).toBe('/post/n?replied=1&missed=bluesky&missed=mastodon')
})

test('?missed= names only the two networks, and only to a member', async () => {
	const at = async (query: string, me: object | null = ann) => {
		const here = html(Post, { ...((await postLoad(event({ core: thread(null), me, url: `http://x/post/p1${query}` }) as never)) as object), me })
		const river: Core = (path) => path === '/timeline' ? Response.json({ model: 'logical-v2', timeline: [], nextCursor: null, journalCursor: 'c', lens: {} }) : Response.json({ posts: [], peers: [] })
		const there = html(Home, { tabLabels: {}, tabSubtitles: {}, ...((await homeLoad(event({ core: river, me, url: `http://x/${query}` }) as never)) as object), me })
		return [here, there].map((b) => /<p class="notice missed[\s\S]*?<\/p>/.exec(b)?.[0] ?? '')
	}
	for (const said of await at('?missed=mastodon&missed=%3Cb%3Eevil&missed=constructor')) {
		expect(words(said)).toBe('No copy went to Mastodon: this browser is no longer connected to your account there. Connect it again')
		expect(said).toContain('href="/settings/networks"')
	}
	expect(words((await at('?missed=bluesky&missed=mastodon&missed=bluesky'))[0])).toContain('Mastodon and Bluesky')
	for (const none of [await at('?missed=evil'), await at(''), await at('?missed=mastodon', null), await at('?missed=mastodon', { ...ann, isAnonymous: true })]) expect(none).toEqual(['', ''])
})
