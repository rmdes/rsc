import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import type { PhotoAnswer } from '../src/cards/photo.ts'
import type { PageAnswer } from '../src/domain/fetch-page.ts'
import { readPageCard } from '../src/domain/read-page.ts'
import { createLinkCardWorker } from '../src/link-cards/worker.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { MIGRATIONS } from '../src/storage/sqlite.ts'
import { makeTestApp, PUB } from './approval-helper.ts'

// The parser belongs in the page thread: nothing here may load it.
vi.mock('microformats-parser', () => { throw new Error('microformats-parser loaded in the main thread') })
afterEach(() => { vi.restoreAllMocks() })

const JPEG = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))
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
  const fetchPicture = vi.fn(async (_url: string): Promise<PhotoAnswer> => ({ ok: JPEG }))
  const itemOf = vi.fn((id: string) => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null, activeSourceIds: [] })))
  const readCard = vi.fn(readPageCard)
  const make = () => createLinkCardWorker({ store: cards, publicUrl: PUB, itemOf, fetchPage, fetchJson, fetchPicture, readCard, now })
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
  return { ...t, raw, cards, time, web, fetchPage, fetchJson, fetchPicture, itemOf, readCard, make, w, person, ann, write, edit, source, settle, read, news, row, card, after, asked, site }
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
  const readAt = new Date(s.time.at).toISOString()
  expect(s.card(item)).toEqual({ kind: 'own', url: ICE, site: 'news.example', title: null, summary: 'Skaters came early, and the city kept the locks shut until noon.', picture: readAt })
  expect(s.fetchPicture.mock.calls).toEqual([['https://news.example/img/ice.jpg']])
  expect(s.cards.picture(item)!.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
  expect(s.cards.picture(item)!.equals(JPEG)).toBe(false) // drawn anew
  expect(s.card(note)).toEqual({ kind: 'link', url: FERNS, site: 'garden.example', title: 'On ferns', summary: 'They grow in the shade.', picture: null })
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
  expect(s.fetchPicture).toHaveBeenCalledTimes(1)
  expect(s.card(second)).toEqual(s.card(first))
  expect(s.cards.picture(second)).toEqual(s.cards.picture(first))
  const own = await s.news()
  await s.after(MIN)
  expect(s.asked()).toEqual([ICE])
  expect(s.card(own)).toMatchObject({ kind: 'own', title: null })
  // A copy is as old as what it was copied from.
  s.write(ICE)
  await s.after(DAY - 2 * MIN)
  expect(s.asked()).toEqual([ICE])
})

test('a picture that cannot be had leaves the card without', async () => {
  const s = await setup()
  s.web[ICE] = article
  s.fetchPicture.mockResolvedValueOnce({ why: 'too large' })
  const id = await s.news()
  await s.after(MIN)
  expect(s.card(id)).toMatchObject({ summary: expect.stringContaining('Skaters'), picture: null })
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
  expect(s.fetchPicture.mock.calls).toEqual([['https://video.example/t.jpg']])
  expect(s.card(one)).toMatchObject({ title: 'Watch', picture: expect.any(String) })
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

test('while its feed waits for approval a post is put off without an attempt or a place in a limit; approved, it gets its card', async () => {
  const s = await setup()
  s.web[ICE] = article
  s.source(NEWS, 'quarantined')
  const item = await s.news()
  // Far more often than the feed's 50 a day.
  for (let i = 0; i < 60; i++) {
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

test('a feed\'s 51st page of a day is dropped, others go on, and what was dropped used up no site\'s hour', async () => {
  const s = await setup()
  const flood = 'https://flood.example/feed.xml'
  const many = (n: number, host: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ link: `https://${host(i)}/${i}`, title: `T${i}` }))
  // Fifty to sites of their own, then thirty that would fill the hour of one site.
  await s.read(flood, ...many(50, (i) => `s${i}-x.example`), ...many(30, () => 'busy.example').map((e) => ({ ...e, link: `${e.link}?flood` })))
  await s.read(NEWS, ...many(29, () => 'www.busy.example'))
  s.write('https://sub.busy.example/ann')
  await s.after(MIN)
  const asked = s.asked()
  expect(asked[0]).toBe('https://sub.busy.example/ann')
  expect(asked.filter((u) => u.includes('-x.example'))).toHaveLength(50)
  expect(asked.filter((u) => u.includes('busy.example'))).toHaveLength(30)
  expect(asked.filter((u) => u.includes('flood'))).toEqual([])
  expect(s.raw.prepare(`SELECT count(*) FROM link_cards`).pluck().get()).toBe(0)
  // The next day it has its fifty again.
  await s.after(DAY)
  await s.read(flood, { link: 'https://again.example/1', title: 'Again' })
  await s.after(MIN)
  expect(s.asked()).toEqual(['https://again.example/1'])
})

test('a copied card costs a place in the feed\'s day too: one page linked by every post is not stored without end', async () => {
  const s = await setup()
  const ids = await s.read(NEWS, ...Array.from({ length: 51 }, (_, i) => ({ link: `https://news.example/${i}`, text: `See <a href="https://other.example/">this</a>.` })))
  s.web['https://other.example/'] = article
  await s.after(MIN)
  expect(s.asked()).toEqual(['https://other.example/'])
  expect(ids.filter((id) => s.card(id))).toHaveLength(50)
})

test('all feeds together have 400 a day, members 50 each and 100 together, apart from the feeds', async () => {
  const s = await setup()
  for (let f = 0; f < 9; f++) await s.read(`https://feed${f}.example/feed.xml`, ...Array.from({ length: 50 }, (_, i) => ({ link: `https://f${f}-${i}.example/`, title: `T${i}` })))
  await s.after(MIN)
  expect(s.asked()).toHaveLength(400)
  const [bob, cleo] = [await s.person('bob'), await s.person('cleo')]
  const post = (n: number, author: typeof bob) => { for (let i = 0; i < n; i++) s.write(`https://${author.handle}${i}.example/`, author) }
  post(60, s.ann)
  await s.after(MIN)
  expect(s.asked()).toHaveLength(50)
  post(40, bob)
  post(20, cleo)
  await s.after(MIN)
  expect(s.asked()).toHaveLength(50)
  expect(s.raw.prepare(`SELECT count(*) FROM link_cards`).pluck().get()).toBe(0)
}, 30_000)

test('from the 31st page of one site in an hour on, posts wait for the next hour, without an attempt or a place in the feed\'s day', async () => {
  const s = await setup()
  const pages = (n: number, address: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ link: address(i), title: `T${i}` }))
  await s.read(NEWS, ...pages(35, (i) => `https://s${i}.news.example/`))
  await s.after(MIN)
  const start = s.time.at
  expect(s.asked()).toHaveLength(30)
  const waiting = () => s.raw.prepare(`SELECT attempts, due_at AS dueAt FROM link_cards`).all()
  expect(waiting()).toEqual(Array(5).fill({ attempts: 0, dueAt: new Date(start + HOUR).toISOString() }))
  await s.read(NEWS, ...pages(15, (i) => `https://o${i}-x.example/`))
  await s.after(58 * MIN)
  expect(s.asked().filter((u) => !u.includes('-x.example'))).toEqual([])
  await s.after(MIN)
  expect(s.asked()).toEqual(pages(5, (i) => `https://s${30 + i}.news.example/`).map((e) => e.link))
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
  expect(s.card(id)).toMatchObject({ kind: 'link', url: VIDEO, title: 'Inside the works', summary: '60 Minutes', site: 'youtube.com' })
  expect(s.fetchPicture.mock.calls).toEqual([['https://i.ytimg.com/vi/abc/mqdefault.jpg']])
  expect(s.asked()).toEqual([])
})

test('a video that YouTube says nothing of falls back to its page', async () => {
  const s = await setup()
  s.web[VIDEO] = plain
  const id = s.write(VIDEO)
  await s.after(MIN)
  expect(s.card(id)?.title).toBe('On ferns')
})

const SLOGAN = 'All the news of the harbour, collected for you every day.'
const framed = (title: string) => `<title>${title}</title><meta property="og:image" content="https://news.example/logo.jpg"><meta name="description" content="${SLOGAN}">`
const linking = (n: string, to: string): Entry => ({ link: `https://jane.example/${n}`, text: `<a href="${to}">x</a>` })
const JANE = 'https://jane.example/feed.xml'

test('a slogan on a second page, a logo on a third: none of the cards keeps it, and it does not come back', async () => {
  const s = await setup()
  for (const p of ['a', 'b', 'c', 'd']) s.web[`https://news.example/${p}`] = framed(p.toUpperCase().repeat(3))
  const [a] = await s.read(JANE, linking('1', 'https://news.example/a'))
  await s.after(MIN)
  expect(s.card(a)).toMatchObject({ title: 'AAA', summary: SLOGAN, picture: expect.any(String) })
  const [b] = await s.read(JANE, linking('2', 'https://news.example/b'))
  await s.after(MIN)
  for (const id of [a, b]) expect(s.card(id)).toMatchObject({ summary: null, picture: expect.any(String) })
  const [c] = await s.read(JANE, linking('3', 'https://news.example/c'))
  await s.after(MIN)
  for (const id of [a, b, c]) expect(s.card(id)).toMatchObject({ summary: null, picture: null })
  expect(s.cards.picture(a)).toBeNull()
  await s.after(2 * DAY)
  const [again] = await s.read(JANE, linking('4', 'https://news.example/a'))
  await s.after(MIN)
  expect(s.card(again)).toMatchObject({ title: 'AAA', summary: null, picture: null })
})

test('one page under its usual addresses keeps its words', async () => {
  const s = await setup()
  const urls = ['a', 'a/', 'a/index.html', 'a/amp', 'a?utm_source=x'].map((p) => `https://news.example/${p}`)
  for (const u of urls) s.web[u] = framed('AAA')
  const ids = await s.read(JANE, ...urls.map((u, i) => linking(String(i), u)))
  await s.after(MIN)
  for (const id of ids) expect(s.card(id)).toMatchObject({ summary: SLOGAN, picture: expect.any(String) })
})

test('another feed cannot take the words off a card, nor can a member', async () => {
  const s = await setup()
  for (const p of ['vic', 'evil', 'evil2']) s.web[`https://multi.example/@${p}/1`] = framed(p)
  const [vic] = await s.read(JANE, linking('1', 'https://multi.example/@vic/1'))
  await s.after(MIN)
  await s.read('https://evil.example/feed.xml', ...['evil', 'evil2'].map((p) => ({ link: `https://evil.example/${p}`, text: `<a href="https://multi.example/@${p}/1">x</a>` })))
  s.write('https://multi.example/@evil/1')
  await s.after(MIN)
  expect(s.card(vic)).toMatchObject({ summary: SLOGAN, picture: expect.any(String) })
})

test('a post gets the whole card, whatever was left out for another post with the same link', async () => {
  const s = await setup()
  s.web['https://news.example/a'] = framed('AAA')
  const quoting = s.write(`${SLOGAN} https://news.example/a`)
  await s.after(MIN)
  expect(s.card(quoting)?.summary).toBeNull()
  const plainly = s.write('https://news.example/a')
  await s.after(MIN)
  expect(s.card(plainly)?.summary).toBe(SLOGAN)
})

test('two videos of one channel both name it', async () => {
  const s = await setup()
  const ids: string[] = []
  const videos = ['https://youtu.be/a', 'https://youtu.be/b']
  for (const u of videos) s.web[`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u)}`] = { kind: 'page', url: u, html: JSON.stringify({ title: `Film ${u}`, author_name: '60 Minutes' }) }
  ids.push(...await s.read(JANE, ...videos.map((u, i) => linking(String(i), u))))
  await s.after(MIN)
  expect(ids.map((id) => s.card(id)?.summary)).toEqual(['60 Minutes', '60 Minutes'])
})

test('what is hidden in a title twice escaped does not get into a card', async () => {
  const s = await setup()
  s.web[FERNS] = '<title>On &amp;amp; ferns&amp;#x202e;\n</title>'
  const id = s.write(FERNS)
  await s.after(MIN)
  expect(s.card(id)?.title).toBe('On & ferns')
})

test('a feed of links that nobody answers has its limit too', async () => {
  const s = await setup()
  const urls = Array.from({ length: 200 }, (_, i) => `https://s${i}.example/`)
  for (const u of urls) s.web[u] = { kind: 'unreachable', why: 'x' }
  await s.read(NEWS, ...urls.map((u, i) => ({ link: `https://news.example/${i}`, text: `<a href="${u}">x</a>` })))
  await s.after(MIN)
  expect(s.asked().length).toBe(100) // 50 that do not count, 50 that do
})

test('version 36 has the latest cards read once more, and only once', async () => {
  const s = await setup()
  s.time.at = Date.now()
  s.web[FERNS] = plain
  const id = s.write(FERNS)
  await s.after(MIN)
  s.asked()
  for (const statement of MIGRATIONS[35]) s.raw.exec(statement)
  expect(s.row(id)?.state).toBe('waiting')
  await s.after(2 * MIN)
  expect([s.asked(), s.card(id)?.title]).toEqual([[FERNS], 'On ferns'])
  s.raw.exec(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES ('f', 'https://f.example/', 'single_publisher', 'enabled', 'allowed', 'admin_federation', '2026-01-01')`)
  s.cards.isOfSite('f', FERNS, 'words', new Date().toISOString())
  for (const statement of MIGRATIONS[35]) s.raw.exec(statement)
  expect(s.row(id)?.state).toBe('shown')
})

test('a site that refuses RSC does not use up the day twice', async () => {
  const s = await setup()
  const away: PageAnswer = { kind: 'unreachable', why: 'x' }
  const urls = Array.from({ length: 50 }, (_, i) => `https://s${i}.example/`)
  for (const u of urls) s.web[u] = away
  s.web['https://good.example/'] = plain
  await s.read(NEWS, ...urls.map((u, i) => ({ link: `https://news.example/${i}`, text: `<a href="${u}">x</a>` })))
  await s.after(MIN)
  const [late] = await s.read(NEWS, { link: 'https://news.example/late', text: '<a href="https://good.example/">x</a>' })
  await s.after(MIN)
  expect(s.card(late)?.title).toBe('On ferns')
})
