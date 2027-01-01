// Channels, and what was read (docs/superpowers/plans/2027-01-01-channels.md).
import { expect, test } from 'vitest'
import { contentsOf } from '../src/logical/channels.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

const HOUR = 3_600_000, ago = (ms: number) => new Date(Date.now() - ms).toISOString()
interface Entry { id: string; date?: string | null; tag?: string }

async function setup() {
  const feeds: Record<string, string> = {}
  const t = await makeTestApp({ web: new Proxy({}, { get: (_, url) => feeds[String(url)] }) as never }), raw = t.repo.raw
  const say = (url: string, entries: Entry[]) => { feeds[url] = `<rss version="2.0"><channel><title>T</title><link>${new URL(url).origin}</link>${entries.map((e) => `<item><guid isPermaLink="false">${e.id}</guid><link>${new URL(url).origin}/${e.id}</link><description>${e.id}</description>${e.date ? `<pubDate>${new Date(e.date).toUTCString()}</pubDate>` : ''}${e.tag ? `<category>${e.tag}</category>` : ''}</item>`).join('')}</channel></rss>` }
  const lookupFn = async () => [{ address: '93.184.216.34' }], fetchFn = (async (u: string | URL) => new Response(feeds[String(u)] ?? '', { status: feeds[String(u)] ? 200 : 404 })) as unknown as typeof fetch
  const read = async (url: string) => {
    const now = () => new Date().toISOString(), id = raw.prepare('SELECT id FROM remote_sources_v2 WHERE canonical_url = ?').pluck().get(url) as string
    await createAcquisition({ db: t.db, lookupFn, fetchFn }).acquireSource(id, { kind: 'scheduled' }, undefined)
    const { runVerificationBatch } = createVerificationRunner({ db: t.db, store: t.store, lookupFn, fetchFn })
    await drainReconciliationAsync({ store: t.store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  }
  const member = async (name: string) => {
    const cookie = await t.register(`${name}@x.test`), { user } = await t.me(cookie)
    t.repo.people.stampApproved(user.id, new Date().toISOString())
    const call = async (method: string, path: string, body?: unknown) => { const res = await t.send(method, path, cookie, body), text = await res.text(); return { status: res.status, body: text ? JSON.parse(text) : null } }
    const mine = async () => (await call('GET', '/me/channels')).body as { channels: { id: string; name: string; kind: string; unread: number }[]; all: number; follows: { kind: string; ref: string; channels: string[]; isPerson: boolean }[] }
    return {
      ...user, call, mine,
      add: async (name: string) => (await call('POST', '/me/channels', { name })).body.id as string,
      follow: async (url: string, more: object = {}) => (await call('POST', '/me/subscriptions', { url, commandId: crypto.randomUUID(), ...more })).body.subscription?.sourceId as string,
      // As the page of a channel has them: words, and whether unread.
      page: async (query: string) => { const { body } = await call('GET', `/timeline?${query}`); return { asOf: body.asOf as string, posts: (body.timeline as { content: string; unread?: true }[]).map((i) => (i.unread ? '*' : '') + i.content) } },
      numbers: async () => { const m = await mine(); return { all: m.all, ...Object.fromEntries(m.channels.map((c) => [c.name, c.unread])) } },
      post: async (content: string) => (await call('POST', '/posts', { content })).body.post.id as string,
    }
  }
  // As if all was followed a while ago.
  const since = (ms: number) => { for (const table of ['source_subscriptions_v2', 'follows', 'tag_follows']) raw.prepare(`UPDATE ${table} SET created_at = ?`).run(ago(ms)) }
  return { ...t, raw, say, read, member, since }
}
const TECH = 'https://tech.example/feed', POD = 'https://pod.example/feed'

test('what one follows is in the first channel until it is put elsewhere; each member has their own', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob')
  s.say(TECH, [{ id: 't1', date: ago(HOUR) }])
  s.say(POD, [{ id: 'p1', date: ago(HOUR) }])
  expect((await ann.mine()).channels).toMatchObject([{ id: 'people', name: 'People', kind: 'people' }, { id: 'feeds', name: 'Feeds', kind: 'feeds' }])
  const tech = await ann.follow(TECH), pod = await ann.follow(POD), where = async (who = ann) => Object.fromEntries((await who.mine()).follows.map((f) => [f.ref, f.channels]))
  await bob.follow(TECH)
  expect(await where()).toEqual({ [tech]: ['feeds'], [pod]: ['feeds'] })
  const news = await ann.add('  News  '), daily = await ann.add('Daily')
  expect((await ann.call('PUT', '/me/channels/links', { kind: 'feed', ref: tech, channels: [news, daily] })).status).toBe(204)
  expect(await where()).toMatchObject({ [tech]: expect.arrayContaining([news, daily]), [pod]: ['feeds'] })
  // Nobody else's, and nothing one does not follow.
  expect(await where(bob)).toEqual({ [tech]: ['feeds'] })
  await bob.call('PUT', '/me/channels/links', { kind: 'feed', ref: tech, channels: [news] })
  expect(await where(bob)).toEqual({ [tech]: ['feeds'] })
  expect((await bob.call('PUT', '/me/channels/links', { kind: 'feed', ref: pod, channels: ['feeds'] })).status).toBe(404)
  for (const [method, body] of [['PATCH', { name: 'x' }], ['DELETE', undefined]] as const) expect((await bob.call(method, `/me/channels/${news}`, body)).status).toBe(404)
  expect((await bob.call('GET', `/timeline?channel=${news}`)).status).toBe(404)
  expect((await s.send('GET', `/timeline?channel=feeds`)).status).toBe(404)
  // In the first one and another.
  await ann.call('PUT', '/me/channels/links', { kind: 'feed', ref: pod, channels: ['feeds', daily] })
  expect((await where())[pod].sort()).toEqual(['feeds', daily].sort())
  // A channel goes: what was only there is in the first one. The two that are always there stay.
  await ann.call('PUT', '/me/channels/links', { kind: 'feed', ref: tech, channels: [news] })
  expect((await ann.call('DELETE', `/me/channels/${news}`)).status).toBe(204)
  expect((await where())[tech]).toEqual(['feeds'])
  for (const id of ['feeds', 'people', 'all', 'nonsense']) expect((await ann.call('DELETE', `/me/channels/${id}`)).status).toBe(404)
  // Followed again, it begins anew.
  await ann.call('DELETE', `/me/subscriptions/${pod}`, { commandId: 'c1' })
  const podAgain = await ann.follow(POD)
  expect((await where())[podAgain]).toEqual(['feeds'])
  // With a choice of channels; not if it is followed already.
  const other = await ann.follow('https://other.example/feed', { channels: [daily], check: false }), again = await ann.call('POST', '/me/subscriptions', { url: 'https://other.example/feed', commandId: 'c2', channels: ['feeds'], check: false })
  expect([again.status, (await where())[other]]).toEqual([200, [daily]])
  // The same form sent again leaves what was chosen since.
  const form = { url: 'https://form.example/feed', commandId: 'c3', channels: [daily], check: false }, ref = (await ann.call('POST', '/me/subscriptions', form)).body.subscription.sourceId
  await ann.call('PUT', '/me/channels/links', { kind: 'feed', ref, channels: [daily, 'feeds'] })
  await ann.call('POST', '/me/subscriptions', form)
  expect((await where())[ref].sort()).toEqual([daily, 'feeds'].sort())
  // Somebody here by their feed: in People, and in a channel only if one was chosen.
  const mine = `${PUB}/users/${bob.handle}/feed.xml`
  expect((await ann.call('POST', '/me/subscriptions', { url: mine, commandId: 'c4', channels: ['feeds'] })).status).toBe(201)
  expect((await where())[bob.id]).toEqual(['people'])
})

test('names and their order', async () => {
  const s = await setup(), ann = await s.member('ann'), names = async () => (await ann.mine()).channels.map((c) => c.name)
  const a = await ann.add('A'), b = await ann.add('B'), c = await ann.add('C')
  expect(await names()).toEqual(['People', 'Feeds', 'A', 'B', 'C'])
  for (const name of ['', '   ', 'x'.repeat(61), 'feeds', 'people', 'a']) expect((await ann.call('POST', '/me/channels', { name })).status, name).toBe(400)
  expect((await ann.call('PATCH', '/me/channels/feeds', { name: 'Podcasts' })).body).toEqual({ id: 'feeds', name: 'Podcasts', kind: 'feeds' })
  expect((await ann.call('PATCH', `/me/channels/${a}`, { name: 'a' })).status).toBe(200) // the same one may
  expect((await ann.call('PATCH', '/me/channels/people', { name: 'x' })).status).toBe(404)
  // Only those named change places.
  await ann.call('PUT', '/me/channels/order', { channels: [c, 'feeds', 'nonsense'] })
  expect(await names()).toEqual(['People', 'C', 'a', 'B', 'Podcasts'])
  await ann.call('PUT', '/me/channels/order', { channels: [b, a] })
  expect(await names()).toEqual(['People', 'C', 'B', 'a', 'Podcasts'])
  s.raw.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 96) INSERT INTO channels SELECT ?, 'x' || i, 'x' || i, 100 + i FROM n`).run(ann.id)
  expect((await ann.call('POST', '/me/channels', { name: 'one more' })).status).toBe(400)
  const guest = await s.guest()
  expect((await s.send('GET', '/me/channels', guest)).status).toBe(403)
})

test('people are always in People, and in others too; a person of a connected site whose connection ends is a feed', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob'), jo = 'https://peer.example/users/jo/feed.xml'
  await ann.call('POST', '/me/follows', { handle: bob.handle })
  const friends = await ann.add('Friends'), ref = await ann.follow(jo, { check: false })
  await ann.call('PUT', '/me/channels/links', { kind: 'person', ref: bob.id, channels: [friends] })
  const who = () => contentsOf(s.raw, ann.id).map(({ ref, isPerson, channels }) => ({ ref, isPerson, channels }))
  expect(who()).toEqual([{ ref: bob.id, isPerson: true, channels: ['people', friends] }, { ref, isPerson: false, channels: ['feeds'] }])
  s.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES ('peer', 'https://peer.example/users/rss.xml', 'aggregate', 'enabled', 'allowed', 'admin_federation', '2026')`).run()
  s.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES ('peer', 'approved', '2026', '2026')`).run()
  expect(who()[1]).toEqual({ ref, isPerson: true, channels: ['people'] })
  await ann.call('PUT', '/me/channels/links', { kind: 'feed', ref, channels: [friends] })
  expect(who()[1].channels).toEqual(['people', friends])
  s.raw.prepare(`UPDATE federation_relationships_v2 SET status = 'pending'`).run()
  expect(who()[1]).toEqual({ ref, isPerson: false, channels: [friends] })
  await ann.call('DELETE', `/me/follows/${bob.handle}`)
  expect(s.raw.prepare(`SELECT count(*) FROM channel_links WHERE kind = 'person'`).pluck().get()).toBe(0)
})

test('a channel shows its posts, and the numbers are those of its unread posts', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob'), cat = await s.member('cat')
  s.say(TECH, [{ id: 'old', date: ago(50 * HOUR) }])
  s.say(POD, [{ id: 'past1' }, { id: 'past2' }]) // without dates
  const tech = await ann.follow(TECH), pod = await ann.follow(POD), news = await ann.add('News')
  await ann.call('PUT', '/me/channels/links', { kind: 'feed', ref: tech, channels: [news, 'feeds'] })
  await ann.call('POST', '/me/follows', { handle: bob.handle })
  await ann.call('POST', '/me/tags', { tag: 'sea', on: true })
  await s.read(TECH); await s.read(POD)
  // The past of what was followed just now is not unread, with dates or without.
  expect(await ann.numbers()).toEqual({ all: 0, People: 0, Feeds: 0, News: 0 })
  // What comes in the first hour is new, if it has a date of its own or was written here.
  s.say(TECH, [{ id: 'old', date: ago(50 * HOUR) }, { id: 'pushed', date: ago(-1000) }])
  s.raw.prepare(`UPDATE source_subscriptions_v2 SET created_at = ?`).run(ago(HOUR / 2))
  await s.read(TECH); const early = await cat.post('Early #sea')
  expect(await ann.numbers()).toEqual({ all: 2, People: 0, Feeds: 2, News: 1 })
  s.say(TECH, [{ id: 'old', date: ago(50 * HOUR) }])
  s.since(40 * HOUR)
  await cat.call('DELETE', `/posts/${early}`)
  expect((await ann.page('channel=feeds')).posts.sort()).toEqual(['*past1', '*past2', '*pushed', 'old'].sort()) // as if it had been followed for long
  await ann.call('POST', '/me/read', { channel: 'all', asOf: (await ann.page('channel=feeds')).asOf })
  expect((await ann.numbers()).all).toBe(0)
  await new Promise((r) => setTimeout(r, 5))
  s.say(TECH, [{ id: 'new', date: ago(HOUR) }, { id: 'late', date: ago(39 * HOUR) }, { id: 'older than the follow', date: ago(45 * HOUR) }])
  await s.read(TECH)
  const words = await bob.post('From Bob'), own = await ann.post('My own #sea'), tagged = await cat.post('Waves #sea')
  await bob.call('POST', '/posts', { content: 'A reply', inReplyTo: words })
  expect(await ann.numbers()).toEqual({ all: 4, People: 1, Feeds: 3, News: 2 })
  expect((await ann.page(`channel=${news}`)).posts).toEqual(['pushed', '*new', '*late', 'older than the follow', 'old'])
  expect((await ann.page('channel=people')).posts).toEqual(['*From Bob'])
  expect((await ann.page('channel=feeds')).posts).toEqual(expect.arrayContaining(['*Waves #sea', '*new', '*late', 'past1']))
  expect((await ann.page('channel=feeds')).posts).not.toContain('My own #sea')
  const all = await ann.page(`followed_by=${ann.handle}`)
  expect([all.posts.filter((p) => p.startsWith('*')).length, all.posts.includes('My own #sea')]).toEqual([4, true])
  // Nobody else is told, nor in what anybody can see.
  expect(JSON.stringify((await bob.call('GET', `/timeline?followed_by=${ann.handle}`)).body)).not.toMatch(/"unread"|"asOf"|channels/)
  expect(JSON.stringify((await ann.call('GET', '/timeline')).body)).not.toMatch(/"unread"|"asOf"/)
  // Read in one is read in all.
  await ann.call('POST', '/me/read', { ids: [tagged, own, 'nonsense'] })
  expect(await ann.numbers()).toEqual({ all: 3, People: 1, Feeds: 2, News: 2 })
  // All of one channel, up to what the page had. A post dated long ago is no exception.
  const { asOf } = await ann.page(`channel=${news}`)
  await new Promise((r) => setTimeout(r, 5))
  s.say(TECH, [{ id: 'newer', date: ago(0) }])
  await s.read(TECH)
  await ann.call('POST', '/me/read', { channel: news, asOf })
  expect(await ann.numbers()).toEqual({ all: 2, People: 1, Feeds: 1, News: 1 })
  for (const body of [{}, { ids: 'x' }, { ids: Array(201).fill('a') }, { channel: 'all' }, { channel: 'all', asOf: 'x' }, { channel: 'all', asOf: '2999-01-01T00:00:00.000Z' }]) expect((await ann.call('POST', '/me/read', body)).status, JSON.stringify(body).slice(0, 40)).toBe(400)
  expect((await ann.call('POST', '/me/read', { channel: 'nonsense', asOf })).status).toBe(404)
  await ann.call('POST', '/me/read', { channel: 'all', asOf: (await ann.page('channel=feeds')).asOf })
  expect([await ann.numbers(), s.raw.prepare('SELECT count(*) FROM item_reads').pluck().get()]).toEqual([{ all: 0, People: 0, Feeds: 0, News: 0 }, 0])
})

test('channels and marks write no journal entry; they go with the account and the post', async () => {
  const s = await setup(), ann = await s.member('ann'), bob = await s.member('bob')
  await ann.call('POST', '/me/follows', { handle: bob.handle })
  const id = await bob.post('x'), head = () => s.store.snapshot((tx) => tx.getJournalMetadata().highWaterSeq), before = head()
  const a = await ann.add('A')
  await ann.call('PUT', '/me/channels/links', { kind: 'person', ref: bob.id, channels: [a] })
  await ann.call('POST', '/me/read', { ids: [id] })
  await ann.call('POST', '/me/read', { channel: a, asOf: new Date(Date.now() - 1).toISOString() })
  expect(head()).toBe(before)
  await bob.call('DELETE', `/posts/${id}`)
  expect(s.raw.pragma('foreign_key_check')).toEqual([])
  s.store.deleteLocalAccount({ accountId: ann.id, actorId: ann.id, now: new Date().toISOString() })
  expect(s.raw.prepare(`SELECT (SELECT count(*) FROM channel_links) + (SELECT count(*) FROM channels) + (SELECT count(*) FROM item_reads) + (SELECT count(*) FROM read_until WHERE user_id = ?)`).pluck().get(ann.id)).toBe(0)
})
