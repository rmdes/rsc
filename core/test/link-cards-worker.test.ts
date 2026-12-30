import { randomUUID } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { readPageCard } from '../src/domain/read-page.ts'
import type { CardJob, LinkCardStore, Result } from '../src/link-cards/store.ts'
import { createLinkCardWorker } from '../src/link-cards/worker.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { makeTestApp, PUB } from './approval-helper.ts'
import { dto } from './dto-helper.ts'

// The parser belongs in the page thread: nothing here may load it.
vi.mock('microformats-parser', () => { throw new Error('microformats-parser loaded in the main thread') })
afterEach(() => { vi.restoreAllMocks() })

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const NEWS = 'https://news.example/feed.xml', ICE = 'https://news.example/2026/12/ice'
const FERNS = 'https://garden.example/ferns'

// A news page as such sites write them, and a plain one.
const article = `<!doctype html><html lang="en"><head><title>Ice on the canals | News</title><meta name="description" content="Short.">
  <meta property="og:site_name" content="News"><meta property="og:title" content="Ice on the canals"><meta property="og:image" content="/img/ice.jpg">
  <meta property="og:description" content="Skaters came early, and the city kept the locks shut until noon."></head><body><h1>Ice on the canals</h1></body></html>`
const plain = '<!doctype html><title>On ferns</title><meta name="description" content="They grow in the shade."><p>Ferns.</p>'
const bare = '<!doctype html><p>Nothing to say about itself.</p>'
const OEMBED = '<title>Watch</title><link rel="alternate" type="application/json+oembed" href="https://video.example/oembed?u=1">'

type Answer = string | PageAnswer | (() => PageAnswer | Promise<PageAnswer>)
interface Entry { link: string; title?: string; text?: string }

async function setup() {
  const t = await makeTestApp()
  const { raw } = t.repo
  const cards = t.service.linkCards
  const time = { at: Date.parse('2026-12-30T10:00:00.000Z') }
  const now = () => new Date(time.at)
  const iso = () => now().toISOString()
  const web: Record<string, Answer> = {} // a string is the HTML at that very address
  const answer = async (url: string): Promise<PageAnswer> => {
    const a = web[url] ?? { kind: 'gone' }
    const got = typeof a === 'function' ? await a() : a
    return typeof got === 'string' ? { kind: 'page', html: got, url } : got
  }
  const fetchPage = vi.fn(answer), fetchJson = vi.fn(answer)
  const itemOf = vi.fn((id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] })))
  const readCard = vi.fn(readPageCard)
  const make = () => createLinkCardWorker({ store: cards, publicUrl: PUB, itemOf, fetchPage, fetchJson, readCard, now })
  const w = make()

  const person = async (name: string) => {
    const { user } = await t.me(await t.register(`${name}@x.test`))
    t.repo.people.stampApproved(user.id, iso())
    return (await t.repo.getUser(user.id))!
  }
  const ann = await person('ann')
  const write = (content: string, author = ann) => t.store.createLocalPost({ author, content, replyToId: null, now: iso(), publicUrl: PUB }).id
  const edit = (postId: string, content: string) => t.store.editLocalPost({ postId, authorId: ann.id, content, now: iso() })

  const source = (url: string, governance = 'allowed') => {
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', ?, 'admin_federation', ?)`).run(url, url, governance, iso())
  }
  const settle = () => drainReconciliation({ store: t.store, now: iso })
  // A feed is read and reconciled as the scheduler does. The first entry is the newest.
  const read = async (url: string, ...entries: Entry[]) => {
    if (!raw.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(url)) source(url)
    time.at += MIN
    const items = entries.map(({ link, title, text = 'Read on.' }, i) =>
      `<item>${title === undefined ? '' : `<title>${title}</title>`}<link>${link}</link><guid isPermaLink="false">${link}</guid><description><![CDATA[${text}]]></description><pubDate>${new Date(time.at - (i + 1) * 1000).toUTCString()}</pubDate></item>`)
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>${new URL(url).host}</title><link>${new URL('/', url)}</link>${items.join('')}</channel></rss>`
    const run = await createAcquisition({ db: t.db, now: iso, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml)) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
    if (!('outcome' in run) || run.outcome !== 'parsed') throw new Error(`feed not read: ${JSON.stringify(run)}`)
    await settle()
    return entries.map(({ link }) => raw.prepare(`SELECT ik.logical_item_id FROM logical_identity_keys_v2 ik WHERE ik.kind LIKE 'permalink%' AND ik.key = ?`).pluck().get(link) as string)
  }
  const news = async (over: Partial<Entry> = {}) => (await read(NEWS, { link: ICE, title: 'Ice on the canals', text: '<p>The first skaters were out.</p>', ...over }))[0]

  const row = (id: string) => raw.prepare(`SELECT state, due_at AS dueAt, attempts FROM link_cards WHERE logical_item_id = ?`).get(id) as { state: string; dueAt: string; attempts: number } | undefined
  const card = (id: string) => itemOf(id)?.linkCard
  const after = (ms: number) => { time.at += ms; return w.runDue() }
  const asked = () => fetchPage.mock.calls.splice(0).map(([url]) => url)
  const site = (v: 'on' | 'off') => t.repo.setSetting('link_cards', v)
  return { ...t, raw, cards, time, web, fetchPage, fetchJson, itemOf, readCard, make, w, person, ann, write, edit, source, settle, read, news, row, card, after, asked, site }
}
type S = Awaited<ReturnType<typeof setup>>

// Holds the answer for an address until told, and says when it was asked.
function held(s: S, url: string) {
  let release!: (a: PageAnswer) => void, begun!: () => void
  const started = new Promise<void>((r) => { begun = r })
  const gate = new Promise<PageAnswer>((r) => { release = r })
  s.web[url] = () => { begun(); return gate }
  return { started, release: (html = plain) => release({ kind: 'page', html, url }) }
}

// ---- cards ---------------------------------------------------------------------

test('a news item gets the card of its own page, a note that of its link', async () => {
  const s = await setup()
  s.web[ICE] = article
  s.web[FERNS] = plain
  const item = await s.news()
  expect(await s.after(29_000)).toBe(0) // due after thirty seconds
  const [note] = await s.read('https://jane.example/feed.xml', { link: 'https://jane.example/1', text: `Reading <a href="${FERNS}">this</a>.` })
  expect(await s.after(MIN)).toBe(2)
  expect(s.card(item)).toEqual({ kind: 'own', url: ICE, site: 'news.example', title: null, summary: 'Skaters came early, and the city kept the locks shut until noon.', picture: 'https://news.example/img/ice.jpg', whole: false, does: null })
  expect(s.card(note)).toEqual({ kind: 'link', url: FERNS, site: 'garden.example', title: 'On ferns', summary: 'They grow in the shade.', picture: null, whole: false, does: null })
  expect(await s.after(DAY)).toBe(0)
})

test('the card names the address that answered', async () => {
  const s = await setup()
  s.web['https://short.example/x'] = { kind: 'page', html: plain, url: `${FERNS}#top` }
  const id = s.write('https://short.example/x')
  await s.after(MIN)
  expect(s.card(id)).toMatchObject({ url: FERNS, site: 'garden.example' })
})

test('the same page for another post is not asked again within a day, for a post of the other kind it is', async () => {
  const s = await setup()
  s.web[ICE] = article
  const first = s.write(`look: ${ICE}`)
  await s.after(MIN)
  const second = s.write(`and here: ${ICE}#more`)
  await s.after(MIN)
  expect(s.asked()).toEqual([ICE])
  expect(s.card(second)).toEqual(s.card(first))
  const own = await s.news()
  await s.after(MIN)
  expect(s.asked()).toEqual([ICE])
  expect(s.card(own)).toMatchObject({ kind: 'own', title: null })
  // A copy is as old as what it was copied from.
  s.write(ICE)
  await s.after(DAY - 2 * MIN)
  expect(s.asked()).toEqual([ICE])
})

const shared = (tags: string) => `<title>Ferns</title><meta property="og:image" content="http://img.example/fern.jpg?a=1&amp;b=2">${tags}`

test.each([
  ['a square picture', '<meta property="og:image:width" content="400"><meta property="og:image:height" content="400">', true],
  ['a small card for twitter', '<meta name="twitter:card" content="summary">', true],
  ['a wide picture', '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">', false],
])('the card names the address of the picture, over https: %s', async (_n, tags, whole) => {
  const s = await setup()
  s.web[FERNS] = shared(tags)
  const ids = [s.write(FERNS), s.write(`see ${FERNS}`)] // the second is a copy of the first
  await s.after(MIN)
  for (const id of ids) expect(s.card(id)).toEqual({ kind: 'link', url: FERNS, site: 'garden.example', title: 'Ferns', summary: null, picture: 'https://img.example/fern.jpg?a=1&b=2', whole, does: null })
  expect(s.asked()).toContain(FERNS)
})

test('og:image goes before the picture of the entry on the page, which stands in without one', async () => {
  const s = await setup()
  const entry = `<article class="h-entry"><h1 class="p-name">Ferns</h1><img class="u-featured" src="/big.jpg"><div class="e-content">They like shade.</div></article>`
  s.web[FERNS] = `<meta property="og:image" content="/og.jpg">${entry}`
  s.web['https://garden.example/moss'] = entry
  const ids = [s.write(FERNS), s.write('https://garden.example/moss')]
  await s.after(MIN)
  expect(ids.map((id) => s.card(id)?.picture)).toEqual(['https://garden.example/og.jpg', 'https://garden.example/big.jpg'])
})

test('a news item with a long text gets a card, one that shows a picture itself does not', async () => {
  const s = await setup()
  s.web[ICE] = article
  s.web[`${ICE}2`] = article
  const [long, pictured] = await s.read(NEWS, { link: ICE, title: 'Ice', text: `<p>${'The first skaters were out. '.repeat(200)}</p>` }, { link: `${ICE}2`, title: 'Ice', text: '<img src="https://news.example/a.jpg">' })
  await s.after(MIN)
  expect(s.asked()).toEqual([ICE])
  expect(s.card(long)).toMatchObject({ kind: 'own', picture: 'https://news.example/img/ice.jpg' })
  expect(s.card(pictured)).toBeNull()
})

test('oEmbed is asked only when the page gives no title or no picture', async () => {
  const s = await setup()
  s.web['https://video.example/1'] = OEMBED
  s.web['https://video.example/2'] = `${OEMBED}<meta property="og:image" content="/2.jpg">`
  s.web['https://video.example/3'] = OEMBED
  s.web['https://video.example/oembed?u=1'] = JSON.stringify({ title: 'Ferns in the wind', thumbnail_url: 'https://video.example/t.jpg', html: '<script>' })
  const one = s.write('https://video.example/1')
  await s.after(MIN)
  expect(s.fetchJson.mock.calls).toEqual([['https://video.example/oembed?u=1']])
  expect(s.card(one)).toMatchObject({ title: 'Watch', picture: 'https://video.example/t.jpg' })
  s.write('https://video.example/2')
  await s.after(MIN)
  expect(s.fetchJson).toHaveBeenCalledTimes(1)
  s.web['https://video.example/oembed?u=1'] = '{ not json'
  const three = s.write('https://video.example/3')
  await s.after(MIN)
  expect(s.card(three)).toMatchObject({ title: 'Watch', picture: null })
})

// ---- no card -------------------------------------------------------------------

test.each<[string, Answer]>([
  ['is gone', { kind: 'gone' }],
  ['is refused', { kind: 'refused', why: 'that address is not a web page' }],
  ['says nothing of itself', bare],
  ['cannot be read', `<p class="h-entry"><b class="p-constructor">x</b></p>${'<div>'.repeat(300_000)}`],
  ['is too large to read', 'x'.repeat(2 * 1024 * 1024 + 1)],
  ['answers from this site', { kind: 'page', html: plain, url: 'https://www.rsc.test/post/1' }],
  ['answers from an address nobody can store', { kind: 'page', html: plain, url: `https://x.example/${'a'.repeat(3000)}` }],
])('a page that %s: no card, and it is asked once', async (_n, answer) => {
  const s = await setup()
  s.web[FERNS] = answer
  const id = s.write(FERNS)
  const next = s.write('https://garden.example/moss') // the one after it is not held up
  s.web['https://garden.example/moss'] = plain
  await s.after(MIN)
  expect(s.row(id)).toBeUndefined()
  expect(s.card(next)).toMatchObject({ title: 'On ferns' })
  await s.after(HOUR)
  expect(s.asked().sort()).toEqual([FERNS, 'https://garden.example/moss'])
}, 15_000)

test('a post without a link, and a page of this site, are not asked for', async () => {
  const s = await setup()
  const ids = [s.write('Good morning'), s.write('https://rsc.test/post/1')]
  expect(await s.after(MIN)).toBe(2)
  expect(s.asked()).toEqual([])
  expect(ids.map(s.row)).toEqual([undefined, undefined])
})

test('a page that does not answer is asked once more, after ten minutes', async () => {
  const s = await setup()
  s.web[FERNS] = { kind: 'unreachable', why: 'x' }
  const [a, b] = [s.write(FERNS), s.write(`${FERNS}?b`)]
  s.web[`${FERNS}?b`] = { kind: 'unreachable', why: 'x' }
  await s.after(MIN)
  expect([s.row(a)!.attempts, s.row(b)!.attempts]).toEqual([1, 1])
  await s.after(9 * MIN)
  expect(s.asked()).toHaveLength(2)
  s.web[FERNS] = plain
  await s.after(MIN)
  expect(s.asked()).toHaveLength(2)
  expect(s.card(a)).toMatchObject({ title: 'On ferns' })
  expect(s.row(b)).toBeUndefined()
})

// ---- not visible -----------------------------------------------------------------

test('while its feed waits for approval a post is put off without an attempt; approved, it gets its card', async () => {
  const s = await setup()
  s.web[ICE] = article
  s.source(NEWS, 'quarantined')
  const item = await s.news()
  for (let i = 0; i < 5; i++) {
    expect(await s.after(10 * MIN)).toBe(1)
    expect(s.row(item)).toMatchObject({ state: 'waiting', attempts: 0, dueAt: new Date(s.time.at + 10 * MIN).toISOString() })
  }
  expect(s.asked()).toEqual([])
  const admin = await s.admin()
  expect((await s.send('POST', `/admin/sources/${encodeURIComponent(NEWS)}/allow`, admin, { commandId: randomUUID(), category: 'operator_policy' })).status).toBe(200)
  // Visible at once, but the copy that is shown is chosen a little later.
  expect(s.itemOf(item)).toBeDefined()
  await s.after(10 * MIN)
  expect(s.asked()).toEqual([])
  await s.settle()
  await s.after(10 * MIN)
  expect(s.asked()).toEqual([ICE])
  expect(s.card(item)).toMatchObject({ kind: 'own' })
})

test('hidden or never approved, a post is left without after a day', async () => {
  const s = await setup()
  s.source('https://wait.example/feed.xml', 'quarantined')
  const [waits] = await s.read('https://wait.example/feed.xml', { link: 'https://wait.example/1', title: 'One' })
  const hidden = await s.news()
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = 'x' WHERE id = ?`).run(hidden)
  await s.after(DAY - 5 * MIN)
  expect([s.row(waits), s.row(hidden)]).toEqual([expect.objectContaining({ attempts: 0 }), expect.objectContaining({ attempts: 0 })])
  await s.after(10 * MIN)
  expect([s.row(waits), s.row(hidden)]).toEqual([undefined, undefined])
  expect(s.asked()).toEqual([])
})

// ---- what happens while a page is read ---------------------------------------------

test.each<[string, (s: S, id: string) => unknown, string | undefined]>([
  ['edited to another page', (s, id) => s.edit(id, 'https://other.example/'), 'waiting'],
  ['its card is removed', (s, id) => s.cards.remove(id), 'removed'],
  ['deleted', (s, id) => s.store.deleteLocalPost({ postId: id, actor: { kind: 'author' }, now: new Date(s.time.at).toISOString() }), undefined],
  ['the site is switched off', (s) => s.site('off'), 'waiting'],
])('%s meanwhile: nothing is written', async (_n, act, state) => {
  const s = await setup()
  const page = held(s, FERNS)
  const id = s.write(FERNS)
  const run = s.after(MIN)
  await page.started
  await act(s, id)
  page.release()
  await run
  expect(s.card(id) ?? null).toBeNull()
  expect(s.row(id)?.state).toBe(state)
  expect(s.raw.prepare(`SELECT count(*) FROM link_cards WHERE url IS NOT NULL`).pluck().get()).toBe(0)
})

test('the feed is switched off meanwhile: nothing is written; off before, nothing is asked', async () => {
  const s = await setup()
  const page = held(s, ICE)
  const item = await s.news()
  const run = s.after(MIN)
  await page.started
  s.cards.setFeed(NEWS, false)
  page.release(article)
  await run
  expect(s.row(item)).toBeUndefined()
  s.asked()
  s.cards.setFeed(NEWS, true)
  const [other] = await s.read(NEWS, { link: `${ICE}2`, title: 'More ice' })
  s.cards.setFeed(NEWS, false)
  await s.after(MIN)
  expect(s.asked()).toEqual([])
  expect(s.row(other)).toBeUndefined()
})

test('while the site is off nothing is asked; on again, what waited is', async () => {
  const s = await setup()
  s.web[FERNS] = plain
  const id = s.write(FERNS)
  await s.site('off')
  expect(await s.after(MIN)).toBe(0)
  await s.site('on')
  expect(await s.w.runDue()).toBe(1)
  expect(s.card(id)).toMatchObject({ title: 'On ferns' })
})

// ---- limits -----------------------------------------------------------------------

// The worker over a store in memory. A job's id is the address of its page.
function counted() {
  const time = { at: Date.parse('2026-12-30T10:00:00.000Z') }
  const jobs: CardJob[] = [], asked: string[] = [], dropped: string[] = [], shown: string[] = []
  const later: { itemId: string; until: string; attempt: boolean }[] = []
  const known = new Map<string, Omit<Result, 'kind'>>()
  let visible = true
  const store = {
    siteOn: () => true, feedOn: () => true, next: () => jobs.shift(), recent: (_kind: string, address: string) => known.get(address),
    finish: (job: CardJob, r: Result | null) => (r ? shown : dropped).push(job.itemId) > 0,
    putOff: (job: CardJob, until: string, attempt: boolean) => void later.push({ itemId: job.itemId, until, attempt }),
  } as unknown as LinkCardStore
  const w = createLinkCardWorker({
    store, publicUrl: PUB, now: () => new Date(time.at), fetchJson: async () => ({ kind: 'gone' }), readCard: readPageCard,
    itemOf: (id) => (visible ? dto({ origin: 'remote', title: 'T', permalink: id }) : undefined),
    fetchPage: async (url) => { asked.push(url); return { kind: 'gone' } },
  })
  const run = async (from: string, urls: string[]) => {
    const local = from.startsWith('@')
    jobs.push(...urls.map((itemId) => ({ itemId, queuedAt: new Date(time.at).toISOString(), attempts: 0, local, sourceId: local ? null : from, authorId: local ? from : null })))
    await w.runDue()
    return asked.splice(0)
  }
  return { time, run, dropped, shown, later, known, show: (v: boolean) => { visible = v } }
}
const pages = (n: number, address: (i: number) => string) => Array.from({ length: n }, (_, i) => address(i))
const apart = (n: number) => pages(n, (i) => `https://s${i}-x.example/`)

test.each(['https://flood.example/feed.xml', '@ann'])('%s has 1000 pages a day; what is over is dropped and uses up no site\'s hour', async (from) => {
  const c = counted()
  expect(await c.run(from, apart(1000))).toHaveLength(1000)
  c.dropped.length = 0
  const busy = pages(60, (i) => `https://busy.example/${i}`)
  expect(await c.run(from, busy)).toEqual([])
  expect([c.dropped, c.later]).toEqual([busy, []])
  for (const other of ['https://news.example/feed.xml', '@bob']) expect(await c.run(other, busy.slice(0, 30))).toHaveLength(30)
  c.time.at += DAY
  expect(await c.run(from, busy)).toHaveLength(60)
})

test('a copied card counts in the day too: one page linked by every post is not stored without end', async () => {
  const c = counted()
  c.known.set(FERNS, { asked: FERNS, url: FERNS, title: 'On ferns', summary: 'They grow in the shade.', picture: null, whole: false, readAt: 'x' })
  expect(await c.run(NEWS, Array(1001).fill(FERNS))).toEqual([])
  expect([c.shown.length, c.dropped.length]).toEqual([1000, 1])
})

test('from the 61st page of one site in an hour on, posts wait for the next hour, without an attempt or a place in the day', async () => {
  const c = counted()
  const site = pages(65, (i) => `https://s${i}.news.example/`)
  expect(await c.run(NEWS, site)).toEqual(site.slice(0, 60))
  const until = new Date(c.time.at + HOUR).toISOString()
  expect(c.later).toEqual(site.slice(60).map((itemId) => ({ itemId, until, attempt: false })))
  expect(await c.run(NEWS, apart(940))).toHaveLength(940)
  c.time.at += HOUR - 1
  expect(await c.run('@ann', site.slice(60))).toEqual([])
  c.time.at += 1
  expect(await c.run('@ann', site.slice(60))).toHaveLength(5)
})

test('a post that nobody may see yet takes no place in the day', async () => {
  const c = counted()
  c.show(false)
  expect(await c.run(NEWS, apart(1000))).toEqual([])
  c.show(true)
  expect(await c.run(NEWS, apart(1000))).toHaveLength(1000)
})

// ---- the loop ----------------------------------------------------------------------

test('one page at a time: a second call joins the first', async () => {
  const s = await setup()
  const page = held(s, FERNS)
  s.write('https://garden.example/moss')
  s.time.at++
  s.write(FERNS)
  const run = s.after(MIN)
  await page.started
  expect(s.w.runDue()).toBe(s.w.runDue())
  expect(s.fetchPage).toHaveBeenCalledTimes(1)
  page.release()
  expect(await run).toBe(2)
})

test('stop waits for the page that is being fetched and leaves the post waiting for the next start', async () => {
  const s = await setup()
  const page = held(s, FERNS)
  s.write('https://garden.example/moss')
  s.time.at += MIN
  const id = s.write(FERNS) // the newest comes first
  s.time.at += MIN
  const run = s.w.runDue()
  await page.started
  let ended = false
  const stop = s.w.stop().then(() => { ended = true })
  await new Promise((r) => setTimeout(r, 20))
  expect(ended).toBe(false)
  page.release()
  await Promise.all([stop, run])
  expect(s.readCard).not.toHaveBeenCalled()
  expect(s.fetchPage).toHaveBeenCalledTimes(1)
  expect(s.row(id)).toMatchObject({ state: 'waiting', attempts: 0 })
  expect(await s.w.runDue()).toBe(0)

  s.web[FERNS] = plain
  await s.make().runDue()
  expect(s.card(id)).toMatchObject({ title: 'On ferns' })
})

test('stopped while a page is read, with the database closed under it: no error, no noise', async () => {
  const s = await setup()
  const noise = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.web[FERNS] = plain
  let begun!: () => void, go!: () => void
  const started = new Promise<void>((r) => { begun = r }), gate = new Promise<void>((r) => { go = r })
  s.readCard.mockImplementationOnce(async (...args) => { begun(); await gate; return readPageCard(...args) })
  s.write(FERNS)
  const run = s.after(MIN)
  await started
  const stop = s.w.stop()
  s.raw.close()
  go()
  await Promise.all([run, stop])
  expect(noise).not.toHaveBeenCalled()
})

test('a job that fails does not stop the others, does not come back at once, and goes the second time', async () => {
  const s = await setup()
  const noise = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.web[FERNS] = plain
  const bad = s.write('https://bad.example/')
  s.web['https://bad.example/'] = () => { throw new Error('broken') }
  const good = s.write(FERNS)
  expect(await s.after(MIN)).toBe(2)
  expect(s.card(good)).toMatchObject({ title: 'On ferns' })
  expect(s.row(bad)).toMatchObject({ state: 'waiting', attempts: 1, dueAt: new Date(s.time.at + 10 * MIN).toISOString() })
  expect(await s.w.runDue()).toBe(0)
  await s.after(10 * MIN)
  expect(s.row(bad)).toBeUndefined()
  expect(noise.mock.calls.flat()).toEqual(['link card failed:', 'broken', 'link card failed:', 'broken'])
})

test('a database that fails is reported, and the next round goes on', async () => {
  const s = await setup()
  const noise = vi.spyOn(console, 'error').mockImplementation(() => {})
  s.web[FERNS] = plain
  const id = s.write(FERNS)
  vi.spyOn(s.cards, 'next').mockImplementationOnce(() => { throw new Error('disk') })
  expect(await s.after(MIN)).toBe(0)
  expect(noise).toHaveBeenCalledWith('link cards not read:', 'disk')
  expect(await s.w.runDue()).toBe(1)
  expect(s.card(id)).toMatchObject({ title: 'On ferns' })
})

// ---- as the first real feeds taught (2026-12-30) -------------------------------

const VIDEO = 'https://www.youtube.com/watch?v=abc', ASK = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(VIDEO)}`

test('a video is asked for where YouTube says what it is, not on its page', async () => {
  const s = await setup()
  s.web[ASK] = { kind: 'page', url: ASK, html: JSON.stringify({ title: 'Inside the works', author_name: '60 Minutes', thumbnail_url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' }) }
  const id = s.write(`look: ${VIDEO}`)
  await s.after(MIN)
  expect(s.card(id)).toEqual({ kind: 'link', url: VIDEO, title: 'Inside the works', summary: '60 Minutes', site: 'youtube.com', picture: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', whole: false, does: null })
  expect(s.asked()).toEqual([])
})

test('a video that YouTube says nothing of falls back to its page', async () => {
  const s = await setup()
  s.web[VIDEO] = plain
  const id = s.write(VIDEO)
  await s.after(MIN)
  expect(s.card(id)?.title).toBe('On ferns')
})

test('a post gets the whole card, whatever was left out for another post with the same link', async () => {
  const s = await setup()
  s.web[FERNS] = plain
  const quoting = s.write(`They grow in the shade. ${FERNS}`)
  await s.after(MIN)
  expect(s.card(quoting)?.summary).toBeNull()
  const plainly = s.write(FERNS)
  await s.after(MIN)
  expect(s.card(plainly)?.summary).toBe('They grow in the shade.')
})

test('what is hidden in a title twice escaped does not get into a card', async () => {
  const s = await setup()
  s.web[FERNS] = '<title>On &amp;amp; ferns&amp;#x202e;\n</title>'
  const id = s.write(FERNS)
  await s.after(MIN)
  expect(s.card(id)?.title).toBe('On & ferns')
})

// ---- what a post does with another page ----------------------------------------

const JANES = 'https://jane.example/feed.xml', DEED = 'https://jane.example/deeds/1'
// As Indiekit writes such a post, comments below it included.
const deed = (mark: string, target: string, text = '') => `<title>Jane</title><meta property="og:image" content="https://jane.example/untitled.png">
  <article class="h-entry"><div class="${mark} h-cite"><a class="u-url" href="${target}">there</a></div><div class="e-content">${text}</div><a class="u-url" href="${DEED}">1</a>
  <div class="u-comment h-cite"><a class="u-like-of" href="https://bob.example/">no</a></div></article>`

test.each([['u-like-of', 'like'], ['u-bookmark-of', 'bookmark'], ['u-repost-of', 'repost'], ['u-in-reply-to', 'reply']])('a post whose page says %s shows the other page', async (mark, does) => {
  const s = await setup()
  s.web[DEED] = deed(mark, FERNS)
  s.web[FERNS] = plain
  const ids = await s.read(JANES, { link: DEED, text: '' })
  await s.after(MIN)
  expect(s.asked()).toEqual([DEED, FERNS])
  expect(s.card(ids[0])).toMatchObject({ kind: 'link', does, url: FERNS, site: 'garden.example', title: 'On ferns', summary: 'They grow in the shade.', picture: null })
})

test('an answer with a title and words of its own shows what it answers', async () => {
  const s = await setup()
  s.web[DEED] = deed('u-in-reply-to', FERNS, 'I agree')
  s.web[FERNS] = plain
  const [id] = await s.read(JANES, { link: DEED, title: 'I agree', text: 'I agree' })
  await s.after(MIN)
  expect(s.card(id)).toMatchObject({ does: 'reply', url: FERNS, title: 'On ferns' })
})

test('a page that cannot be read, or not at first, is shown by its address', async () => {
  const s = await setup()
  s.web[DEED] = deed('u-like-of', 'https://www.closed.example/a/b/')
  s.web['https://www.closed.example/a/b/'] = { kind: 'unreachable', why: 'x' }
  const [id] = await s.read(JANES, { link: DEED, text: '' })
  await s.after(MIN)
  expect(s.card(id)).toBeNull()
  await s.after(11 * MIN)
  expect(s.card(id)).toMatchObject({ does: 'like', url: 'https://www.closed.example/a/b/', title: 'closed.example/a/b', summary: null })
})

test('of a post here only the address is kept, without a request: its words must go with it', async () => {
  const s = await setup()
  const mine = `${PUB}/post/${s.write('Ferns uncurl at night.')}`
  s.web[DEED] = deed('u-like-of', mine)
  const [id] = await s.read(JANES, { link: DEED, text: '' })
  await s.after(MIN)
  expect(s.asked()).toEqual([DEED])
  expect(s.card(id)).toMatchObject({ does: 'like', url: mine, title: mine.replace('https://', ''), summary: null })
})

test('a page that a note links to is shown itself, whatever it likes', async () => {
  const s = await setup()
  s.web[DEED] = deed('u-like-of', FERNS)
  const id = s.write(`look ${DEED}`)
  await s.after(MIN)
  expect(s.asked()).toEqual([DEED])
  expect(s.card(id)).toMatchObject({ url: DEED, does: null })
})

test('the pages that posts like count toward the hour of their site too', async () => {
  const s = await setup()
  const deeds = Array.from({ length: 70 }, (_, i) => `https://d${i}.example/1`)
  for (const u of deeds) s.web[u] = plain
  s.readCard.mockImplementation(async (_html, url) => ({ title: 'T', summary: null, picture: null, shared: null, act: { does: 'like', url: `https://victim.example/${new URL(url).host}` }, author: null, owner: null, oembed: null }))
  await s.read(JANES, ...deeds.map((link) => ({ link, text: '' })))
  await s.after(MIN)
  expect(s.asked().filter((u) => u.startsWith('https://victim'))).toHaveLength(60)
})
