import { test, expect } from 'vitest'
import { queueCard } from '../src/link-cards/store.ts'
import { instancePrefix } from '../src/logical/membership.ts'
import { firehoseEntry } from '../src/api/logical-routes.ts'
import { makeTestApp, feedItem } from './approval-helper.ts'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const FEED = 'https://news.example/feed.xml'
const ARTICLE = 'https://news.example/2026/12/ice'
const PAGE = 'https://jane.example/a'

async function setup() {
  const t = await makeTestApp()
  const { raw } = t.repo
  const boss = await t.admin()
  const ann = await t.register('ann@x.test')
  const annId = (await t.me(ann)).user.id
  t.repo.people.stampApproved(annId, new Date().toISOString())

  const post = async (content: string, cookie = ann): Promise<string> => {
    const res = await t.send('POST', '/posts', cookie, { content })
    expect(res.status).toBe(201)
    return ((await res.json()) as { post: { id: string } }).post.id
  }
  // What the worker does, without the page.
  const show = (id: string, title = 'A title') => {
    raw.prepare(`UPDATE link_cards SET due_at = '2000' WHERE logical_item_id = ?`).run(id)
    const job = t.service.linkCards.next('2001')
    expect(job?.itemId).toBe(id)
    expect(t.service.linkCards.finish(job!, { kind: 'link', asked: PAGE, url: PAGE, title, summary: 'A summary', picture: JPEG, readAt: new Date().toISOString() })).toBe(true)
  }
  const card = async (content = `look ${PAGE}`) => {
    const id = await post(content)
    show(id)
    return id
  }
  const feedCard = async (url = FEED, link = ARTICLE) => {
    const id = await feedItem(t, url, link)
    t.db.write((tx) => queueCard(tx, id, new Date().toISOString()))
    show(id)
    return id
  }
  const picture = (id: string) => t.app.request(`/link-cards/${id}/picture.jpg`)
  const itemCard = async (id: string, cookie = '') => {
    const res = await t.send('GET', `/post/${id}/thread`, cookie)
    const env = (await res.json()) as { nodes: { item?: { id: string; linkCard: unknown } }[] }
    return env.nodes.find((n) => n.item?.id === id)!.item!.linkCard
  }
  const state = (id: string) => raw.prepare(`SELECT state FROM link_cards WHERE logical_item_id = ?`).pluck().get(id)
  const settings = (over: Record<string, unknown>) =>
    t.send('PATCH', '/admin/settings', boss, { maxSubsPerUser: 500, maxRemoteItemsPerSource: 0, maxRemoteItemAgeDays: 0, feedItemLimit: 50, ...over })
  const feedSwitch = (id: string, body: unknown, cookie = boss) => t.send('PUT', `/admin/sources/${encodeURIComponent(id)}/link-cards`, cookie, body)
  const sourcePage = async (id: string) => (await (await t.send('GET', `/admin/sources/${encodeURIComponent(id)}`, boss)).json()) as { linkCards: boolean; linkCardsOffBy: 'instance' | null }
  const ownSwitch = async (id: string) => (await sourcePage(id)).linkCards
  return { ...t, raw, boss, ann, annId, post, show, card, feedCard, picture, itemCard, state, settings, feedSwitch, ownSwitch, sourcePage }
}

// ---- the picture --------------------------------------------------------------

test('anyone gets the picture of a shown card; browsers keep it ten minutes', async () => {
  const s = await setup()
  for (const id of [await s.card(), await s.feedCard()]) {
    const res = await s.picture(id)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect(res.headers.get('cache-control')).toBe('public, max-age=600')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG)
  }
})

test('no picture for an unknown post, a post without a card, one still waiting or one deleted', async () => {
  const s = await setup()
  const bare = await s.post('no link')
  s.raw.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(bare)
  const gone = await s.card(`see ${PAGE}`)
  const stillWaiting = await s.post(`again ${PAGE}`)
  expect((await s.send('DELETE', `/posts/${gone}`, s.ann)).status).toBe(200)
  for (const id of ['nope', bare, stillWaiting, gone]) {
    const res = await s.picture(id)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not found' })
  }
})

test('the picture is gone as soon as the post is hidden, and back when it is restored', async () => {
  const s = await setup()
  const id = await s.feedCard()
  const moderate = (action: string) => s.send('POST', `/admin/items/${id}/${action}`, s.boss, { commandId: `${action}-1`, category: 'spam' })
  expect((await moderate('hide')).status).toBe(200)
  const res = await s.picture(id)
  expect(res.status).toBe(404)
  expect(await res.json()).toEqual(await (await s.picture('nope')).json())
  expect((await moderate('restore')).status).toBe(200)
  expect((await s.picture(id)).status).toBe(200)
})

test('no picture while the feed of the post is blocked', async () => {
  const s = await setup()
  const id = await s.feedCard()
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = ?`).run(FEED)
  expect((await s.picture(id)).status).toBe(404)
})

// ---- the author removes a card ------------------------------------------------

test('the author removes the card of their post: it is gone and an edit brings none', async () => {
  const s = await setup()
  const id = await s.card()
  expect(await s.itemCard(id)).toMatchObject({ title: 'A title' })
  const res = await s.send('DELETE', `/posts/${id}/link-card`, s.ann)
  expect(res.status).toBe(200)
  expect(await s.itemCard(id)).toBeNull()
  expect((await s.picture(id)).status).toBe(404)
  expect((await s.send('DELETE', `/posts/${id}/link-card`, s.ann)).status).toBe(200) // may be repeated
  expect((await s.send('PATCH', `/posts/${id}`, s.ann, { content: 'now https://other.example/b' })).status).toBe(200)
  expect(s.state(id)).toBe('removed')
  expect(s.service.linkCards.next('9999')).toBeUndefined()
})

test('a card removed while its page is read is not written', async () => {
  const s = await setup()
  const id = await s.post(`look ${PAGE}`)
  s.raw.prepare(`UPDATE link_cards SET due_at = '2000' WHERE logical_item_id = ?`).run(id)
  const job = s.service.linkCards.next('2001')!
  expect(job.itemId).toBe(id)
  expect((await s.send('DELETE', `/posts/${id}/link-card`, s.ann)).status).toBe(200)
  expect(s.service.linkCards.finish(job, { kind: 'link', asked: PAGE, url: PAGE, title: 'Late', summary: null, picture: JPEG, readAt: new Date().toISOString() })).toBe(false)
  expect(s.state(id)).toBe('removed')
})

test('nobody removes the card of another\'s post: not a guest, a member, a waiting one or the admin', async () => {
  const s = await setup()
  const id = await s.card()
  const fromFeed = await s.feedCard()
  const path = `/posts/${id}/link-card`
  expect((await s.send('DELETE', path)).status).toBe(401)
  expect((await s.send('DELETE', path, await s.guest())).status).toBe(403)
  const bob = await s.register('bob@x.test') // waits for approval
  expect((await s.me(bob)).isWaiting).toBe(true)
  expect((await s.send('DELETE', path, bob)).status).toBe(403)
  expect((await s.send('DELETE', path, s.boss)).status).toBe(403) // the admin has a route of their own
  // A post of a feed is nobody's here, hidden or not: it answers as an unknown one.
  expect((await s.send('DELETE', `/posts/${fromFeed}/link-card`, s.ann)).status).toBe(404)
  expect((await s.send('DELETE', '/posts/nope/link-card', s.ann)).status).toBe(404)
  expect(s.state(id)).toBe('shown')
  expect(s.state(fromFeed)).toBe('shown')
})

test('removing where there is no card answers 404', async () => {
  const s = await setup()
  const id = await s.post('no link')
  s.raw.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(id)
  expect((await s.send('DELETE', `/posts/${id}/link-card`, s.ann)).status).toBe(404)
  expect((await s.send('DELETE', `/admin/items/${id}/link-card`, s.boss)).status).toBe(404)
})

// ---- the admin removes a card -------------------------------------------------

test('the admin removes the card of any post; nobody else by that route', async () => {
  const s = await setup()
  const local = await s.card()
  const fromFeed = await s.feedCard()
  const path = `/admin/items/${fromFeed}/link-card`
  expect((await s.send('DELETE', path)).status).toBe(401)
  expect((await s.send('DELETE', path, await s.guest())).status).toBe(403)
  expect((await s.send('DELETE', path, s.ann)).status).toBe(403)
  expect(s.state(fromFeed)).toBe('shown')
  for (const id of [fromFeed, local]) {
    expect((await s.send('DELETE', `/admin/items/${id}/link-card`, s.boss)).status).toBe(200)
    expect(s.state(id)).toBe('removed')
    expect(await s.itemCard(id)).toBeNull()
    expect((await s.picture(id)).status).toBe(404)
  }
  expect((await s.send('DELETE', '/admin/items/nope/link-card', s.boss)).status).toBe(404)
})

// ---- a member's own switch ----------------------------------------------------

test('a member switches cards off for themselves; /me says so', async () => {
  const s = await setup()
  const shown = async (cookie: string) => ((await (await s.send('GET', '/me', cookie)).json()) as { linkCards: boolean }).linkCards
  expect(await shown(s.ann)).toBe(true)
  expect((await s.send('PUT', '/me/link-cards', s.ann, { show: false })).status).toBe(200)
  expect((await s.send('PUT', '/me/link-cards', s.ann, { show: false })).status).toBe(200)
  expect(await shown(s.ann)).toBe(false)
  expect(await shown(s.boss)).toBe(true)
  // Only where it is drawn: the post still carries its card.
  expect(await s.itemCard(await s.card(), s.ann)).toMatchObject({ title: 'A title' })
  expect((await s.send('PUT', '/me/link-cards', s.ann, { show: true })).status).toBe(200)
  expect(await shown(s.ann)).toBe(true)
})

test('a guest sees cards and has no switch; a wrong body is refused', async () => {
  const s = await setup()
  const guest = await s.guest()
  expect(((await (await s.send('GET', '/me', guest)).json()) as { linkCards: boolean }).linkCards).toBe(true)
  expect((await s.send('PUT', '/me/link-cards', guest, { show: false })).status).toBe(403)
  expect((await s.send('PUT', '/me/link-cards', '', { show: false })).status).toBe(401)
  for (const body of [{}, { show: 'false' }, { show: 0 }, null, undefined]) {
    expect((await s.send('PUT', '/me/link-cards', s.ann, body)).status).toBe(400)
  }
  expect(s.raw.prepare(`SELECT count(*) FROM link_cards_hidden`).pluck().get()).toBe(0)
})

// ---- a feed's switch ----------------------------------------------------------

test('the admin switches a feed off and on: its cards and their pictures go and come back', async () => {
  const s = await setup()
  const id = await s.feedCard()
  const local = await s.card()
  expect(await s.ownSwitch(FEED)).toBe(true)
  expect((await s.feedSwitch(FEED, { on: false })).status).toBe(200)
  expect((await s.feedSwitch(FEED, { on: false })).status).toBe(200)
  expect(await s.ownSwitch(FEED)).toBe(false)
  expect(await s.itemCard(id)).toBeNull()
  expect((await s.picture(id)).status).toBe(404)
  expect((await s.picture(local)).status).toBe(200)
  expect((await s.feedSwitch(FEED, { on: true })).status).toBe(200)
  expect(await s.itemCard(id)).toMatchObject({ title: 'A title' })
  expect((await s.picture(id)).status).toBe(200)
})

test('an instance that is off covers its member feed, whose own switch still says on', async () => {
  const s = await setup()
  const instance = 'https://peer.example/users/rss.xml'
  const member = `${instancePrefix(instance)}bo/feed.xml`
  const id = await s.feedCard(member, 'https://peer.example/post/1')
  const now = new Date().toISOString()
  s.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', ?)`).run(instance, instance, now)
  s.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(instance, now, now)
  expect((await s.feedSwitch(instance, { on: false })).status).toBe(200)
  expect(await s.ownSwitch(instance)).toBe(false)
  expect(await s.sourcePage(member)).toMatchObject({ linkCards: true, linkCardsOffBy: 'instance' })
  expect(await s.sourcePage(instance)).toMatchObject({ linkCards: false, linkCardsOffBy: null })
  expect((await s.picture(id)).status).toBe(404)
  // Off by its own switch as well: that one is what the page says.
  expect((await s.feedSwitch(member, { on: false })).status).toBe(200)
  expect(await s.sourcePage(member)).toMatchObject({ linkCards: false, linkCardsOffBy: null })
  expect((await s.feedSwitch(member, { on: true })).status).toBe(200)
  expect((await s.feedSwitch(instance, { on: true })).status).toBe(200)
  expect(await s.sourcePage(member)).toMatchObject({ linkCards: true, linkCardsOffBy: null })
})

test('a feed switch is the admin\'s, for a feed that exists, with a yes or no', async () => {
  const s = await setup()
  await s.feedCard()
  expect((await s.feedSwitch(FEED, { on: false }, '')).status).toBe(401)
  expect((await s.feedSwitch(FEED, { on: false }, s.ann)).status).toBe(403)
  expect((await s.feedSwitch(FEED, { on: false }, await s.guest())).status).toBe(403)
  for (const body of [{}, { on: 'off' }, null, undefined]) expect((await s.feedSwitch(FEED, body)).status).toBe(400)
  expect((await s.feedSwitch('nope', { on: false })).status).toBe(404)
  expect(s.raw.prepare(`SELECT count(*) FROM link_cards_off`).pluck().get()).toBe(0)
})

// ---- the site's switch --------------------------------------------------------

test('the site switch: off, no card is anywhere; on again, they are back', async () => {
  const s = await setup()
  const local = await s.card()
  const fromFeed = await s.feedCard()
  const given = async () => ((await (await s.send('GET', '/admin/settings', s.boss)).json()) as { linkCards: boolean }).linkCards
  const timeline = async () => ((await (await s.send('GET', '/timeline')).json()) as { timeline: { id: string; linkCard: unknown }[] }).timeline
  expect(await given()).toBe(true)

  const off = await s.settings({ linkCards: false })
  expect(off.status).toBe(200)
  expect(await off.json()).toMatchObject({ linkCards: false })
  expect(await given()).toBe(false)
  expect(await s.repo.getSetting('link_cards')).toBe('off')
  expect((await timeline()).map((i) => i.linkCard)).toEqual([null, null])
  for (const id of [local, fromFeed]) {
    expect(await s.itemCard(id)).toBeNull()
    expect((await s.picture(id)).status).toBe(404)
  }
  // Another setting saved without the field leaves it off.
  expect((await s.settings({})).status).toBe(200)
  expect(await given()).toBe(false)

  expect((await s.settings({ linkCards: true })).status).toBe(200)
  expect(await given()).toBe(true)
  expect((await timeline()).every((i) => i.linkCard)).toBe(true)
  expect((await s.picture(local)).status).toBe(200)
  expect((await s.picture(fromFeed)).status).toBe(200)
})

test('the site switch takes only a yes or no', async () => {
  const s = await setup()
  expect((await s.settings({ linkCards: 'off' })).status).toBe(400)
  expect(await s.repo.getSetting('link_cards')).toBeUndefined()
})

// ---- what leaves the site -----------------------------------------------------

test('a key reads cards under /api/v1, and can change nothing about them', async () => {
  const s = await setup()
  const id = await s.card()
  const { key } = (await (await s.send('POST', '/me/api-keys', s.ann, { name: 'k', permissions: { posts: ['read'] } })).json()) as { key: string }
  const withKey = (method: string, path: string) => s.app.request(path, { method, headers: { 'x-api-key': key, 'content-type': 'application/json' } })
  const mine = (await (await withKey('GET', '/me/posts')).json()) as { timeline: { id: string; linkCard: unknown }[] }
  expect(mine.timeline.find((i) => i.id === id)!.linkCard).toMatchObject({ kind: 'link', url: PAGE, site: 'jane.example', title: 'A title' })
  for (const [method, path] of [['DELETE', `/posts/${id}/link-card`], ['DELETE', `/admin/items/${id}/link-card`], ['PUT', '/me/link-cards'], ['PUT', `/admin/sources/x/link-cards`]] as const) {
    expect((await withKey(method, path)).status).toBe(401)
  }
})

test('the feeds and the firehose carry nothing of a card', async () => {
  const s = await setup()
  const id = await s.post(`look ${PAGE}`)
  s.show(id, 'Words of the page')
  const { user } = await s.me(s.ann)
  for (const path of ['/users/rss.xml', `/users/${user.handle}/feed.xml`, `/users/${user.handle}/feed.json`]) {
    const res = await s.app.request(path)
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain(PAGE)
    expect(body).not.toMatch(/Words of the page|A summary|linkCard|link-card/)
  }
  const item = s.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] }))!
  expect(item.linkCard).toBeTruthy()
  expect(JSON.stringify(firehoseEntry(item, { publicUrl: null, hubUrl: null, rssCloud: false }))).not.toMatch(/Words of the page|A summary|linkCard/)
})
