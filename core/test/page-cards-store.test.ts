import { test, expect, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { SqlitePageCards, type NewCard } from '../src/storage/page-cards-sqlite.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { itemsAt } from '../src/webmentions/store.ts'
import { sweepHousekeeping } from '../src/housekeeping.ts'
import { loadConfig } from '../src/config.ts'
import type { User } from '../src/domain/types.ts'
import type { LogicalItemDto } from '../src/logical/types.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

const T = new Date().toISOString()
const at = (hours: number) => new Date(Date.parse(T) + hours * 3_600_000).toISOString()
const PAGE = 'https://jane.example/a'
const JPEG = Buffer.from('jpeg')
const card = (over: Partial<NewCard> = {}): NewCard => ({
  asked: 'http://jane.example/a', url: PAGE, title: 'A title', summary: 'A summary',
  author: { name: 'Jane', url: 'https://jane.example/' }, authorPhoto: JPEG, picture: null, ...over,
})

async function setup() {
  const t = await makeTestApp()
  const member = async (name: string, approved = true) => {
    const cookie = await t.register(`${name}@x.test`)
    const { user } = await t.me(cookie)
    if (approved) t.repo.people.stampApproved(user.id, T)
    return { ...user, kind: 'local', feedUrl: null, createdAt: T, authUserId: null, cookie } as User & { cookie: string }
  }
  const ann = await member('ann')
  const items = async () => ((await (await t.send('GET', '/timeline')).json()) as { timeline: LogicalItemDto[] }).timeline
  const item = async (id: string) => ((await (await t.send('GET', `/post/${id}`)).json()) as { item: LogicalItemDto }).item
  const publish = async (content: string, cardId: string | null, author: User = ann) => {
    const r = await t.service.submitPost(author, content, undefined, undefined, { url: PAGE, cardId })
    if (r.kind !== 'published') throw new Error(r.kind)
    return r.post.id
  }
  const count = (table: string) => t.repo.raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number
  return { ...t, ann, member, items, item, publish, count, cards: t.service.pageCards }
}

const DTO = {
  url: PAGE, site: 'jane.example', title: 'A title', summary: 'A summary',
  author: { name: 'Jane', url: 'https://jane.example/' }, authorPhoto: true, picture: false,
}

test('a card is read again by the address asked, by the same member, within a day', async () => {
  const s = await setup()
  const bob = await s.member('bob')
  const added = s.cards.add(s.ann.id, card(), T)
  expect(added).toEqual({ id: added.id, ...DTO })
  expect(s.cards.recent(s.ann.id, 'http://jane.example/a', at(23))).toEqual(added)
  expect(s.cards.recent(s.ann.id, PAGE, at(1))).toBeUndefined()
  expect(s.cards.recent(bob.id, 'http://jane.example/a', at(1))).toBeUndefined()
  expect(s.cards.recent(s.ann.id, 'http://jane.example/a', at(25))).toBeUndefined()
  expect(s.cards.ofReader(added.id, s.ann.id)).toEqual({ url: PAGE })
  expect(s.cards.ofReader(added.id, bob.id)).toBeUndefined()
  expect(s.cards.pictures(added.id)).toEqual({ author: JPEG, picture: null })
  expect(s.cards.add(s.ann.id, card({ author: null, authorPhoto: null }), T)).toMatchObject({ author: null, authorPhoto: false })
})

test('a post that answers a page carries the address and the card, and the webmention names the address', async () => {
  const s = await setup()
  const c = s.cards.add(s.ann.id, card(), T)
  const id = await s.publish('hi', c.id)
  expect(await s.item(id)).toMatchObject({ parentResolutionState: 'none', parentLogicalItemId: null, replyAddress: PAGE, inReplyToRef: PAGE, pageCard: c })
  expect(s.cards.posts(c.id)).toEqual([id])
  expect(s.repo.raw.prepare(`SELECT kind, state FROM webmention_jobs WHERE post_id = ?`).all(id)).toEqual([{ kind: 'expand', state: 'pending' }])
  expect(s.webmentions.outgoing(id)!.replyAddress).toBe(PAGE)
})

test('without a card the address is kept; ordinary posts and replies have no card', async () => {
  const s = await setup()
  const bare = await s.publish('hi', null)
  expect(await s.item(bare)).toMatchObject({ replyAddress: PAGE, inReplyToRef: PAGE, pageCard: null })
  const plain = await s.service.submitPost(s.ann, 'plain')
  if (plain.kind !== 'published') throw new Error(plain.kind)
  expect(await s.item(plain.post.id)).toMatchObject({ replyAddress: null, inReplyToRef: null, pageCard: null })
  const reply = await s.service.submitPost(s.ann, 'reply', plain.post, undefined, { url: PAGE, cardId: s.cards.add(s.ann.id, card(), T).id })
  if (reply.kind !== 'published') throw new Error(reply.kind)
  expect(await s.item(reply.post.id)).toMatchObject({ parentLogicalItemId: plain.post.id, replyAddress: `${PUB}/post/${plain.post.id}`, pageCard: null })
  expect(s.count('post_page_cards')).toBe(0)
})

test('an edit keeps the address and the card', async () => {
  const s = await setup()
  const c = s.cards.add(s.ann.id, card(), T)
  const id = await s.publish('hi', c.id)
  await s.service.editLocalPost((await s.service.getPost(id))!, 'changed', s.ann)
  expect(await s.item(id)).toMatchObject({ content: 'changed', replyAddress: PAGE, pageCard: c })
})

test('a waiting post keeps the address and the card, and approval publishes them', async () => {
  const s = await setup()
  const eve = await s.member('eve', false)
  const c = s.cards.add(eve.id, card(), T)
  expect(await s.service.submitPost(eve, 'hi', undefined, undefined, { url: PAGE, cardId: c.id })).toEqual({ kind: 'held' })
  expect(await s.service.submitPost(eve, 'bare', undefined, undefined, { url: PAGE, cardId: null })).toEqual({ kind: 'held' })
  expect(await s.service.submitPost(eve, 'plain')).toEqual({ kind: 'held' })
  const held = s.repo.people.listHeld(eve.id)
  expect(held.map((h) => h.page)).toEqual([
    { url: PAGE, card: c },
    { url: PAGE, card: null },
    null,
  ])
  expect(s.repo.people.approve({ userId: eve.id, handle: eve.handle, displayName: eve.displayName, postIds: held.map((h) => h.id), profileUpdatedAt: s.service.profiles.get(eve.id).updatedAt, now: T, publicUrl: PUB }))
    .toEqual({ kind: 'approved', published: 3, dropped: 0 })
  const by = new Map((await s.items()).map((i) => [i.content, i]))
  expect(by.get('hi')).toMatchObject({ replyAddress: PAGE, pageCard: c })
  expect(by.get('bare')).toMatchObject({ replyAddress: PAGE, pageCard: null })
  expect(by.get('plain')).toMatchObject({ replyAddress: null, pageCard: null })
  expect(s.count('held_page_replies')).toBe(0)
})

test('the pictures of a waiting post are read where it is looked at, once a card, and nowhere else', async () => {
  const s = await setup()
  const eve = await s.member('eve', false)
  const c = s.cards.add(eve.id, card(), T)
  for (const text of ['one', 'two']) await s.service.submitPost(eve, text, undefined, undefined, { url: PAGE, cardId: c.id })
  await s.service.submitPost(eve, 'bare', undefined, undefined, { url: PAGE, cardId: null })
  await s.service.submitPost(eve, 'plain')
  const admin = await s.admin()
  const read = vi.spyOn(SqlitePageCards.prototype, 'pictures')
  const withCard = { url: PAGE, card: c, authorPhoto: `data:image/jpeg;base64,${JPEG.toString('base64')}`, picture: null }
  const pages = [withCard, withCard, { url: PAGE, card: null, authorPhoto: null, picture: null }, null]
  try {
    const mine = (await (await s.send('GET', '/me/held-posts', eve.cookie)).json()) as { posts: { page: unknown }[] }
    expect(mine.posts.map((h) => h.page)).toEqual(pages)
    expect(read).toHaveBeenCalledTimes(1)
    const review = (await (await s.send('GET', '/admin/review', admin)).json()) as { items: { id: string; posts: { page: unknown }[] }[] }
    expect(review.items.find((e) => e.id === eve.id)!.posts.map((h) => h.page)).toEqual(pages)
    expect(read).toHaveBeenCalledTimes(2)
    expect((await s.send('GET', `/admin/people/${eve.id}`, admin)).status).toBe(200)
    const postIds = s.repo.people.listHeld(eve.id).map((h) => h.id)
    expect((await s.send('POST', `/admin/review/${eve.id}/approve`, admin, { handle: eve.handle, displayName: eve.displayName, postIds, profileUpdatedAt: null })).status).toBe(200)
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    read.mockRestore()
  }
})

test('a waiting post whose card is gone keeps its address and is published with it', async () => {
  const s = await setup()
  const eve = await s.member('eve', false)
  const c = s.cards.add(eve.id, card(), T)
  await s.service.submitPost(eve, 'hi', undefined, undefined, { url: PAGE, cardId: c.id })
  s.repo.raw.prepare(`DELETE FROM page_cards WHERE id = ?`).run(c.id)
  const [held] = s.repo.people.listHeld(eve.id)
  expect(held!.page).toEqual({ url: PAGE, card: null })
  expect(s.repo.people.approve({ userId: eve.id, handle: eve.handle, displayName: eve.displayName, postIds: [held!.id], profileUpdatedAt: null, now: T, publicUrl: PUB }))
    .toEqual({ kind: 'approved', published: 1, dropped: 0 })
  expect((await s.items()).find((i) => i.content === 'hi')).toMatchObject({ replyAddress: PAGE, pageCard: null })
})

test('the sweep removes day-old cards that no post and no waiting post uses', async () => {
  const s = await setup()
  const eve = await s.member('eve', false)
  const unused = s.cards.add(s.ann.id, card(), T)
  const used = s.cards.add(s.ann.id, card(), T)
  const waiting = s.cards.add(eve.id, card(), T)
  const id = await s.publish('hi', used.id)
  await s.service.submitPost(eve, 'hi', undefined, undefined, { url: PAGE, cardId: waiting.id })
  expect(s.cards.sweep(at(23))).toBe(0)
  expect(s.cards.sweep(at(25))).toBe(1)
  expect(s.cards.ofReader(unused.id, s.ann.id)).toBeUndefined()

  expect((await s.send('DELETE', `/posts/${id}`, s.ann.cookie)).status).toBeLessThan(300)
  expect(s.count('post_page_cards')).toBe(0)
  expect(s.repo.people.deleteHeld(eve.id, s.repo.people.listHeld(eve.id)[0]!.id)).toBe(true)
  expect(s.count('held_page_replies')).toBe(0)
  expect(s.cards.sweep(at(25))).toBe(2)
})

test('the hourly housekeeping sweeps the cards', async () => {
  const s = await setup()
  s.cards.add(s.ann.id, card(), at(-25))
  await sweepHousekeeping(s.repo, loadConfig({ RSC_TOKEN: 't', RSC_AUTH_SECRET: 's'.repeat(32) }), s.store, undefined, s.repo.pageCards)
  expect(s.count('page_cards')).toBe(0)
})

test('deleting the reader\'s account leaves no card and no link to one', async () => {
  const s = await setup()
  const eve = await s.member('eve', false)
  const ofAnn = s.cards.add(s.ann.id, card(), T)
  const ofEve = s.cards.add(eve.id, card(), T)
  await s.publish('hi', ofAnn.id)
  await s.service.submitPost(eve, 'hi', undefined, undefined, { url: PAGE, cardId: ofEve.id })
  expect(await s.service.deleteLocalAccount(s.ann.handle)).toEqual({ ok: true })
  expect(await s.service.deleteLocalAccount(eve.handle)).toEqual({ ok: true })
  expect(['page_cards', 'post_page_cards', 'held_page_replies', 'held_posts'].map(s.count)).toEqual([0, 0, 0, 0])
  expect(s.repo.raw.pragma('foreign_key_check')).toEqual([])
})

test('itemsAt finds an item by its permalink in another spelling, once, and not one from another host\'s feed', async () => {
  const s = await setup()
  const raw = s.repo.raw
  const lookupFn = async () => [{ address: '93.184.216.34' }]
  // Through the real fetch and reconciliation; gives the new item's id.
  const follow = async (feedUrl: string, link: string): Promise<string> => {
    const fetchFn = (async () => new Response(`<rss version="2.0"><channel><title>T</title><item><guid isPermaLink="false">${link}</guid><link>${link}</link><description>${link}</description></item></channel></rss>`)) as unknown as typeof fetch
    raw.prepare(
      `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`,
    ).run(feedUrl, feedUrl, T)
    expect(await createAcquisition({ db: s.db, lookupFn, fetchFn }).acquireSource(feedUrl, { kind: 'scheduled' }, undefined)).toMatchObject({ outcome: 'parsed' })
    const { runVerificationBatch } = createVerificationRunner({ db: s.db, store: s.store, lookupFn, fetchFn })
    const now = () => new Date().toISOString()
    await drainReconciliationAsync({ store: s.store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
    return (await s.items()).find((i) => i.permalink === link)!.id
  }
  const own = await follow('https://www.jane.example/feed.xml', 'http://www.jane.example/a')
  await follow('https://planet.example/feed.xml', 'https://jane.example/b')
  expect(itemsAt(raw, PAGE)).toEqual([own])
  expect(itemsAt(raw, 'https://jane.example/b')).toEqual([])
  raw.prepare(`INSERT INTO logical_identity_keys_v2 (kind, key, logical_item_id) VALUES ('permalink', ?, ?)`).run(PAGE, own)
  expect(itemsAt(raw, PAGE)).toEqual([own])
})

// RUNNING.md, "Going back".
test('back to version 32 and forward again keeps the cards', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const first = await createSqliteRepository(file)
  first.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('ann', 'local', 'ann', 'ann', ?)`).run(T)
  const { id } = first.pageCards.add('ann', card(), T)
  first.raw.pragma('user_version = 32')
  first.raw.close()
  const again = await createSqliteRepository(file)
  expect(again.raw.pragma('user_version', { simple: true })).toBe(33)
  expect(again.pageCards.ofReader(id, 'ann')).toEqual({ url: PAGE })
  again.raw.close()
})
