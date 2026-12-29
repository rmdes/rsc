import { test, expect, vi, afterEach } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation, drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { recordMentions } from '../src/logical/mentions.ts'
import { makeTestApp } from './approval-helper.ts'
import { purge } from './purge-helper.ts'

// Who a post mentions (spec 2026-12-29-mentions, §4). `a` is a connected site, `b` this one;
// posts travel as they do in life: a's real feeds, fetched and drained by b.

type Site = Awaited<ReturnType<typeof makeTestApp>>
const AT = '2026-12-29T00:00:00.000Z'
const HERE = 'https://b.test'
const FIREHOSE = '/users/rss.xml'
const AUTHOR = '/users/ann/feed.xml'
const to = (handle: string) => `[@${handle}](${HERE}/u/${handle})`
const site = (publicUrl: string) => makeTestApp({ publicUrl })
const lookupFn = async () => [{ address: '93.184.216.34' }]
const clock = () => new Date().toISOString()

afterEach(() => { vi.restoreAllMocks() })

function person(t: Site, handle: string, { anon = 0, approved = true }: { anon?: 0 | 1; approved?: boolean } = {}) {
  t.repo.raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, 1, ?, ?, ?)`).run(`auth-${handle}`, handle, `${handle}@mail.test`, AT, AT, anon)
  t.repo.raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id, approved_at) VALUES (?, 'local', ?, ?, ?, ?, ?)`).run(handle, handle, handle, AT, `auth-${handle}`, approved ? AT : null)
}
const rows = (t: Site) => t.repo.raw.prepare(`SELECT user_id AS id, gone FROM mentions ORDER BY user_id`).all()
const mentioned = (t: Site) => t.repo.raw.prepare(`SELECT user_id FROM mentions WHERE gone = 0 ORDER BY user_id`).pluck().all()
const times = (t: Site) => t.repo.raw.prepare(`SELECT user_id, created_at FROM mentions ORDER BY user_id`).all()
const agree = (t: Site) => expect(t.repo.raw.pragma('foreign_key_check')).toEqual([])

async function write(t: Site, content: string, handle = 'ann') {
  return t.service.createLocalPostAs(handle, handle, content)
}
async function edit(t: Site, id: string, content: string, handle = 'ann') {
  return t.service.editLocalPost((await t.repo.getPost(id))!, content, (await t.repo.getUserByHandle(handle))!)
}

// ---- posts written here -----------------------------------------------------

test('a post here: a picked name and a plain link count; the bare text, the author, feeds, guests and waiting people do not', async () => {
  const t = await site(HERE)
  person(t, 'ann'); person(t, 'paul'); person(t, 'mira'); person(t, 'visitor', { anon: 1 }); person(t, 'waiting', { approved: false })
  await t.repo.createRemoteUser({ handle: 'blog', displayName: 'A blog', feedUrl: 'https://blog.test/feed' })
  await write(t, `@paul, [see her](${HERE}/u/mira), ${to('ann')} ${to('visitor')} ${to('waiting')} ${to('blog')} ${to('nobody')} \\@ann`)
  expect(rows(t)).toEqual([{ id: 'mira', gone: 0 }, { id: 'paul', gone: 0 }])
})

test('the text @paul alone is no mention', async () => {
  const t = await site(HERE)
  person(t, 'ann'); person(t, 'paul')
  await write(t, '\\@paul and `@paul`')
  expect(rows(t)).toEqual([])
})

test('an edit: a dropped name is gone, and back with its first time', async () => {
  const t = await site(HERE)
  person(t, 'ann'); person(t, 'paul'); person(t, 'mira')
  const { id } = await write(t, 'hi @paul')
  t.repo.raw.prepare(`UPDATE mentions SET created_at = ?`).run(AT)
  await edit(t, id, 'hi @mira')
  expect(rows(t)).toEqual([{ id: 'mira', gone: 0 }, { id: 'paul', gone: 1 }])
  await edit(t, id, 'hi @mira and @paul')
  expect(mentioned(t)).toEqual(['mira', 'paul'])
  expect(times(t)).toContainEqual({ user_id: 'paul', created_at: AT })
})

test('the first ten people of a post count, each once', async () => {
  const t = await site(HERE)
  person(t, 'ann')
  const names = Array.from({ length: 11 }, (_, i) => `p${String(i).padStart(2, '0')}`)
  for (const n of names) person(t, n)
  await write(t, `${to('nobody')} ${to('ann')} ${to('p00')} ${names.map(to).join(' ')}`)
  expect(mentioned(t)).toEqual(names.slice(0, 10))
})

test.each([
  ['https://b.test/u/paul', true], ['http://www.b.test/u/paul/', true], ['HTTPS://B.TEST/u/PAUL', true], ['https://b.test/u/paul#top', true],
  ['https://b.test/u/paul/feed', false], ['https://b.test/u/paul?x=1&amp;y=2', false], ['https://b.test/p/paul', false], ['https://b.test/u/', false],
  ['https://other.test/u/paul', false], ['https://b.test.evil.test/u/paul', false], ['https://b.test:8443/u/paul', false], ['/u/paul', false],
])('the address %s: %s', async (href, counts) => {
  const t = await site(HERE)
  person(t, 'ann'); person(t, 'paul')
  const { id } = await write(t, 'x')
  for (const html of [`<p><a href="${href}">p</a></p>`, `<a rel="noreferrer" href="${href}">p</a>`]) {
    t.repo.raw.prepare(`DELETE FROM mentions`).run()
    t.db.write((tx) => recordMentions(tx, { itemId: id, html, authorId: null, mayAdd: true, publicUrl: HERE, now: AT }))
    expect(mentioned(t)).toEqual(counts ? ['paul'] : [])
  }
})

test('a hostile text takes no time', async () => {
  const t = await site(HERE)
  person(t, 'ann'); person(t, 'paul')
  const { id } = await write(t, 'x')
  const many = (n: number, href: (i: number) => string) => Array.from({ length: n }, (_, i) => `<a rel="noreferrer" href="${href(i)}">p</a>`).join('')
  for (const html of [
    many(30_000, (i) => `${HERE}/u/n${i}`), many(10, (i) => `https://${'ü'.repeat(100_000)}${i}/u/paul`), many(500, (i) => `https://${'ü'.repeat(2000)}${i}/u/paul`),
    many(10, (i) => `${HERE}/u/${'/'.repeat(100_000)}${i}`), '<a '.repeat(300_000), '<a rel="noreferrer">'.repeat(50_000),
  ]) {
    const from = performance.now()
    t.db.write((tx) => recordMentions(tx, { itemId: id, html, authorId: null, mayAdd: true, publicUrl: HERE, now: AT }))
    expect(performance.now() - from).toBeLessThan(1000)
  }
  expect(rows(t)).toEqual([])
})

test('a failure while recording keeps the post, here too', async () => {
  const t = await site(HERE)
  person(t, 'ann'); person(t, 'paul')
  t.repo.raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON mentions BEGIN SELECT RAISE(ABORT, 'no'); END`)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { id } = await write(t, 'hi @paul')
  expect((await t.repo.getPost(id))!.content).toBe(`hi ${to('paul')}`)
  expect(log).toHaveBeenCalledTimes(1)
  expect(log.mock.calls[0][0]).toContain(id)
})

test('deleting the post, its author or the person mentioned leaves no rows', async () => {
  const t = await site(HERE)
  person(t, 'ann'); person(t, 'bea'); person(t, 'paul'); person(t, 'mira')
  const { id } = await write(t, '@paul @mira')
  await t.service.deletePost(id, { kind: 'author' })
  expect(rows(t)).toEqual([])
  await write(t, '@paul @mira')
  await write(t, '@paul', 'bea')
  await t.service.deleteLocalAccount('ann')
  expect(rows(t)).toEqual([{ id: 'paul', gone: 0 }])
  await t.service.deleteLocalAccount('paul')
  expect(rows(t)).toEqual([])
  agree(t)
})

// ---- posts of connected sites -----------------------------------------------

async function connected({ mutual = true } = {}) {
  const a = await site('https://a.test')
  const b = await site(HERE)
  person(a, 'ann'); person(b, 'paul'); person(b, 'mira')
  source(b, `a.test${FIREHOSE}`)
  b.repo.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(`a.test${FIREHOSE}`, AT, AT)
  if (mutual) b.repo.raw.prepare(`INSERT INTO peer_sites (origin, mutual_at, people_at) VALUES ('https://a.test', @at, @at)`).run({ at: clock() })
  return { a, b }
}
function source(b: Site, id: string) {
  b.repo.raw.prepare(
    `INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, ?, 'enabled', 'allowed', 'admin_federation', ?)`,
  ).run(id, `https://${id}`, id.endsWith(FIREHOSE) ? 'aggregate' : 'single_publisher', AT)
}
const lapse = (b: Site) => b.repo.raw.prepare(`UPDATE peer_sites SET mutual_at = '2026-01-01T00:00:00.000Z'`).run()
const quarantine = (b: Site) => b.repo.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'quarantined'`).run()
const text = async (t: Site, path: string) => (await t.app.request(path)).text()

type Change = (feed: string) => string
const same: Change = (feed) => feed
const htmlOnly: Change = (feed) => feed.replace(/<source:markdown>[\s\S]*?<\/source:markdown>/g, '')

async function fetchFeed(b: Site, a: Site, path: string, { host = 'a.test', change = same }: { host?: string; change?: Change } = {}) {
  source(b, host + path)
  const feed = change(await text(a, path))
  const engine = createAcquisition({ db: b.db, lookupFn, fetchFn: (async () => new Response(feed)) as unknown as typeof fetch })
  expect(await engine.acquireSource(host + path, { kind: 'scheduled' }, undefined)).toMatchObject({ outcome: 'parsed' })
}
const drain = (b: Site) => drainReconciliation({ store: b.store, now: clock })
async function poll(b: Site, a: Site, path: string, how?: Parameters<typeof fetchFeed>[3]) {
  await fetchFeed(b, a, path, how)
  drain(b)
}
// Drains with the verification of the author's own feed, as the server does.
async function drainVerifying(b: Site, a: Site) {
  const { runVerificationBatch } = createVerificationRunner({
    db: b.db, store: b.store, lookupFn, fetchFn: (async (url: string | URL) => new Response(await text(a, new URL(url).pathname))) as unknown as typeof fetch,
  })
  // A deferred check is due one millisecond later.
  await drainReconciliationAsync({ store: b.store, now: () => new Date(Date.now() + 1000).toISOString(), runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
}
const shownFrom = (b: Site) => b.repo.raw.prepare(`SELECT d.source_id FROM logical_items_v2 i JOIN deliveries_v2 d ON d.id = i.selected_delivery_id WHERE i.origin = 'remote'`).pluck().all()

test.each([['markdown', same], ['HTML only', htmlOnly]])('a post of a connected site, its edit and its removal: %s', async (_, change) => {
  const { a, b } = await connected()
  const { id } = await write(a, `hi ${to('paul')}`)
  expect(/<source:markdown>/.test(change(await text(a, FIREHOSE)))).toBe(change === same)
  await poll(b, a, FIREHOSE, { change })
  expect(rows(b)).toEqual([{ id: 'paul', gone: 0 }])
  b.repo.raw.prepare(`UPDATE mentions SET created_at = ?`).run(AT)
  await edit(a, id, `hi ${to('mira')}`)
  await poll(b, a, FIREHOSE, { change })
  expect(rows(b)).toEqual([{ id: 'mira', gone: 0 }, { id: 'paul', gone: 1 }])
  await edit(a, id, `hi ${to('mira')} ${to('paul')}`)
  await poll(b, a, FIREHOSE, { change })
  expect(times(b)).toContainEqual({ user_id: 'paul', created_at: AT })
  expect(mentioned(b)).toEqual(['mira', 'paul'])
  await a.service.deletePost(id, { kind: 'administrator', category: 'spam', note: `ask ${to('paul')}` })
  await poll(b, a, FIREHOSE, { change })
  expect(mentioned(b)).toEqual([])
})

test.each([[[FIREHOSE, AUTHOR]], [[AUTHOR, FIREHOSE]]])('the same post by both feeds, %s: one mention, and either order of an edit', async (order) => {
  const { a, b } = await connected()
  const { id } = await write(a, `hi ${to('paul')}`)
  for (const path of order) await poll(b, a, path)
  expect(shownFrom(b)).toEqual([`a.test${AUTHOR}`])
  expect(rows(b)).toEqual([{ id: 'paul', gone: 0 }])
  await edit(a, id, `hi ${to('mira')}`)
  for (const path of order) await poll(b, a, path)
  expect(mentioned(b)).toEqual(['mira'])
  // Both waiting in one drain.
  await edit(a, id, `hi again ${to('paul')}`)
  for (const path of order) await fetchFeed(b, a, path)
  drain(b)
  expect(mentioned(b)).toEqual(['paul'])
})

test('a removal counts from the feed of everybody when the author feed, shown until then, is gone', async () => {
  const { a, b } = await connected()
  await write(a, `hi ${to('paul')}`)
  await poll(b, a, AUTHOR)
  await poll(b, a, FIREHOSE)
  await a.service.deleteLocalAccount('ann')
  await poll(b, a, FIREHOSE)
  expect(shownFrom(b)).toEqual([`a.test${AUTHOR}`])
  expect(rows(b)).toEqual([{ id: 'paul', gone: 1 }])
})

test('the verified copy writes the text itself: a mention only it has, and one it no longer has', async () => {
  const { a, b } = await connected()
  const { id } = await write(a, `hi ${to('paul')}`)
  await poll(b, a, FIREHOSE)
  await edit(a, id, `hi ${to('mira')}`)
  await drainVerifying(b, a)
  expect(shownFrom(b)).toEqual([`https://a.test${AUTHOR}`].map((url) => b.repo.raw.prepare(`SELECT id FROM remote_sources_v2 WHERE canonical_url = ?`).pluck().get(url)))
  expect(rows(b)).toEqual([{ id: 'mira', gone: 0 }, { id: 'paul', gone: 1 }])
})

test('the verified copy before the ordinary job', async () => {
  const { a, b } = await connected()
  const { id } = await write(a, `hi ${to('paul')}`)
  await poll(b, a, FIREHOSE)
  await drainVerifying(b, a)
  await edit(a, id, `hi ${to('mira')}`)
  // Checked again: the copy is overwritten and its ordinary job waits.
  b.repo.raw.prepare(`UPDATE verification_checks_v2 SET state = 'unverified'`).run()
  b.repo.raw.prepare(`UPDATE reconciliation_jobs_v2 SET status = 'pending' WHERE kind = 'verification'`).run()
  await drainVerifying(b, a)
  expect(rows(b)).toEqual([{ id: 'mira', gone: 0 }, { id: 'paul', gone: 1 }])
})

test('a mention found by verification has the time after the fetch, the evidence the time before', async () => {
  const { a, b } = await connected()
  const { id } = await write(a, 'hi')
  await poll(b, a, FIREHOSE)
  await edit(a, id, `hi ${to('paul')}`)
  const before = new Date(Date.now() + 1000).toISOString()
  const after = new Date(Date.now() + 9000).toISOString()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(before) })
  try {
    const { runVerificationBatch } = createVerificationRunner({
      db: b.db, store: b.store, lookupFn,
      fetchFn: (async (url: string | URL) => { const feed = await text(a, new URL(url).pathname); vi.setSystemTime(new Date(after)); return new Response(feed) }) as unknown as typeof fetch,
    })
    await drainReconciliationAsync({ store: b.store, now: clock, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  } finally { vi.useRealTimers() }
  expect(times(b)).toEqual([{ user_id: 'paul', created_at: after }])
  expect(b.repo.raw.prepare(`SELECT resolved_at FROM verification_checks_v2`).pluck().all()).toEqual([before])
})

test('nothing from a site connected one way, a quarantined one or a blog', async () => {
  const oneWay = await connected({ mutual: false })
  await write(oneWay.a, `hi ${to('paul')}`)
  await poll(oneWay.b, oneWay.a, FIREHOSE)
  await poll(oneWay.b, oneWay.a, AUTHOR)
  expect(shownFrom(oneWay.b)).toHaveLength(1)
  expect(rows(oneWay.b)).toEqual([])

  const held = await connected()
  await write(held.a, `hi ${to('paul')}`)
  await fetchFeed(held.b, held.a, FIREHOSE)
  quarantine(held.b)
  drain(held.b)
  expect(rows(held.b)).toEqual([])

  const { a, b } = await connected()
  await write(a, `hi ${to('paul')}`)
  await poll(b, a, AUTHOR, { host: 'blog.test', change: (feed) => feed.replaceAll('https://a.test', 'https://blog.test') })
  expect(shownFrom(b)).toHaveLength(1)
  expect(rows(b)).toEqual([])
})

test('a relay adds nothing to another site\'s post and takes nothing away', async () => {
  const { a, b } = await connected()
  await write(a, `hi ${to('paul')}`)
  // The relay is a mutual peer itself; the post is not its own.
  source(b, `relay.test${FIREHOSE}`)
  b.repo.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(`relay.test${FIREHOSE}`, AT, AT)
  b.repo.raw.prepare(`INSERT INTO peer_sites (origin, mutual_at) VALUES ('https://relay.test', ?)`).run(clock())
  await poll(b, a, FIREHOSE, { host: 'relay.test' })
  expect(shownFrom(b)).toEqual([`relay.test${FIREHOSE}`])
  expect(rows(b)).toEqual([])

  await poll(b, a, AUTHOR)
  expect(mentioned(b)).toEqual(['paul'])
  await poll(b, a, FIREHOSE, { host: 'relay.test', change: excerpt })
  expect(mentioned(b)).toEqual(['paul'])
})

const excerpt: Change = (feed) => htmlOnly(feed).replaceAll(`${HERE}/u/`, 'https://short.test/')

test.each([true, false])('an excerpt on a third site is a post of its own and mentions nobody, arriving first: %s', async (first) => {
  const { a, b } = await connected()
  const { id } = await write(a, `hi ${to('paul')}`)
  const planet = () => poll(b, a, AUTHOR, { host: 'planet.test', change: excerpt })
  if (first) await planet()
  expect(rows(b)).toEqual([])
  await poll(b, a, FIREHOSE)
  if (!first) await planet()
  expect(shownFrom(b).sort()).toEqual([`a.test${FIREHOSE}`, `planet.test${AUTHOR}`])
  expect(rows(b)).toEqual([{ id: 'paul', gone: 0 }])
  await edit(a, id, `hi again ${to('paul')} ${to('mira')}`)
  await planet()
  expect(mentioned(b)).toEqual(['paul'])
  await poll(b, a, AUTHOR)
  expect(shownFrom(b).sort()).toEqual([`a.test${AUTHOR}`, `planet.test${AUTHOR}`])
  expect(mentioned(b)).toEqual(['mira', 'paul'])
})

test.each([FIREHOSE, AUTHOR])('an edit that drops the name takes it away through %s alone', async (path) => {
  const { a, b } = await connected()
  const { id } = await write(a, `hi ${to('paul')}`)
  await poll(b, a, FIREHOSE)
  await poll(b, a, AUTHOR)
  await edit(a, id, 'hi')
  await poll(b, a, path)
  expect(rows(b)).toEqual([{ id: 'paul', gone: 1 }])
})

test('a site cannot make another site\'s post its own by changing the address in its copy', async () => {
  const { a, b } = await connected()
  b.repo.raw.prepare(`INSERT INTO peer_sites (origin, mutual_at) VALUES ('https://evil.test', ?)`).run(clock())
  source(b, `evil.test${FIREHOSE}`)
  b.repo.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(`evil.test${FIREHOSE}`, AT, AT)
  const { id } = await write(a, `hi ${to('paul')}`)
  await poll(b, a, FIREHOSE)
  const copy = (link: string, text: string) => poll(b, a, FIREHOSE, {
    host: 'evil.test', change: () => `<rss version="2.0"><channel><title>E</title><item><guid isPermaLink="false">g1</guid><link>${link}</link><description>${text}</description></item></channel></rss>`,
  })
  await copy(`https://a.test/post/${id}`, 'x')
  await copy('https://evil.test/post/1', `&lt;a href="${HERE}/u/mira"&gt;m&lt;/a&gt;`)
  expect(b.repo.raw.prepare(`SELECT count(*) FROM logical_items_v2`).pluck().get()).toBe(2)
  expect(rows(b)).toEqual([{ id: 'paul', gone: 0 }])
})

test('nothing new from an author held back by the administrator, though the site is connected', async () => {
  const { a, b } = await connected()
  await write(a, `hi ${to('paul')}`)
  await fetchFeed(b, a, AUTHOR)
  b.repo.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'quarantined' WHERE id = ?`).run(`a.test${AUTHOR}`)
  drain(b)
  expect(rows(b)).toEqual([])
})

test('our own post coming back changes nothing about it', async () => {
  const { a, b } = await connected()
  await write(b, 'hi @paul', 'mira')
  const before = rows(b)
  await poll(a, b, FIREHOSE, { host: 'b.test' })
  await poll(b, b, FIREHOSE, { change: excerpt })
  expect(before).toEqual([{ id: 'paul', gone: 0 }])
  expect(rows(b)).toEqual(before)
})

test('a site that lapsed takes a mention away and brings none back', async () => {
  const { a, b } = await connected()
  const { id } = await write(a, `hi ${to('paul')}`)
  await poll(b, a, FIREHOSE)
  lapse(b)
  await edit(a, id, `hi ${to('mira')}`)
  await poll(b, a, FIREHOSE)
  await edit(a, id, `hi ${to('paul')}`)
  await poll(b, a, FIREHOSE)
  expect(rows(b)).toEqual([{ id: 'paul', gone: 1 }])
})

test('a failure while recording keeps the item and finishes the job', async () => {
  const { a, b } = await connected()
  await write(a, `hi ${to('paul')}`)
  b.repo.raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON mentions BEGIN SELECT RAISE(ABORT, 'no'); END`)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  await poll(b, a, FIREHOSE)
  await drainVerifying(b, a)
  expect(shownFrom(b)).toHaveLength(1)
  expect(b.repo.raw.prepare(`SELECT DISTINCT status FROM reconciliation_jobs_v2`).pluck().all()).toEqual(['reconciled'])
  expect(log).toHaveBeenCalledTimes(2)
  expect(log.mock.calls[0][0]).toContain(b.repo.raw.prepare(`SELECT id FROM logical_items_v2`).pluck().get())
  expect(rows(b)).toEqual([])
  // The next pass makes up for it, though the text is the same.
  b.repo.raw.exec(`DROP TRIGGER broken; UPDATE reconciliation_jobs_v2 SET status = 'pending' WHERE kind = 'observation'`)
  drain(b)
  expect(mentioned(b)).toEqual(['paul'])
})

const feedOf = (items: string) => `<rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>T</title>${items}</channel></rss>`

test('markdown made to be slow holds up nothing; the HTML is what is read', async () => {
  const { a, b } = await connected()
  const slow = (i: number) => `${i} ${'*a '.repeat(2450)}${'b* '.repeat(2450)}`
  const feed = feedOf(Array.from({ length: 20 }, (_, i) =>
    `<item><link>https://a.test/post/${i}</link><description>&lt;a href="${HERE}/u/${i ? 'mira' : 'paul'}"&gt;x&lt;/a&gt;</description><source:markdown>${slow(i)}</source:markdown></item>`).join(''))
  const from = performance.now()
  await poll(b, a, FIREHOSE, { change: () => feed })
  expect(performance.now() - from).toBeLessThan(5000)
  expect(rows(b)).toHaveLength(20)
}, 120_000)

test('two feeds of a site, one of which gave no address at first: one mention', async () => {
  const { a, b } = await connected()
  const item = (guid: string, link: string) => feedOf(`<item><guid isPermaLink="false">${guid}</guid>${link}<description>&lt;a href="${HERE}/u/paul"&gt;x&lt;/a&gt; ${link && 'edited'}</description></item>`)
  const link = '<link>https://a.test/post/1</link>'
  await poll(b, a, '/other/users/rss.xml', { change: () => item('g1', '') })
  expect(rows(b)).toEqual([]) // no address, so nobody knows whose post it is
  await poll(b, a, '/other/users/rss.xml', { change: () => item('g1', link) })
  await poll(b, a, FIREHOSE, { change: () => item('g2', link) })
  expect(b.repo.raw.prepare(`SELECT count(*) FROM logical_items_v2`).pluck().get()).toBe(2)
  expect(rows(b)).toEqual([{ id: 'paul', gone: 0 }])
})

test('purging the source leaves no rows, also where an answer keeps the place of the post', async () => {
  const { a, b } = await connected()
  await write(a, `hi ${to('paul')}`)
  const { id } = await write(a, `hello ${to('paul')}`)
  await poll(b, a, FIREHOSE)
  expect(rows(b)).toHaveLength(2)
  const item = b.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE key = ?`).pluck().get(`https://a.test/post/${id}`) as string
  const mira = (await b.repo.getUserByHandle('mira'))!
  b.store.createLocalPost({ author: mira, content: 'an answer', replyToId: item, now: clock(), publicUrl: HERE })
  purge(b.repo.raw, `a.test${FIREHOSE}`)
  expect(b.repo.raw.prepare(`SELECT structural_tombstone FROM logical_items_v2 WHERE id = ?`).pluck().get(item)).toBe(1)
  expect(rows(b)).toEqual([])
  agree(b)
})
