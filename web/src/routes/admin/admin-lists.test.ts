import { test, expect, vi } from 'vitest'
import { render } from 'svelte/server'
import { nextId, verbsFor, type AdminSource } from '#lib/admin-types.ts'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
const feeds = await import('./feeds/+page.server.ts')
const instances = await import('./instances/+page.server.ts')
const users = await import('./users/+page.server.ts')
const { default: Instances } = await import('./instances/+page.svelte')
const { default: Feeds } = await import('./feeds/+page.svelte')
const { default: Users } = await import('./users/+page.svelte')

const cookies = { getAll: () => [{ name: 'rsc.session_token', value: 's1' }] }
const src = (id: string, over: Partial<AdminSource> = {}): AdminSource => ({
	source: { id, canonicalUrl: `https://${id}.test/f.xml`, attributionMode: 'single_publisher', createdAt: '' },
	group: 'feed', status: 'active', name: `Name ${id}`, lastFetchedAt: null, federationStatus: 'none',
	subscriptionCounts: { active: 1, pending: 0, pendingReview: 0 }, addedBy: [{ handle: 'anna', displayName: 'Anna' }], ...over
})
type Call = [string, RequestInit | undefined]
function core(routes: Record<string, unknown>) {
	const calls: Call[] = []
	const fetch = vi.fn(async (url: string, init?: RequestInit) => {
		const path = String(url).replace('http://localhost:8787', '')
		calls.push([`${init?.method ?? 'GET'} ${path}`, init])
		const hit = Object.entries(routes).find(([k]) => path.startsWith(k))
		return hit ? new Response(JSON.stringify(hit[1])) : new Response('{"error":"nope"}', { status: 409 })
	})
	return { fetch, calls }
}
const load = (page: { load: unknown }, search: string, fetch: unknown) =>
	(page.load as (e: unknown) => Promise<Record<string, unknown>>)({ fetch, url: new URL(`http://x/admin/p${search}`), cookies })
const act = (page: { actions: unknown }, name: string, fields: [string, string][], fetch: unknown, search = '') =>
	(page.actions as Record<string, (e: unknown) => Promise<unknown>>)[name]({
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }), fetch, url: new URL(`http://x/admin/p${search}`), cookies
	})
const body = (c: Call) => JSON.parse(String(c[1]?.body))
const items = { items: [{ logicalItemId: 'i1', timelineSortAt: '2026-01-01T00:00:00Z', title: null, excerpt: '<p>Buy <b>now</b></p>' }], nextCursor: null, conflictCount: 0 }
const counts = { posts: 2, followers: 1, authors: 0, keptAuthors: 0 }
const routes = (over: Partial<AdminSource> = {}, deletePreview: unknown = { ...counts, ifBlocked: counts }) => ({
	'/admin/sources?': { items: [src('a'), src('b')], nextCursor: null }, '/admin/tombstones': { tombstones: [] },
	'/admin/sources/a/items': items, '/admin/sources/a/members': { items: [], nextCursor: null }, '/admin/sources/a': { ...src('a', over), deletePreview }
})

test('an item offers an action or its way back, never both', () => {
	const v = (over: Partial<AdminSource>) => verbsFor(src('a', over))
	expect(v({})).toEqual(['pause', 'quarantine', 'block'])
	expect(v({ status: 'paused' })).toEqual(['resume', 'quarantine', 'block'])
	expect(v({ status: 'quarantined' })).toEqual(['allow', 'block'])
	expect(v({ status: 'blocked', group: 'instance' })).toEqual(['unblock'])
	expect(v({ status: 'pending', group: 'instance' })).toEqual(['approve', 'reject', 'block'])
	expect(v({ group: 'instance', federationStatus: 'approved' })).toContain('revoke')
	expect(v({ group: 'instance', status: 'revoked' })).toContain('reconnect')
})

test('after a delete the next item opens, else the one above', () => {
	expect(nextId(['a', 'b', 'c'], 'b')).toBe('c')
	expect(nextId(['a', 'b'], 'b')).toBe('a')
	expect(nextId(['a'], 'a')).toBe('')
})

test('the feeds page lists, opens one item, and states what a delete takes, without JavaScript', async () => {
	const { fetch } = core(routes())
	const html = render(Feeds, { props: { data: (await load(feeds, '?open=a', fetch)) as never, form: null } }).body
	expect(html).toContain('Delete this feed')
	expect(html).toContain('2 posts')
	expect(html).toContain('1 person follows')
	expect(html).toContain('Buy now')
	expect(html).toMatch(/name="next" value="b"/)
	expect(html).toContain('value="b|Name b"')
	expect(html).not.toMatch(/reap|purge|tombstone|orphan/i)
})

test('an author of a connected instance has no Delete', async () => {
	const { fetch } = core(routes({ group: 'author' }, null))
	const html = render(Feeds, { props: { data: (await load(feeds, '?open=a', fetch)) as never, form: null } }).body
	expect(html).toContain('arrive with their instance')
	expect(html).not.toContain('Delete this feed')
})

test('each page asks for its own group', async () => {
	for (const [page, group] of [[feeds, 'feed'], [instances, 'instance']] as const) {
		const { fetch, calls } = core(routes())
		await load(page, '?q=x', fetch)
		expect(calls[0][0]).toBe(`GET /admin/sources?filter=${group}&q=x`)
	}
})

test('delete posts the block choice once and moves on, keeping the search', async () => {
	const { fetch, calls } = core({ '/admin/sources/a/delete': {} })
	const go = act(feeds, 'act', [['id', 'a'], ['verb', 'delete'], ['block', '1'], ['commandId', 'c'], ['next', 'b']], fetch, '?q=x')
	await expect(go).rejects.toMatchObject({ status: 303, location: '/admin/feeds?deleted=1&q=x&open=b' })
	expect(calls.map((c) => c[0])).toEqual(['POST /admin/sources/a/delete'])
	expect(body(calls[0])).toEqual({ commandId: 'c:a', block: true })
})

test('an unknown verb never reaches core; a refusal shows core’s reason', async () => {
	const { fetch, calls } = core({})
	expect(await act(feeds, 'act', [['id', 'a'], ['verb', 'constructor']], fetch)).toMatchObject({ status: 400 })
	expect(calls).toEqual([])
	expect(await act(feeds, 'act', [['id', 'a'], ['verb', 'pause']], fetch)).toMatchObject({ status: 400, data: { error: 'nope' } })
})

test('ticked rows each get their own command and result', async () => {
	const { fetch, calls } = core({ '/admin/sources/a/': {} })
	const r = await act(feeds, 'bulk', [['pick', 'a|A'], ['pick', 'b|B|b'], ['verb', 'delete'], ['commandId', 'c']], fetch)
	expect(r).toEqual({ results: [{ name: 'A', error: null }, { name: 'B|b', error: 'nope' }] })
	expect(calls.map((c) => body(c).commandId)).toEqual(['c:a', 'c:b'])
	expect(body(calls[0]).block).toBe(false)
})

const person = { id: 'u', handle: 'newguy', displayName: 'N', kind: 'local', emailVerified: true, createdAt: '2026-12-28T00:00:00Z', feedUrl: null, isGuest: false, isWaiting: true, banDomain: 'spam.test' }
const people = { '/admin/people?': { items: [person], nextCursor: null }, '/admin/people/u': { person, email: 'n@spam.test', postCount: 3, posts: [], held: [], profile: { bio: '<b>Hi</b>', role: 'Baker', pronouns: '', place: '', links: ['https://n.test/me'], picture: null, updatedAt: '2026-12-28T00:00:00Z' }, feedsGone: 5, otherFeeds: [{ id: 'f', name: 'F', followers: 2 }] } }

test('the users page leaves “other feeds” unticked, and guests have no ban', async () => {
	const { fetch } = core(people)
	const data = await load(users, '?open=u', fetch)
	const html = render(Users, { props: { data: data as never, form: null } }).body
	expect(html).toContain('5 feeds only they follow will go too')
	expect(html).toMatch(/<input type="checkbox" name="feeds" value="1"\s*\/?>/)
	expect(html).toContain('Also delete the 1 other feed they added')
	expect(html).toContain('Also block everyone at spam.test')
	const guest = { ...data, detail: { ...(data.detail as object), email: null } }
	expect(render(Users, { props: { data: guest as never, form: null } }).body).not.toContain('Delete and ban @')
})

test('deleting a user passes the ticked feeds; a ban that leaves someone active is reported', async () => {
	const { fetch, calls } = core({ '/admin/people/u/ban': { removedSignUps: 0, stillActive: ['@twin'] }, '/admin/people/u': {} })
	await expect(act(users, 'remove', [['id', 'u'], ['verb', 'delete'], ['feeds', '1']], fetch)).rejects.toMatchObject({ location: '/admin/users?deleted=1' })
	expect(calls[0][0]).toBe('DELETE /admin/people/u?feeds=1')
	expect(await act(users, 'remove', [['id', 'u'], ['verb', 'ban'], ['domain', '1']], fetch)).toMatchObject({ results: [{ note: expect.stringContaining('@twin') }] })
	expect(body(calls[1])).toEqual({ domain: true, feeds: false })
})

test('a person’s profile is shown as text and can be removed; an empty one offers nothing', async () => {
	const { fetch } = core(people)
	const data = await load(users, '?open=u&q=x', fetch)
	const html = render(Users, { props: { data: data as never, form: null } }).body
	expect(html).toContain('&lt;b>Hi&lt;/b>')
	expect(html).toContain('https://n.test/me')
	expect(html).not.toContain('href="https://n.test')
	expect(html).toContain('action="?/removeProfile&amp;q=x&amp;open=u"')
	const refused = render(Users, { props: { data: data as never, form: { error: 'unknown person' } as never } }).body
	expect(refused.split('?/removeProfile')[1].split('</form>')[0]).toContain('unknown person')
	const detail = data.detail as { profile: object }
	const none = { ...data, detail: { ...detail, profile: { ...detail.profile, bio: '', role: '', links: [] } } }
	const without = render(Users, { props: { data: none as never, form: null } }).body
	expect(without).toContain('No profile.')
	expect(without).not.toContain('?/removeProfile')
})

test('removing a profile keeps the account and stays on the person; a refusal is reported', async () => {
	const { fetch, calls } = core({ '/admin/people/u/profile': { ok: true } })
	const fields: [string, string][] = [['id', 'u'], ['handle', '@newguy'], ['verb', 'profile']]
	expect(await act(users, 'removeProfile', fields, fetch)).toEqual({ results: [{ name: '@newguy', note: 'profile removed' }] })
	expect(calls.map((c) => c[0])).toEqual(['DELETE /admin/people/u/profile'])
	expect(await act(users, 'removeProfile', fields, core({}).fetch)).toMatchObject({ status: 400, data: { error: 'nope' } })
})

const show = async (Page: typeof Feeds, page: { load: unknown }, r: Record<string, unknown>, search = '?open=a') =>
	render(Page, { props: { data: (await load(page, search, core(r).fetch)) as never, form: null } }).body

// Browsers answer Enter with the form's first button that is not disabled.
test('Enter in a form that can delete chooses no action, and the server then does nothing', async () => {
	for (const html of [await show(Feeds, feeds, routes()), await show(Users as never, users, people, '?open=u')]) {
		const risky = html.split('<form').slice(1).map((f) => f.split('</form>')[0]).filter((f) => /value="(delete|ban|profile)"/.test(f))
		expect(risky.length).toBeGreaterThan(1)
		for (const f of risky) {
			const first = f.slice(f.indexOf('<button')).split('>')[0]
			expect(first).toContain('value=""')
			expect(first).not.toContain('disabled')
		}
	}
	for (const [page, name] of [[feeds, 'act'], [feeds, 'bulk'], [users, 'remove'], [users, 'bulk'], [users, 'removeProfile']] as const) {
		for (const verb of ['', 'other']) {
			const { fetch, calls } = core({ '/admin/': {} })
			await act(page, name, [['id', 'a'], ['pick', 'a|A'], ['verb', verb]], fetch)
			expect(calls, `${name} ${verb}`).toEqual([])
		}
	}
})

test('an author opened on the instances page is named and deleted as a feed', async () => {
	const html = await show(Instances as never, instances, routes({ group: 'author' }))
	expect(html).toContain('Delete this feed')
	expect(html).not.toContain('Delete this instance')
})

test('“Also block” starts ticked for a blocked item, and says what else would go', async () => {
	const ticked = /name="block" value="1" checked/
	expect(await show(Feeds, feeds, routes({ status: 'blocked' }))).toMatch(ticked)
	expect(await show(Feeds, feeds, routes())).not.toMatch(ticked)
	const kept = { ...counts, keptAuthors: 1, ifBlocked: { posts: 5, followers: 3, authors: 1, keptAuthors: 0 } }
	expect(await show(Instances as never, instances, routes({ group: 'instance' }, kept))).toContain('1 author and 5 posts, followed by 3 people')
})

test('a link to something deleted says so', async () => {
	expect(await show(Feeds, feeds, { '/admin/sources?': { items: [], nextCursor: null }, '/admin/tombstones': { tombstones: [] } }, '?open=gone')).toContain('no longer exists')
})

test('Add instance says why an address is no feed, and which feeds a page has', async () => {
	const add = async (answer: object) => {
		const fetch = vi.fn(async () => Response.json({ error: 'x', reason: null, status: null, choices: [], ...answer }, { status: 422 }))
		return ((await act(instances, 'connect', [['url', 'https://site.test/'], ['commandId', 'c']], fetch)) as { data: { error: string } }).data.error
	}
	expect(await add({ reason: 'refused', status: 403 })).toBe('The site refused RSC (error 403).')
	const page = { url: 'https://site.test/', format: 'hfeed', reason: null }
	expect(await add({ choices: [{ url: 'https://site.test/users/rss.xml', format: 'rss', reason: null }, page] })).toBe('This is a web page. Its feeds: https://site.test/users/rss.xml')
	expect(await add({ choices: [page] })).toBe('This is a web page, and RSC found no feed on it.')
})

test('an opened feed or instance has its link card switch, a plain form that shows what is set', async () => {
	const open = async (page: 'feeds' | 'instances', over: object) => {
		const { fetch } = core(routes(over))
		const [mod, Page] = page === 'feeds' ? [feeds, Feeds] : [instances, Instances]
		const html = render(Page as typeof Feeds, { props: { data: (await load(mod, '?open=a&q=x', fetch)) as never, form: null } }).body
		return html.match(/<form[^>]*action="\?\/linkCards[\s\S]*?<\/form>/)![0]
	}
	const on = await open('feeds', { linkCards: true })
	expect(on).toContain('action="?/linkCards&amp;q=x&amp;open=a"')
	expect(on).toContain('Show link cards for this feed')
	expect(on).toContain('name="id" value="a"')
	expect(on).toMatch(/<input[^>]*name="linkCards"[^>]*checked/)
	expect(await open('feeds', { linkCards: false })).not.toContain('checked')
	expect(await open('instances', { group: 'instance', linkCards: true })).toContain('Show link cards for this instance')
	const why = 'Off for the whole instance: switch it on there first.'
	expect(await open('feeds', { linkCards: true, linkCardsOffBy: 'instance' })).toContain(why)
	for (const over of [{}, { linkCardsOffBy: null }]) expect(await open('feeds', { linkCards: true, ...over })).not.toContain(why)
})

test('the link card switch of a feed: ticked or not, and nothing for a form without it', async () => {
	const { fetch, calls } = core({ '/admin/sources/a%2Fb/link-cards': {} })
	expect(await act(feeds, 'linkCards', [['id', 'a/b'], ['switches', '1'], ['linkCards', 'on']], fetch)).toEqual({ done: true })
	expect(await act(instances, 'linkCards', [['id', 'a/b'], ['switches', '1']], fetch)).toEqual({ done: true })
	expect(calls.map((c) => [c[0], body(c)])).toEqual([['PUT /admin/sources/a%2Fb/link-cards', { on: true }], ['PUT /admin/sources/a%2Fb/link-cards', { on: false }]])
	expect(await act(feeds, 'linkCards', [['id', 'a']], fetch)).toMatchObject({ status: 400 })
	expect(calls).toHaveLength(2)
	expect(await act(feeds, 'linkCards', [['id', 'z'], ['switches', '1']], fetch)).toMatchObject({ status: 409, data: { error: 'nope' } })
})
