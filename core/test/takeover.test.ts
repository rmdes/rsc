import { test, expect } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import type { ProjectionViewer } from '../src/logical/types.ts'
import { SHOWN_DELIVERY_SQL } from '../src/logical/projector.ts'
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

// `web` holds what each address answers, or `-> address`; a feed of everybody is an aggregate.
function reader(b: Site, web: Record<string, string>) {
  let minutes = 0
  const fetchFn = (async (url: string | URL) => {
    const answer = web[String(url)]
    if (answer?.startsWith('-> ')) return new Response(null, { status: 302, headers: { location: answer.slice(3) } })
    return answer === undefined ? new Response('', { status: 404 }) : new Response(answer)
  }) as unknown as typeof fetch
  return async (url: string, body?: string, { drain = true, pushed }: { drain?: boolean; pushed?: string } = {}) => {
    if (body !== undefined) web[url] = body
    b.repo.raw.prepare(
      `INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, ?, 'enabled', 'allowed', 'admin_federation', '2026-01-01T00:00:00.000Z')`,
    ).run(url, url, url.endsWith('/all.xml') ? 'aggregate' : 'single_publisher')
    const id = b.repo.raw.prepare(`SELECT id FROM remote_sources_v2 WHERE canonical_url = ?`).pluck().get(url) as string
    const now = () => new Date(Date.now() + ++minutes * 60_000).toISOString()
    expect(await createAcquisition({ db: b.db, lookupFn, fetchFn, now }).acquireSource(id, pushed === undefined ? { kind: 'scheduled' } : { kind: 'push', document: pushed }, undefined)).toMatchObject({ outcome: 'parsed' })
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

// ---- redirects: RSC sends /users/<old remote handle>/feed.xml on to that person's feed ----

const OLD = 'https://a.test/users/old/feed.xml'
const mentions = (b: Site) => b.repo.raw.prepare(`SELECT user_id, gone FROM mentions ORDER BY logical_item_id`).all()
const hidden = (b: Site) => b.repo.raw.prepare(`SELECT count(*) FROM logical_items_v2 WHERE hidden_at IS NOT NULL`).pluck().get()
const paul = `&lt;a href="https://rsc.test/u/paul"&gt;p&lt;/a&gt;`
function withPaul(b: Site) {
  b.repo.raw.exec(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES ('ap', 'p', 'p@mail.test', 1, '2026', '2026', 0);
    INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id, approved_at) VALUES ('paul', 'local', 'paul', 'Paul', '2026', 'ap', '2026')`)
}
// a.test and planet.test are connected both ways, by a feed that is not read here.
function mutual(b: Site) {
  for (const host of ['a.test', 'planet.test']) {
    b.repo.raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'aggregate', 'enabled', 'allowed', 'admin_federation', '2026')`).run(host, `https://${host}/users/rss.xml`)
    b.repo.raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', '2026', '2026')`).run(host)
    b.repo.raw.prepare(`INSERT INTO peer_sites (origin, mutual_at) VALUES (?, ?)`).run(`https://${host}`, new Date().toISOString())
  }
}

test.each(['first', 'second'])('an address of the site that answers from elsewhere is not verified, evil %s', async (order) => {
  const b = await makeTestApp()
  withPaul(b); mutual(b)
  const taken: Item = { guid: 'g1', link: LINK, text: `TAKEN ${paul}`, by: OLD }
  const read = reader(b, { [ANN]: feed(real), [A]: feed(real), [EVIL]: feed(taken), [OLD]: `-> ${EVIL_AUTHOR}`, [EVIL_AUTHOR]: feed(taken) })
  for (const url of order === 'first' ? [EVIL, A] : [A, EVIL]) await read(url)
  expect(verified(b)).toEqual([ANN])
  expect(shown(b)).toEqual([['hello', ANN]])
  expect(mentions(b)).toEqual([])
})

test('such an address read as a feed neither mentions nor removes, fetched or pushed', async () => {
  const b = await makeTestApp()
  withPaul(b); mutual(b)
  const web: Record<string, string> = { [ANN]: feed(real), [A]: feed(real), [OLD]: `-> ${EVIL_AUTHOR}` }
  const read = reader(b, web)
  await read(A)
  const evil = (text: string) => feed({ guid: 'g1', link: LINK, text })
  web[EVIL_AUTHOR] = evil(`x ${paul}`)
  await read(OLD)
  await read(OLD, undefined, { pushed: evil(`y ${paul}`) })
  expect(mentions(b)).toEqual([])
  web[EVIL_AUTHOR] = evil(NOTICE)
  await read(OLD)
  await read(OLD, undefined, { pushed: evil(`${NOTICE} again`) })
  expect(hidden(b)).toBe(0)
})

test('a site\'s feed of everybody that answers from elsewhere does not name authors', async () => {
  const b = await makeTestApp()
  const taken: Item = { guid: 'g1', link: LINK, text: 'TAKEN', by: EVIL_AUTHOR }
  const read = reader(b, { [A]: `-> ${EVIL}`, [EVIL]: feed(taken), [EVIL_AUTHOR]: feed(taken) })
  await read(A)
  await read(EVIL)
  expect(verified(b)).toEqual([])
})

test('a verified author feed that starts answering from elsewhere removes nothing', async () => {
  const b = await makeTestApp()
  const web: Record<string, string> = { [ANN]: feed(real), [A]: feed(real), [PLANET]: feed(theirs) }
  const read = reader(b, web)
  await read(A)
  await read(PLANET)
  web[ANN] = `-> ${EVIL_AUTHOR}`
  web[EVIL_AUTHOR] = feed({ ...real, text: NOTICE })
  await read(ANN)
  expect(hidden(b)).toBe(0)
})

test('a redirect within the site changes nothing: another path, http, www.', async () => {
  for (const target of ['https://a.test/feeds/ann.xml', 'http://a.test/ann.xml', 'https://www.a.test/ann.xml']) {
    const b = await makeTestApp()
    withPaul(b); mutual(b)
    const post = { ...real, text: `hello ${paul}` }
    const web: Record<string, string> = { [ANN]: `-> ${target}`, [target]: feed(post), [PLANET]: feed({ ...theirs }), [A]: feed({ ...post, text: 'hello' }) }
    const read = reader(b, web)
    await read(A)
    expect(verified(b), target).toEqual([ANN])
    expect(mentions(b)).toEqual([{ user_id: 'paul', gone: 0 }])
    await read(ANN, undefined, { pushed: feed({ ...post, text: NOTICE }) })
    expect(river(b)).toEqual([])
    expect(mentions(b)).toEqual([{ user_id: 'paul', gone: 1 }])
  }
})

test('a removal that is the first thing verification reads hides the item at once', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [ANN]: feed({ ...real, text: NOTICE }) })
  await read(PLANET, feed(theirs))
  expect(verified(b)).toEqual([ANN])
  expect(hidden(b)).toBe(1)
  expect(b.repo.raw.prepare(`SELECT kind FROM logical_journal_v2 ORDER BY sequence DESC LIMIT 1`).pluck().get()).toBe('upsert')
})

test('an author copy that removes several items takes the mentions of all', async () => {
  const b = await makeTestApp()
  withPaul(b); mutual(b)
  const read = reader(b, { [ANN]: feed(real), [A]: feed({ ...real, text: `hello ${paul}` }), [PLANET]: feed({ ...theirs, text: `hello ${paul}` }) })
  await read(PLANET)
  await read(A)
  expect(mentions(b)).toHaveLength(2)
  await read(ANN, feed({ ...real, text: `${NOTICE} ${paul}` }))
  expect(hidden(b)).toBe(2)
  expect(mentions(b)).toEqual([{ user_id: 'paul', gone: 1 }, { user_id: 'paul', gone: 1 }])
})

test('a verified copy read through a redirect stays one of elsewhere when its ordinary job runs', async () => {
  const b = await makeTestApp()
  const web: Record<string, string> = { [OLD]: `-> ${EVIL_AUTHOR}`, [EVIL_AUTHOR]: feed({ guid: 'g1', link: LINK, text: 'x' }) }
  const read = reader(b, web)
  const noAddress = feed({ guid: 'g1', text: 'x', by: OLD })
  await read('https://one.test/all.xml', noAddress)
  expect(verified(b)).toEqual([OLD])
  web[EVIL_AUTHOR] = feed({ guid: 'g1', link: LINK, text: NOTICE })
  await read('https://two.test/all.xml', noAddress) // checks again, which overwrites the copy
  expect(b.repo.raw.prepare(`SELECT count(*) FROM observation_versions_v2 WHERE CAST(canonical_material AS TEXT) LIKE '%was removed%'`).pluck().get()).toBe(1)
  expect(hidden(b)).toBe(0)
})

test('a site read honestly once does not name authors after its address sends on to another site', async () => {
  const b = await makeTestApp()
  const taken: Item = { guid: 'g1', link: LINK, text: 'TAKEN', by: EVIL_AUTHOR }
  const web: Record<string, string> = { [A]: feed(real), [ANN]: feed(real), [EVIL]: feed(taken), [EVIL_AUTHOR]: feed(taken) }
  const read = reader(b, web)
  await read(A)
  await read(A, `-> ${EVIL}`)
  expect(river(b)).toHaveLength(1)
  expect(verified(b)).toEqual([ANN])
  expect(shown(b)).toEqual([['hello', ANN]])
})

// --- whose text, author and name are shown ---

// A feed with a name of its own; `by` items name their author Ann.
const named = (title: string, ...items: Item[]) => feed(...items).replace('<title>T<', `<title>${title}<`).replaceAll('>Name<', '>Ann<')
const COPY = 'https://evil.test/copy.xml' // an ordinary feed that a member follows
const everybody = named('All of A', real)
const forged = named('Mallory', { guid: 'x', link: LINK, text: 'FORGED' })
const seen = (b: Site) => river(b).map((i) => [i.content, i.selectedAuthor.displayName])
// The same choice made in SQL, and the stored hint.
const chosen = (b: Site) => b.repo.raw.prepare(
  `SELECT (SELECT s.canonical_url FROM deliveries_v2 d JOIN remote_sources_v2 s ON s.id = d.source_id WHERE d.id = ${SHOWN_DELIVERY_SQL}) AS bySql,
          (SELECT s.canonical_url FROM deliveries_v2 d JOIN remote_sources_v2 s ON s.id = d.source_id WHERE d.id = li.selected_delivery_id) AS hint
   FROM logical_items_v2 li WHERE li.origin = 'remote'`).all() as { bySql: string; hint: string }[]

const orders = [[A, COPY], [COPY, A], [A, COPY, A], [COPY, A, COPY], [ANN, COPY], [COPY, ANN], [A, ANN, COPY], [COPY, A, ANN], [ANN, COPY, A]]
test.each(orders.flatMap((order) => [[order, true], [order, false]] as const))('the post as its own site has it, not a stranger\'s copy: %j, author feed there: %s', async (order, up) => {
  const b = await makeTestApp()
  const read = reader(b, { [A]: everybody, [COPY]: forged, ...(up || order.includes(ANN) ? { [ANN]: named('Ann', real) } : {}) })
  for (const url of order) await read(url)
  expect(seen(b)).toEqual([['hello', 'Ann']])
  expect(river(b)[0]!.selectedAuthor).not.toMatchObject({ canonicalFeedUrl: COPY })
  for (const { bySql, hint } of chosen(b)) expect([bySql, bySql]).toEqual([hint, expect.stringContaining('https://a.test/')])
})

test('a feed of everybody that names nobody: the site is the name, not the stranger', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [COPY]: forged, [A]: named('All of A', { ...real, by: undefined }) })
  await read(A); await read(COPY)
  expect(seen(b)).toEqual([['hello', 'All of A']])
})

test('later changes: the own site\'s edit shows, the stranger\'s does not', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [COPY]: forged })
  await read(A, everybody); await read(COPY)
  await read(COPY, forged.replace('FORGED', 'FORGED AGAIN'))
  expect(seen(b)).toEqual([['hello', 'Ann']])
  await read(A, everybody.replace('hello', 'hello, edited'))
  expect(seen(b)).toEqual([['hello, edited', 'Ann']])
})

test('an address of the site that sends on to the stranger is not the site', async () => {
  const b = await makeTestApp()
  const OLD = 'https://a.test/users/old/feed.xml'
  const read = reader(b, { [A]: everybody, [COPY]: forged, [OLD]: `-> ${COPY}` })
  await read(OLD); await read(A)
  expect(seen(b)).toEqual([['hello', 'Ann']])
})

test('still so when the fetches of long ago are forgotten', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [A]: everybody, [COPY]: forged })
  await read(A); await read(A); await read(COPY)
  // What is not needed any more goes: here every run no version came with.
  b.repo.raw.pragma('foreign_keys = OFF')
  b.repo.raw.prepare(`DELETE FROM acquisition_runs_v2 WHERE id NOT IN (SELECT run_id FROM observation_versions_v2)`).run()
  expect(seen(b)).toEqual([['hello', 'Ann']])
})

test('posts whose own site is not read, or is blocked, show as before', async () => {
  const b = await makeTestApp()
  const news = named('News', { guid: 'n', link: LINK, text: 'a summary' })
  const read = reader(b, { [COPY]: news, [A]: everybody })
  await read(COPY)
  expect(seen(b)).toEqual([['a summary', 'News']])
  await read(A)
  expect(seen(b)).toEqual([['hello', 'Ann']])
  b.repo.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked' WHERE canonical_url IN (?, ?)`).run(A, ANN)
  expect(seen(b)).toEqual([['a summary', 'News']])
})

// An address of the site that passes over the stranger's server and comes back.
const OVER = { 'https://a.test/users/old/feed.xml': '-> https://evil.test/go', 'https://evil.test/go': '-> https://a.test/users/ann/extra.xml', 'https://a.test/users/ann/extra.xml': named('Ann', { guid: 'other', link: 'https://a.test/post/2', text: 'something else', by: ANN }) }
const OLD_HANDLE = 'https://a.test/users/old/feed.xml'
const post1 = (b: Site) => river(b).filter((i) => i.permalink === LINK).map((i) => [i.content, i.selectedAuthor.displayName])

test('every stop of a redirect must be on the site: a document pushed there shows nothing and removes nothing', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [A]: everybody, ...OVER })
  await read(OLD_HANDLE)
  await read(OLD_HANDLE, undefined, { pushed: forged })
  expect(post1(b)).toEqual([['FORGED', 'Mallory']]) // nobody has read the site yet
  await read(A)
  expect(post1(b)).toEqual([['hello', 'Ann']])
  await read(OLD_HANDLE, undefined, { pushed: named('Mallory', { guid: 'x', link: LINK, text: NOTICE }) })
  expect(post1(b)).toEqual([['hello', 'Ann']])
})

test('nor does it name an author', async () => {
  const b = await makeTestApp()
  const read = reader(b, { ...OVER, [EVIL]: named('E', { guid: 'x', link: LINK, text: 'TAKEN', by: OLD_HANDLE }), 'https://a.test/users/ann/extra.xml': named('Ann', real) })
  await read(EVIL)
  expect(verified(b)).toEqual([])
})

test('a stranger\'s name does not stand in for a feed without a title elsewhere', async () => {
  const b = await makeTestApp()
  const HOSTED = 'https://feeds.test/a.xml'
  const read = reader(b, { [HOSTED]: feed({ ...real, by: undefined }).replace('<title>T</title>', ''), [COPY]: forged })
  await read(HOSTED); await read(COPY)
  expect(seen(b)).toEqual([['hello', 'feeds.test']])
})
