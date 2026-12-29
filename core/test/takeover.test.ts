import { test, expect } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import type { ProjectionViewer } from '../src/logical/types.ts'
import { makeTestApp } from './approval-helper.ts'

// Whose copy of a post may become the verified one, and who may remove it. The feeds are
// written by hand and go through the real fetch, drain and verification.

type Site = Awaited<ReturnType<typeof makeTestApp>>
const ANON: ProjectionViewer = { localAccountId: null, activeSourceIds: [] }
const ANN = 'https://a.test/users/ann/feed.xml'
const NOTICE = 'This post was removed by its author.'
const lookupFn = async () => [{ address: '93.184.216.34' }]

interface Item { guid: string; link?: string; text: string; by?: string }
const feed = (...items: Item[]) => `<rss version="2.0"><channel><title>T</title>${items.map((i) =>
  `<item><guid isPermaLink="false">${i.guid}</guid>${i.link ? `<link>${i.link}</link>` : ''}<description>${i.text}</description>${i.by ? `<source url="${i.by}">Name</source>` : ''}</item>`).join('')}</channel></rss>`

// `web` holds what each address answers; a feed of everybody is an aggregate.
function reader(b: Site, web: Record<string, string>) {
  let minutes = 0
  const fetchFn = (async (url: string | URL) => (web[String(url)] === undefined ? new Response('', { status: 404 }) : new Response(web[String(url)]))) as unknown as typeof fetch
  return async (url: string, body?: string, { drain = true } = {}) => {
    if (body !== undefined) web[url] = body
    b.repo.raw.prepare(
      `INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, ?, 'enabled', 'allowed', 'admin_federation', '2026-01-01T00:00:00.000Z')`,
    ).run(url, url, url.endsWith('/all.xml') ? 'aggregate' : 'single_publisher')
    const id = b.repo.raw.prepare(`SELECT id FROM remote_sources_v2 WHERE canonical_url = ?`).pluck().get(url) as string
    const now = () => new Date(Date.now() + ++minutes * 60_000).toISOString()
    expect(await createAcquisition({ db: b.db, lookupFn, fetchFn, now }).acquireSource(id, { kind: 'scheduled' }, undefined)).toMatchObject({ outcome: 'parsed' })
    if (!drain) return
    const { runVerificationBatch } = createVerificationRunner({ db: b.db, store: b.store, lookupFn, fetchFn })
    await drainReconciliationAsync({ store: b.store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  }
}
const river = (b: Site) => b.store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: ANON })).timeline
const shown = (b: Site) => river(b).map((i) => [i.content, i.selectedAuthor.kind === 'remote_publisher' ? i.selectedAuthor.canonicalFeedUrl : null])
const verified = (b: Site) => b.repo.raw.prepare(`SELECT s.canonical_url FROM publisher_claims_v2 c JOIN remote_sources_v2 s ON s.id = c.source_id WHERE c.evidence_level = 'verified_origin'`).pluck().all()

const A = 'https://a.test/all.xml'
const EVIL = 'https://evil.test/all.xml'
const EVIL_AUTHOR = 'https://evil.test/feed.xml'
const LINK = 'https://a.test/post/1'
const real: Item = { guid: LINK, link: LINK, text: 'hello', by: ANN }

test.each([
  ['permalink', 'g1', 'first'], ['permalink', 'g1', 'second'], ['guid', LINK, 'first'], ['guid', LINK, 'second'],
])('a feed that names itself as author of another site\'s post is not verified: by %s (%s), %s', async (_by, guid, order) => {
  const b = await makeTestApp()
  const taken: Item = { guid, link: LINK, text: 'TAKEN', by: EVIL_AUTHOR }
  const read = reader(b, { [ANN]: feed(real), [EVIL_AUTHOR]: feed(guid === LINK ? { ...taken, link: undefined } : taken), [EVIL]: feed(taken) })
  if (order === 'first') await read(EVIL)
  await read(A, feed(real))
  if (order === 'second') await read(EVIL)
  expect(river(b)).toHaveLength(1)
  expect(verified(b)).toEqual([ANN])
  expect(shown(b)).toEqual([['hello', ANN]])
})

test('the honest pair, the feed of everybody and the author\'s own, in both orders', async () => {
  for (const order of [[A, ANN], [ANN, A]]) {
    const b = await makeTestApp()
    const read = reader(b, { [ANN]: feed(real), [A]: feed(real) })
    for (const url of order) await read(url)
    expect(river(b)).toHaveLength(1)
    expect(shown(b)).toEqual([['hello', ANN]])
  }
})

test('a verified author from before this rule stays', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [ANN]: feed(real) })
  await read(PLANET, feed({ ...theirs, link: OWN }))
  b.repo.raw.prepare(`UPDATE logical_identity_keys_v2 SET key = 'https://elsewhere.test/1' WHERE kind = 'permalink'`).run()
  await read(PLANET, feed({ ...theirs, link: OWN, text: 'edited' }))
  expect(verified(b)).toEqual([ANN])
})

// ---- planets: sites that publish what others wrote --------------------------

const PLANET = 'https://planet.test/all.xml'
const RELAY = 'https://relay.test/all.xml'
const OWN = 'https://planet.test/1'
const theirs: Item = { guid: LINK, link: OWN, text: 'hello', by: ANN }

test('a planet may say who wrote what it publishes under its own address; the author can remove that', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [ANN]: feed(real) })
  await read(PLANET, feed(theirs))
  expect(verified(b)).toEqual([ANN])
  await read(ANN, feed({ ...real, text: NOTICE }))
  expect(river(b)).toEqual([])
})

test('the author removes the post on their own site and on the planet at once, whichever came first', async () => {
  for (const order of [[A, PLANET], [PLANET, A]]) {
    const b = await makeTestApp()
    const read = reader(b, { [ANN]: feed(real), [A]: feed(real), [PLANET]: feed(theirs) })
    for (const url of order) await read(url)
    expect(river(b)).toHaveLength(2)
    const { cursor } = b.repo.raw.prepare(`SELECT max(sequence) AS cursor FROM logical_journal_v2`).get() as { cursor: number }
    await read(ANN, feed({ ...real, text: NOTICE }))
    expect(river(b)).toEqual([])
    expect(b.repo.raw.prepare(`SELECT count(DISTINCT logical_item_id) FROM logical_journal_v2 WHERE sequence > ? AND kind = 'upsert'`).pluck().get(cursor)).toBe(2)
  }
})

test('the planet\'s word counts though a relay named the author first, and only the planet\'s', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [ANN]: feed(real) })
  await read(RELAY, feed(theirs))
  expect(verified(b)).toEqual([])
  await read(PLANET, feed(theirs))
  expect(river(b)).toHaveLength(1)
  expect(verified(b)).toEqual([ANN])
  expect(b.repo.raw.prepare(`SELECT count(*) FROM verification_checks_v2`).pluck().get()).toBe(1)
})

test('the relay and the planet waiting in one drain', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [ANN]: feed(real) })
  await read(RELAY, feed(theirs), { drain: false })
  await read(PLANET, feed(theirs))
  expect(verified(b)).toEqual([ANN])
})

test('a failed check is repeated once for the planet\'s word, not for every edit', async () => {
  const b = await makeTestApp()
  const web: Record<string, string> = { [ANN]: feed() }
  const read = reader(b, web)
  await read(RELAY, feed(theirs))
  await read(PLANET, feed(theirs))
  const jobs = () => b.repo.raw.prepare(`SELECT count(*) FROM reconciliation_jobs_v2 WHERE kind = 'verification'`).pluck().get()
  expect(jobs()).toBe(2)
  await read(RELAY, feed({ ...theirs, text: 'again' }))
  await read(PLANET, feed({ ...theirs, text: 'again' }))
  expect(jobs()).toBe(2)
  expect(verified(b)).toEqual([])
})

test('www. is the same host: for joining and for removing', async () => {
  const www = 'https://www.a.test/feed.xml'
  const b = await makeTestApp()
  const read = reader(b, { [www]: feed({ ...real, by: undefined }) })
  await read(PLANET, feed({ ...real, by: www }))
  expect(verified(b)).toEqual([www])
  const c = await makeTestApp()
  const readC = reader(c, {})
  await readC(PLANET, feed(real))
  await readC('https://www.a.test/all.xml', feed({ ...real, text: NOTICE }))
  expect(river(c)).toEqual([])
})

test('accepted: an author feed on a third host is not joined, the planet\'s copy stays', async () => {
  const b = await makeTestApp()
  const elsewhere = 'https://feeds.host.test/ann'
  const read = reader(b, { [elsewhere]: feed({ ...real, text: 'from the feed', by: undefined }) })
  await read(PLANET, feed({ ...real, by: elsewhere }))
  expect(verified(b)).toEqual([])
  expect(shown(b)).toEqual([['hello', null]]) // the planet's copy, no author feed
})

test('a feed that names itself as author cannot remove another site\'s post', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [ANN]: feed(real) })
  await read(A, feed(real))
  const link = (l: string, text: string) => feed({ guid: 'g1', link: l, text, by: EVIL_AUTHOR })
  await read(EVIL_AUTHOR, link(LINK, 'x'))
  await read(EVIL, link(LINK, 'x'))
  for (const url of [EVIL, EVIL_AUTHOR]) {
    await read(url, link('https://evil.test/1', 'x'))
    await read(url, link('https://evil.test/1', NOTICE))
    await read(url, link(LINK, NOTICE))
  }
  expect(b.repo.raw.prepare(`SELECT count(*) FROM logical_items_v2 WHERE hidden_at IS NOT NULL`).pluck().get()).toBe(0)
})
