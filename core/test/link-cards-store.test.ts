import { test, expect, vi, afterEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository, MIGRATIONS } from '../src/storage/sqlite.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { convertToStructuralTombstone } from '../src/logical/threading.ts'
import { deleteSource } from '../src/logical/delete-source.ts'
import { trimSourceToCap } from '../src/logical/tombstones.ts'
import { linkCardOf, type CardJob, type Result } from '../src/link-cards/store.ts'
import type { LogicalItemDto } from '../src/logical/types.ts'
import { makeTestApp } from './approval-helper.ts'
import { purge } from './purge-helper.ts'

afterEach(() => { vi.restoreAllMocks() })

const DAY = 86_400_000
// Never twice the same time, as two reads of a feed never have.
let last = 0
const clock = () => new Date((last = Math.max(Date.now(), last + 1))).toISOString()
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const later = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString()
const inAnHour = () => ago(-3_600_000)
const PICTURE = 'https://jane.example/a.jpg'

const NEWS = 'https://news.example/feed.xml'
interface Entry { link?: string; title?: string; date?: string | null; text?: string; source?: string }
const item = ({ link = 'https://news.example/2026/12/ice', title = 'Ice on the canals', date = ago(3_600_000), text = 'The first skaters were out this morning.', source }: Entry = {}) =>
  `<item><title>${title}</title><link>${link}</link><guid isPermaLink="false">${link}</guid><description><![CDATA[<p>${text}</p>]]></description>${date ? `<pubDate>${new Date(date).toUTCString()}</pubDate>` : ''}${source ? `<source url="${source}">Ann</source>` : ''}</item>`
const rss = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>News</title><link>https://news.example/</link>${items.join('')}</channel></rss>`

async function setup() {
  const t = await makeTestApp()
  const { raw } = t.repo
  const cards = t.service.linkCards
  const cookie = await t.register('ann@x.test')
  const { user } = await t.me(cookie)
  const ann = (await t.repo.getUser(user.id))!
  t.repo.people.stampApproved(ann.id, clock())
  const pages: Record<string, string> = {}
  const net = { fetchFn: (async (u: string | URL | Request) => new Response(pages[String(u)] ?? '', { status: pages[String(u)] === undefined ? 404 : 200 })) as unknown as typeof fetch, lookupFn: async () => [{ address: '93.184.216.34' }] }

  const source = (url = NEWS, { governance = 'allowed', mode = 'single_publisher', approvedInstance = false } = {}) => {
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, ?, 'enabled', ?, 'admin_federation', ?)`).run(url, url, mode, governance, clock())
    if (approvedInstance) raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(url, clock(), clock())
    return url
  }
  const runner = createVerificationRunner({ db: t.db, store: t.store, ...net })
  // Fetches the feed and reconciles all it brought, as the scheduler does.
  const read = async (url: string, body: string, id = url) => {
    pages[url] = body
    const run = await createAcquisition({ db: t.db, ...net, now: clock }).acquireSource(id, { kind: 'scheduled' }, undefined)
    await drainReconciliationAsync({ store: t.store, now: clock, runVerificationBatch: ({ claim, now }) => runner.runVerificationBatch(claim, now) })
    return 'outcome' in run ? run.outcome : run
  }
  const write = (content: string, over: { replyToId?: string; replyPage?: { url: string; cardId: null }; now?: string } = {}) =>
    t.store.createLocalPost({ author: ann, content, replyToId: null, now: clock(), publicUrl: 'https://rsc.test', ...over }).id
  const edit = (postId: string, content: string) => t.store.editLocalPost({ postId, authorId: ann.id, content, now: clock() })
  const row = (id: string) => raw.prepare(`SELECT state, queued_at AS queuedAt, due_at AS dueAt, source_id AS sourceId, attempts, title FROM link_cards WHERE logical_item_id = ?`).get(id) as { state: string; queuedAt: string; dueAt: string; sourceId: string | null; attempts: number; title: string | null } | undefined
  const waiting = () => raw.prepare(`SELECT logical_item_id FROM link_cards WHERE state = 'waiting'`).pluck().all() as string[]
  const count = (table: string) => raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get()
  const remote = () => raw.prepare(`SELECT id FROM logical_items_v2 WHERE origin = 'remote'`).pluck().all() as string[]
  const project = (id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] })) as LogicalItemDto | undefined
  const card = (id: string) => project(id)?.linkCard
  const site = (v: 'on' | 'off') => t.repo.setSetting('link_cards', v)
  const job = (id: string): CardJob => {
    raw.prepare(`UPDATE link_cards SET due_at = '2000' WHERE logical_item_id = ?`).run(id)
    const found = cards.next('2001')
    if (!found || found.itemId !== id) throw new Error(`not next: ${id}`)
    return found
  }
  const show = (id: string, over: Partial<Result> = {}) => cards.finish(job(id), result(over))
  return { ...t, raw, cards, pages, ann, cookie, source, read, write, edit, row, waiting, count, remote, project, card, site, job, show }
}
const PAGE = 'https://jane.example/a'
const result = (over: Partial<Result> = {}): Result => ({ kind: 'link', asked: PAGE, url: PAGE, title: 'A title', summary: 'A summary', picture: PICTURE, whole: false, readAt: ago(0), ...over })

// ---- what waits ---------------------------------------------------------------

test('a post written here waits, due after thirty seconds', async () => {
  const s = await setup()
  const now = clock()
  const id = s.write(`look: ${PAGE}`, { now })
  expect(s.row(id)).toMatchObject({ state: 'waiting', queuedAt: now, dueAt: later(now, 30_000), attempts: 0 })
  expect(s.cards.next(later(now, 29_999))).toBeUndefined()
  expect(s.cards.next(later(now, 30_000))).toEqual({ itemId: id, queuedAt: now, attempts: 0, local: true, sourceId: null, authorId: s.ann.id })
})

test('a post that answers a web page does not wait, also after an edit; a reply to a post here does', async () => {
  const s = await setup()
  const answer = s.write('no', { replyPage: { url: PAGE, cardId: null } })
  s.edit(answer, 'no, see https://other.example/')
  expect(s.waiting()).toEqual([])
  const post = s.write('hello')
  const reply = s.write(`see ${PAGE}`, { replyToId: post })
  expect(s.waiting().sort()).toEqual([post, reply].sort())
})

test('a guest\'s post does not wait, also after an edit', async () => {
  const s = await setup()
  const cookie = await s.guest()
  const guest = (await s.repo.getUser((await s.me(cookie)).user.id))!
  const { id } = s.store.createLocalPost({ author: guest, content: 'hi', replyToId: null, now: clock(), publicUrl: 'https://rsc.test' })
  s.store.editLocalPost({ postId: id, authorId: guest.id, content: `look ${PAGE}`, now: clock() })
  expect(s.waiting()).toEqual([])
})

test('a post of a feed waits, with the feed whose copy is shown', async () => {
  const s = await setup()
  expect(await s.read(s.source(), rss(item()))).toBe('parsed')
  const [id] = s.remote()
  expect(s.waiting()).toEqual([id])
  expect(Date.parse(s.row(id)!.dueAt) - Date.parse(s.row(id)!.queuedAt)).toBe(30_000)
  expect(s.cards.next(inAnHour())).toMatchObject({ itemId: id, local: false, sourceId: NEWS, authorId: null })
})

test('a new feed: its posts of the last two days wait, not older ones nor those without a date', async () => {
  const s = await setup()
  const url = s.source()
  await s.read(url, rss(
    item({ link: 'https://news.example/today' }), item({ link: 'https://news.example/yesterday', date: ago(1.9 * DAY) }),
    item({ link: 'https://news.example/old', date: ago(3 * DAY) }), item({ link: 'https://news.example/undated', date: null }),
  ))
  expect(s.remote()).toHaveLength(4)
  expect(s.waiting().map((id) => s.project(id)!.permalink).sort()).toEqual(['https://news.example/today', 'https://news.example/yesterday'])
})

test('a post without a date waits once the feed was read before; an answer that brought nothing is no reading', async () => {
  const s = await setup()
  const url = s.source()
  s.raw.prepare(`INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, acquisition_committed_at, completed_at, outcome, counters_json) VALUES ('r', ?, 'scheduled', 'terminal', ?, ?, ?, 'redirect_conflict', '{}')`).run(url, clock(), clock(), clock())
  const first = item({ link: 'https://news.example/1', date: null })
  await s.read(url, rss(first))
  expect(s.waiting()).toEqual([])
  await s.read(url, rss(item({ link: 'https://news.example/2', date: null }), first))
  expect(s.waiting().map((id) => s.project(id)!.permalink)).toEqual(['https://news.example/2'])
})

test('a page followed for its own posts: entries without a date wait only from the second reading on', async () => {
  const s = await setup()
  const entry = (n: number, date = '') => `<div class="h-entry"><a class="u-url" href="https://jane.example/${n}">#</a><p class="e-content">note ${n}</p>${date && `<time class="dt-published" datetime="${date}">then</time>`}</div>`
  const page = (...entries: string[]) => `<html><body>${entries.join('')}</body></html>`
  const url = s.source('https://jane.example/')
  expect(await s.read(url, page(entry(1), entry(2), entry(3, ago(3_600_000))))).toBe('parsed')
  expect(s.remote()).toHaveLength(3)
  expect(s.waiting().map((id) => s.project(id)!.permalink)).toEqual(['https://jane.example/3'])
  await s.read(url, page(entry(4), entry(1), entry(2)))
  expect(s.waiting().map((id) => s.project(id)!.permalink).sort()).toEqual(['https://jane.example/3', 'https://jane.example/4'])
})

test('nothing waits while the site, the feed or its instance is off', async () => {
  const s = await setup()
  const instance = s.source('https://peer.example/users/rss.xml', { approvedInstance: true })
  const member = s.source('https://peer.example/users/bob/feed.xml')
  const url = s.source()
  await s.site('off')
  s.write(PAGE)
  await s.read(url, rss(item({ link: 'https://news.example/1' })))
  await s.site('on')
  s.cards.setFeed(url, false)
  await s.read(url, rss(item({ link: 'https://news.example/2' })))
  s.cards.setFeed(instance, false)
  await s.read(member, rss(item({ link: 'https://peer.example/post/1' })))
  expect(s.remote()).toHaveLength(3)
  expect(s.count('link_cards')).toBe(0)
  expect([s.cards.feedOn(instance), s.cards.feedOn(member), s.cards.ownSwitch(member)]).toEqual([false, false, true])
  s.cards.setFeed(instance, true)
  await s.read(member, rss(item({ link: 'https://peer.example/post/2' })))
  expect(s.waiting()).toHaveLength(1)
})

test('a post of a feed that waits for approval waits too, without a feed until it is approved', async () => {
  const s = await setup()
  const url = s.source(NEWS, { governance: 'quarantined' })
  await s.read(url, rss(item()))
  expect(s.waiting()).toEqual(s.remote())
  expect(s.cards.next(inAnHour())!.sourceId).toBeNull()
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'allowed'`).run()
  await s.read(url, rss(item({ text: 'Skating is over.' })))
  expect(s.cards.next(inAnHour())!.sourceId).toBe(url)
})

test('next: posts written here first, then the newest', async () => {
  const s = await setup()
  await s.read(s.source(), rss(item({ link: 'https://news.example/1', date: ago(7_200_000) }), item({ link: 'https://news.example/2', date: ago(60_000) })))
  const old = s.write('one', { now: ago(DAY) })
  const young = s.write('two', { now: ago(3_600_000) })
  const order: string[] = []
  for (let j = s.cards.next(inAnHour()); j; j = s.cards.next(inAnHour())) {
    order.push(j.local ? j.itemId : s.project(j.itemId)!.permalink!)
    expect(s.cards.finish(j, null)).toBe(true)
  }
  expect(order).toEqual([young, old, 'https://news.example/2', 'https://news.example/1'])
  expect(s.count('link_cards')).toBe(0)
})

test('putting off moves the time and counts an attempt only when asked', async () => {
  const s = await setup()
  const id = s.write(PAGE)
  const job = s.job(id)
  const until = inAnHour()
  s.cards.putOff(job, until, false)
  expect(s.row(id)).toMatchObject({ dueAt: until, attempts: 0 })
  s.cards.putOff(job, until, true)
  expect(s.cards.next(until)).toMatchObject({ itemId: id, attempts: 1 })
  s.edit(id, 'see https://other.example/')
  s.cards.putOff(job, until, true)
  expect(s.row(id)).toMatchObject({ attempts: 0 })
  expect(s.row(id)!.dueAt).not.toBe(until)
})

// ---- edits, removal, another copy -------------------------------------------

test('an edit that names another page takes the card away and queues again; any other edit keeps it', async () => {
  const s = await setup()
  const id = s.write(`look: ${PAGE}`)
  expect(s.show(id)).toBe(true)
  const shown = s.card(id)
  expect(shown).toMatchObject({ kind: 'link', url: PAGE, site: 'jane.example', title: 'A title', summary: 'A summary' })
  s.edit(id, `Look at **this**: ${PAGE} and https://rsc.test/about`)
  expect(s.card(id)).toEqual(shown)
  s.edit(id, 'look: https://other.example/b')
  expect(s.card(id)).toBeNull()
  expect(s.waiting()).toEqual([id])
})

test('a result is written only for the job that still waits', async () => {
  const s = await setup()
  const id = s.write(`look: ${PAGE}`)
  const before = s.job(id)
  s.edit(id, 'look: https://other.example/b')
  expect(s.cards.finish(before, result())).toBe(false)
  expect(s.cards.finish(before, null)).toBe(false)
  expect(s.waiting()).toEqual([id])
  const now = s.job(id)
  expect(s.cards.finish(now, result())).toBe(true)
  expect(s.cards.finish(now, result({ title: 'again' }))).toBe(false)
  expect(s.card(id)!.title).toBe('A title')
  const gone = s.write(PAGE)
  const job = s.job(gone)
  s.store.deleteLocalPost({ postId: gone, actor: { kind: 'author' }, now: clock() })
  expect(s.cards.finish(job, result())).toBe(false)
})

test('queued twice at the same moment, the first job is still told apart', async () => {
  const s = await setup()
  const now = clock()
  const id = s.write('look: https://a.example/', { now })
  const first = s.job(id)
  s.store.editLocalPost({ postId: id, authorId: s.ann.id, content: PAGE, now })
  expect(s.cards.finish(first, result())).toBe(false)
})

test('a removed card stays away: not after an edit, not after another copy, not with a running job', async () => {
  const s = await setup()
  const id = s.write(PAGE)
  s.show(id)
  const again = s.write(PAGE)
  const job = s.job(again)
  expect([s.cards.remove(id), s.cards.remove(again), s.cards.remove('nobody')]).toEqual([true, true, false])
  expect(s.cards.finish(job, result())).toBe(false)
  s.edit(id, 'see https://other.example/')
  await s.site('off')
  s.edit(id, 'see https://third.example/')
  await s.site('on')
  s.edit(id, PAGE)
  expect(s.card(id)).toBeNull()
  expect(s.waiting()).toEqual([])
  expect(s.row(id)).toMatchObject({ state: 'removed', title: null })
  expect(s.raw.prepare(`SELECT picture, has_picture, summary, url FROM link_cards WHERE logical_item_id = ?`).get(id)).toEqual({ picture: null, has_picture: 0, summary: null, url: null })

  await s.read(s.source('https://planet.example/feed.xml'), rss(item()))
  const [post] = s.remote()
  s.cards.remove(post)
  await s.read('https://planet.example/feed.xml', rss(item({ text: 'changed' })))
  expect(s.row(post)!.state).toBe('removed')
})

test('edited while the site is off, the card of the old text does not come back', async () => {
  const s = await setup()
  const [changed, kept] = [s.write(PAGE), s.write(PAGE)]
  s.show(changed)
  s.show(kept)
  await s.site('off')
  expect([s.card(changed), s.card(kept)]).toEqual([null, null])
  s.edit(changed, 'see https://other.example/')
  s.edit(kept, `${PAGE} indeed`)
  await s.site('on')
  expect(s.card(changed)).toBeNull()
  expect(s.card(kept)).toMatchObject({ url: PAGE })
})

const FIREHOSE = 'https://peer.example/users/rss.xml'
const BOB = 'https://peer.example/users/bob/feed.xml'

test.each(['reconciliation', 'verification'])('the author\'s own feed takes over by %s: the card of the other copy goes and the post waits again', async (by) => {
  const s = await setup()
  s.source(FIREHOSE, { mode: 'aggregate', approvedInstance: true })
  const post = { link: 'https://peer.example/post/1' }
  // The author's feed is not to be had yet: the first check of it fails.
  await s.read(FIREHOSE, rss(item({ ...post, source: BOB })))
  const [id] = s.remote()
  s.show(id)
  expect(s.card(id)).not.toBeNull()
  const queuedAt = s.row(id)!.queuedAt

  if (by === 'reconciliation') await s.read(s.source(BOB), rss(item(post)))
  else {
    const net = { lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(rss(item(post)))) as unknown as typeof fetch }
    s.raw.prepare(`UPDATE reconciliation_jobs_v2 SET next_attempt_at = '2000' WHERE kind = 'verification'`).run()
    const runner = createVerificationRunner({ db: s.db, store: s.store, ...net })
    await drainReconciliationAsync({ store: s.store, now: clock, runVerificationBatch: ({ claim, now }) => runner.runVerificationBatch(claim, now) })
  }
  expect(s.remote()).toEqual([id])
  expect(s.card(id)).toBeNull()
  expect(s.row(id)).toMatchObject({ state: 'waiting' })
  expect(s.row(id)!.queuedAt > queuedAt).toBe(true)
  const job = s.job(id)
  expect(s.raw.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(job.sourceId)).toBe(BOB)

  // The author's feed counts as its instance's.
  s.cards.finish(job, result({ kind: 'own' }))
  expect(s.card(id)).toMatchObject({ kind: 'own' })
  s.cards.setFeed(FIREHOSE, false)
  expect(s.card(id)).toBeNull()
  s.cards.setFeed(FIREHOSE, true)
  expect(s.card(id)).toMatchObject({ kind: 'own' })
})

test('an edited feed post keeps its card', async () => {
  const s = await setup()
  const url = s.source()
  await s.read(url, rss(item()))
  const [id] = s.remote()
  s.show(id)
  await s.read(url, rss(item({ text: 'The ice has melted.' })))
  expect(s.project(id)!.content).toContain('melted')
  expect(s.card(id)).not.toBeNull()
})

test('the card of a copy that is not shown any more is not shown either', async () => {
  const s = await setup()
  s.source(FIREHOSE, { mode: 'aggregate' })
  s.source(BOB)
  const post = { link: 'https://peer.example/post/1' }
  await s.read(FIREHOSE, rss(item(post)))
  await s.read(BOB, rss(item(post)))
  const [id] = s.remote()
  s.show(id)
  expect(s.card(id)).not.toBeNull()
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE id = ?`).run(BOB)
  expect(s.project(id)).toBeDefined()
  expect(s.card(id)).toBeNull()
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'allowed' WHERE id = ?`).run(BOB)
  expect(s.card(id)).not.toBeNull()
})

// ---- shown --------------------------------------------------------------------

test('the item carries its card; not while it waits, the site is off or the feed is off', async () => {
  const s = await setup()
  const url = s.source()
  await s.read(url, rss(item()))
  const [id] = s.remote()
  expect(s.card(id)).toBeNull()
  s.show(id, { kind: 'own', url: 'https://www.news.example/ice', title: null, whole: true })
  const card = { kind: 'own', url: 'https://www.news.example/ice', site: 'news.example', title: null, summary: 'A summary', picture: PICTURE, whole: true, does: null }
  expect(s.card(id)).toEqual(card)
  const { timeline } = (await (await s.send('GET', '/timeline')).json()) as { timeline: LogicalItemDto[] }
  expect(timeline.map((i) => i.linkCard)).toEqual([card])
  await s.site('off')
  expect(s.card(id)).toBeNull()
  await s.site('on')
  s.cards.setFeed(url, false)
  expect(s.card(id)).toBeNull()
  s.cards.setFeed(url, true)
  expect(s.card(id)).toEqual(card)
})

test('a card without a title, a summary and a picture is not shown; a picture is enough', async () => {
  const s = await setup()
  const [bare, pictured] = [s.write(PAGE), s.write(PAGE)]
  s.show(bare, { title: null, summary: null, picture: null })
  s.show(pictured, { title: null, summary: null })
  expect(s.card(bare)).toBeNull()
  expect(s.card(pictured)).toMatchObject({ title: null, summary: null, picture: PICTURE })
})

test('neither a waiting job nor a written card adds a journal entry', async () => {
  const s = await setup()
  const id = s.write(PAGE)
  await s.read(s.source(), rss(item()))
  const [post] = s.remote()
  const entries = () => s.raw.prepare(`SELECT count(*) FROM logical_journal_v2`).pluck().get()
  const before = entries()
  for (const one of [id, post]) expect(s.show(one)).toBe(true)
  s.cards.remove(id)
  expect(entries()).toEqual(before)
})

test('recent: the newest whole card of the same kind and address within a day, also from a post that waits again', async () => {
  const s = await setup()
  const [a, b] = [s.write(PAGE), s.write(PAGE)]
  s.show(a, { readAt: ago(DAY / 2), title: 'older' })
  const c = s.write(PAGE)
  s.show(b, { readAt: ago(1000), title: 'newer', whole: true })
  s.show(c, { readAt: ago(500), title: 'without a summary', summary: null })
  const now = ago(0)
  expect(s.cards.recent('link', PAGE, now)).toEqual({ asked: PAGE, url: PAGE, title: 'newer', summary: 'A summary', picture: PICTURE, whole: true, does: null, readAt: expect.any(String) })
  s.cards.remove(b)
  s.edit(a, 'see https://other.example/')
  expect(s.cards.recent('link', PAGE, now)).toMatchObject({ title: 'older', picture: PICTURE, whole: false })
  expect(s.cards.recent('own', PAGE, now)).toBeUndefined()
  expect(s.cards.recent('link', PAGE, later(now, DAY))).toBeUndefined()
})

test('what a member chose for themselves', async () => {
  const s = await setup()
  expect(s.cards.shownTo(s.ann.id)).toBe(true)
  for (const on of [false, false, true, true]) {
    s.cards.setShownTo(s.ann.id, on)
    expect(s.cards.shownTo(s.ann.id)).toBe(on)
  }
})

// ---- what goes ------------------------------------------------------------------

test('a deleted post and a deleted account leave no row', async () => {
  const s = await setup()
  const [a, b] = [s.write(PAGE), s.write(PAGE)]
  s.show(a)
  s.cards.setShownTo(s.ann.id, false)
  s.store.deleteLocalPost({ postId: a, actor: { kind: 'author' }, now: clock() })
  expect(s.row(a)).toBeUndefined()
  expect(s.row(b)).toBeDefined()
  expect(await s.service.deleteLocalAccount(s.ann.handle)).toEqual({ ok: true })
  expect([s.count('link_cards'), s.count('link_cards_hidden')]).toEqual([0, 0])
})

test.each(['purged', 'deleted', 'trimmed'] as const)('a feed is %s: no row is left, neither of the post that goes nor of the one that a reply keeps', async (how) => {
  const s = await setup()
  const url = s.source()
  await s.read(url, rss(item({ link: 'https://news.example/1' }), item({ link: 'https://news.example/2' })))
  const [kept, gone] = s.remote()
  s.write('indeed', { replyToId: kept })
  s.show(kept)
  s.cards.setFeed(url, false)
  const now = clock()
  if (how === 'purged') purge(s.raw, url)
  else if (how === 'deleted') s.db.write((tx) => deleteSource(tx, { sourceId: url, block: false, actorId: 'boss', now }))
  else s.db.write((tx) => trimSourceToCap(tx, { sourceId: url, maxCount: 0, maxAgeDays: 1, now: later(now, 3 * DAY) }))
  expect(s.raw.prepare(`SELECT id, structural_tombstone AS t FROM logical_items_v2 WHERE origin = 'remote'`).all()).toEqual([{ id: kept, t: 1 }])
  expect([s.row(kept), s.row(gone)]).toEqual([undefined, undefined])
  expect(s.count('link_cards_off')).toBe(how === 'trimmed' ? 1 : 0)
  expect(s.raw.pragma('foreign_key_check')).toEqual([])
})

test('a structural tombstone has no row', async () => {
  const s = await setup()
  await s.read(s.source(), rss(item()))
  const [id] = s.remote()
  s.db.write((tx) => convertToStructuralTombstone(tx, id))
  expect(s.count('link_cards')).toBe(0)
})

test('a post that is hidden, or whose feed is blocked, keeps its card for when it is back', async () => {
  const s = await setup()
  await s.read(s.source(), rss(item()))
  const [id] = s.remote()
  s.show(id)
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ?`).run(clock())
  expect(s.project(id)).toBeUndefined()
  expect(s.card(id)).toBeUndefined()
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = NULL`).run()
  expect(s.card(id)).toMatchObject({ url: PAGE })
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked'`).run()
  expect(s.project(id)).toBeUndefined()
  expect(s.card(id)).toBeUndefined()
  s.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'allowed'`).run()
  expect(s.card(id)).toMatchObject({ url: PAGE })
})

// ---- never at the cost of a post ------------------------------------------------

test('when the card cannot be queued, the posts are there all the same', async () => {
  const s = await setup()
  const id = s.write('hello')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON link_cards BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  const post = s.write(`look: ${PAGE}`)
  s.edit(id, `look: ${PAGE}`)
  s.source(FIREHOSE, { mode: 'aggregate' })
  await s.read(FIREHOSE, rss(item({ link: 'https://peer.example/post/1' })))
  await s.read(s.source(BOB), rss(item({ link: 'https://peer.example/post/1' })))
  expect(s.project(post)!.content).toContain(PAGE)
  expect(s.project(id)!.content).toContain(PAGE)
  expect(s.remote().map((r) => s.project(r)?.permalink)).toEqual(['https://peer.example/post/1'])
  expect(s.raw.prepare(`SELECT DISTINCT status FROM reconciliation_jobs_v2 WHERE kind = 'observation'`).pluck().all()).toEqual(['reconciled'])
  expect(log.mock.calls.length).toBeGreaterThanOrEqual(4)
})

// ---- cost, going back ---------------------------------------------------------------

test('a timeline of 50 posts finds each card by its key', async () => {
  const s = await setup()
  for (let i = 0; i < 50; i++) s.show(s.write(`${PAGE} ${i}`))
  const prepare = vi.spyOn(s.raw, 'prepare')
  const { timeline } = s.store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: { localAccountId: null, activeSourceIds: [] } }))
  const asked = prepare.mock.calls.map(([sql]) => sql).filter((sql) => /\blink_cards\b/.test(sql.replace(`'link_cards'`, '')))
  prepare.mockRestore()
  expect(timeline.filter((i) => i.linkCard)).toHaveLength(50)
  expect(asked).toHaveLength(50)
  const [sql] = new Set(asked)
  expect(new Set(asked).size).toBe(1)
  expect(s.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('x', null).map((r) => (r as { detail: string }).detail).filter((d) => d.startsWith('SEARCH') || d.startsWith('SCAN'))).toEqual([expect.stringMatching(/^SEARCH link_cards USING INDEX sqlite_autoindex_link_cards_1/), expect.stringMatching(/^SEARCH a USING INDEX/)])
})

// RUNNING.md, "Going back".
test('back to version 33 and forward again: the cards are read again, the switches stay', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const first = await createSqliteRepository(file)
  const now = clock()
  first.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('ann', 'local', 'ann', 'ann', ?)`).run(now)
  first.raw.prepare(`INSERT INTO logical_items_v2 (id, origin, timeline_sort_at, parent_state, created_at) VALUES ('i', 'remote', ?, 'none', ?)`).run(ago(8 * DAY), now)
  first.raw.prepare(`INSERT INTO link_cards (logical_item_id, state, queued_at, due_at) VALUES ('i', 'waiting', ?, ?)`).run(now, now)
  first.linkCards.setShownTo('ann', false)
  expect(first.linkCards.finish(first.linkCards.next(now)!, result())).toBe(true)
  first.raw.pragma('user_version = 33')
  first.raw.close()
  const again = await createSqliteRepository(file)
  expect(again.raw.pragma('user_version', { simple: true })).toBe(39)
  expect(again.linkCards.next(later(clock(), DAY))?.itemId).toBe('i')
  expect(again.linkCards.shownTo('ann')).toBe(false)
  again.raw.close()
})

test('a verified post is no reading of the author\'s feed: its first poll brings the past without dates, and none of it waits', async () => {
  const s = await setup()
  s.source(FIREHOSE, { mode: 'aggregate', approvedInstance: true })
  const post = { link: 'https://peer.example/post/1' }
  const past = Array.from({ length: 5 }, (_, i) => item({ link: `https://peer.example/post/old-${i}`, date: null }))
  s.pages[BOB] = rss(item(post), ...past)
  await s.read(FIREHOSE, rss(item({ ...post, source: BOB })))
  const [id] = s.remote()
  const bob = s.raw.prepare(`SELECT id FROM remote_sources_v2 WHERE canonical_url = ?`).pluck().get(BOB) as string
  expect(s.job(id).sourceId).toBe(bob) // verified
  await s.read(BOB, s.pages[BOB], bob)
  expect(s.remote()).toHaveLength(6)
  expect(s.waiting()).toEqual([id])
  await s.read(BOB, rss(item({ link: 'https://peer.example/post/new', date: null }), item(post), ...past), bob)
  expect(s.waiting()).toHaveLength(2)
})

test('an answer "not modified" shows that a feed was read before, also when the log of that reading is gone', async () => {
  const s = await setup()
  const url = s.source()
  const run = (outcome: string) => s.raw.prepare(`INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, acquisition_committed_at, completed_at, outcome, counters_json) VALUES (?, ?, 'scheduled', 'terminal', ?, ?, ?, ?, '{}')`).run(outcome, url, clock(), clock(), clock(), outcome)
  run('not_modified')
  await s.read(url, rss(item({ date: null })))
  expect(s.waiting()).toHaveLength(1)
})

test('two approved feeds on one host: the switch of either counts, for the author feeds and not for each other\'s host', async () => {
  const s = await setup()
  const older = s.source(FIREHOSE, { approvedInstance: true })
  const newer = s.source('https://peer.example/blog.xml', { approvedInstance: true })
  const [bob, elsewhere] = [s.source(BOB), s.source('https://peer.example.org/feed.xml')]
  for (const one of [older, newer]) {
    s.cards.setFeed(one, false)
    expect([s.cards.feedOn(one), s.cards.feedOn(bob), s.cards.feedOn(elsewhere)]).toEqual([false, false, true])
    s.cards.setFeed(one, true)
    expect(s.cards.feedOn(bob)).toBe(true)
  }
  s.cards.setFeed(bob, false) // no instance: only itself
  expect([s.cards.feedOn(bob), s.cards.feedOn(older), s.cards.feedOn(newer)]).toEqual([false, true, true])
})

test('an unrelated feed that is off changes nothing, and no card looks through the feeds of its host', async () => {
  const s = await setup()
  s.source(FIREHOSE, { mode: 'aggregate', approvedInstance: true })
  s.source(BOB)
  const add = s.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'origin_verification', ?)`)
  s.raw.transaction(() => { for (let i = 0; i < 100; i++) add.run(`m${i}`, `https://peer.example/users/m${i}/feed.xml`, clock()) })()
  await s.read(BOB, rss(item({ link: 'https://peer.example/post/1' })))
  const [id] = s.remote()
  s.show(id)
  s.cards.setFeed(s.source(), false)
  expect(s.card(id)).not.toBeNull()
  const prepare = vi.spyOn(s.raw, 'prepare')
  s.db.read((tx) => linkCardOf(tx, id, BOB))
  const asked = prepare.mock.calls.map(([sql]) => sql)
  prepare.mockRestore()
  const plans = asked.flatMap((sql) => s.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split('?').length - 1).fill('x')) as { detail: string }[]).map((p) => p.detail)
  expect(plans.filter((p) => /canonical_url>|SCAN (?!o\b|link_cards_off)/.test(p))).toEqual([])
})

test('after a time back at version 33: no card of a post deleted or edited then; what was removed stays removed', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const first = await createSqliteRepository(file)
  // Older than the week whose posts version 37 queues.
  const T = '2026-11-30T10:00:00.000Z', before = '2026-11-30T09:00:00.000Z', after = '2026-11-30T11:00:00.000Z'
  const { raw } = first
  raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at) VALUES ('ann', 'local', 'ann', 'ann', ?)`).run(T)
  const add = (id: string, o: { origin?: string; post?: boolean; edited?: string | null; state?: string }) => {
    raw.prepare(`INSERT INTO logical_items_v2 (id, origin, timeline_sort_at, parent_state, created_at) VALUES (?, ?, ?, 'none', ?)`).run(id, o.origin ?? 'local', T, T)
    if (o.post !== false) raw.prepare(`INSERT INTO posts (id, author_id, source, guid, content, published_at, created_at, edited_at) VALUES (?, 'ann', 'local', ?, 'x', ?, ?, ?)`).run(id, id, T, T, o.edited ?? null)
    raw.prepare(`INSERT INTO link_cards (logical_item_id, state, queued_at, due_at) VALUES (?, ?, ?, ?)`).run(id, o.state ?? 'shown', T, T)
  }
  add('kept', {})
  add('edited-before', { edited: before })
  add('edited-as-queued', { edited: T })
  add('edited-after', { edited: after })
  add('edited-removed', { edited: after, state: 'removed' })
  add('deleted', { post: false })
  add('deleted-removed', { post: false, state: 'removed' })
  add('remote', { origin: 'remote', post: false })
  raw.pragma('user_version = 33')
  raw.close()
  const again = await createSqliteRepository(file)
  expect(again.raw.prepare(`SELECT logical_item_id FROM link_cards ORDER BY 1`).pluck().all()).toEqual(['edited-as-queued', 'edited-before', 'edited-removed', 'kept', 'remote'])
  again.raw.close()
})

// ---- version 37: the picture is an address -------------------------------------

async function upgraded() {
  const s = await setup()
  for (const statement of MIGRATIONS[35]) s.raw.exec(statement) // its table is there only before the first run
  const upgrade = () => { for (const statement of MIGRATIONS[36]) s.raw.exec(statement) }
  // As version 36 stored a card: with the picture itself.
  const stored = (id: string) => { s.show(id); s.raw.prepare(`UPDATE link_cards SET picture = ?, has_picture = 1 WHERE logical_item_id = ?`).run(Buffer.from('jpeg'), id) }
  const without = (id: string) => { s.raw.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(id); return id }
  return { ...s, upgrade, stored, without }
}

test('version 37 deletes stored pictures and has their cards read again, with the posts of the last week', async () => {
  const s = await upgraded()
  const [shown, removed, bare] = [s.write(PAGE), s.write(PAGE), s.without(s.write(PAGE))]
  s.stored(shown)
  s.stored(removed)
  s.cards.remove(removed)
  const [week, old] = [s.without(s.write(PAGE, { now: ago(6.9 * DAY) })), s.without(s.write(PAGE, { now: ago(7.1 * DAY) }))]
  await s.read(s.source(), rss(item({ link: 'https://news.example/1' }), item({ link: 'https://news.example/2' }), item({ link: 'https://news.example/3', date: ago(8 * DAY) })))
  const at = (n: number) => s.remote().find((id) => s.project(id)?.permalink === `https://news.example/${n}`)!
  const [fresh, hidden, past] = [s.without(at(1)), s.without(at(2)), at(3)]
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = ? WHERE id = ?`).run(clock(), hidden)
  const guest = (await s.repo.getUser((await s.me(await s.guest())).user.id))!
  const byGuest = s.store.createLocalPost({ author: guest, content: PAGE, replyToId: null, now: clock(), publicUrl: 'https://rsc.test' }).id

  s.upgrade()
  expect(s.waiting().sort()).toEqual([shown, bare, week, fresh].sort())
  expect(s.cards.next(inAnHour())).toMatchObject({ attempts: 0, local: true })
  expect([old, hidden, past, byGuest].map(s.row)).toEqual(Array(4).fill(undefined))
  expect(s.row(removed)!.state).toBe('removed')
  expect(s.raw.prepare(`SELECT count(*) FROM link_cards WHERE typeof(picture) = 'blob' OR has_picture <> 0`).pluck().get()).toBe(0)
  expect(s.raw.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'link_card_words'`).get()).toBeUndefined()
})

test('version 37 a second time: what was read since stays, and what was removed', async () => {
  const s = await upgraded()
  const [shown, removed] = [s.write(PAGE), s.write(PAGE)]
  s.stored(shown)
  s.upgrade()
  s.show(shown)
  s.cards.remove(removed)
  const before = s.raw.prepare(`SELECT * FROM link_cards ORDER BY 1`).all()
  s.upgrade()
  expect(s.raw.prepare(`SELECT * FROM link_cards ORDER BY 1`).all()).toEqual(before)
})

test('version 37 a second time: a card read since that has no picture stays', async () => {
  const s = await upgraded()
  const id = s.write(PAGE)
  s.upgrade()
  s.show(id, { picture: null })
  s.upgrade()
  expect(s.row(id)!.state).toBe('shown')
})

test('version 37: a stored picture of an older post has its card read again too', async () => {
  const s = await upgraded()
  const id = s.write(PAGE, { now: ago(8 * DAY) })
  s.stored(id)
  s.upgrade()
  expect(s.row(id)!.state).toBe('waiting')
})
