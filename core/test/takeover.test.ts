import { test, expect } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { adoptOrphans, claimOrphanWork } from '../src/logical/threading.ts'
import { MIGRATIONS } from '../src/storage/sqlite.ts'
import type { ProjectionViewer } from '../src/logical/types.ts'
import { makeTestApp } from './approval-helper.ts'

// One site, one post: entries are the same post only if they have the same link and come from
// /users/ feeds of the same site. What anybody else writes about a link never touches it. The
// feeds are written by hand and go through the real fetch, drain and verification.

type Site = Awaited<ReturnType<typeof makeTestApp>>
const ANON: ProjectionViewer = { localAccountId: null, activeSourceIds: [] }
const ANN = 'https://a.test/users/ann/feed.xml'
const NOTICE = 'This post was removed by its author.'
const lookupFn = async () => [{ address: '93.184.216.34' }]

interface Item { guid: string; link?: string; text: string; by?: string; date?: string; answers?: string }
const feed = (...items: Item[]) => `<rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>T</title>${items.map((i) =>
  `<item><guid isPermaLink="false">${i.guid}</guid>${i.link ? `<link>${i.link}</link>` : ''}<description>${i.text}</description>${i.date ? `<pubDate>${new Date(i.date).toUTCString()}</pubDate>` : ''}${i.answers ? `<source:inReplyTo>${i.answers}</source:inReplyTo>` : ''}${i.by ? `<source url="${i.by}">Name</source>` : ''}</item>`).join('')}</channel></rss>`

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

const A = 'https://a.test/users/all.xml'
const EVIL = 'https://evil.test/users/all.xml'
const EVIL_AUTHOR = 'https://evil.test/feed.xml'
const LINK = 'https://a.test/post/1'
const real: Item = { guid: LINK, link: LINK, text: 'hello', by: ANN }

const P1 = 'https://a.test/post/p1', P2 = 'https://a.test/post/p2'
const parents = [P1, P2].map((link): Item => ({ guid: link, link, text: link, by: ANN, date: '2025-01-01T00:00:00Z' }))
const dated: Item = { ...real, date: '2025-06-01T00:00:00Z', answers: P1 }
const lie: Item = { guid: 'x', link: LINK, text: 'FORGED', by: EVIL_AUTHOR, date: '2025-12-01T00:00:00Z', answers: P2 }
const COPY = 'https://evil.test/copy.xml' // an ordinary feed that a member follows
const PLANET = 'https://planet.test/users/all.xml'
const PARENTS = 'https://a.test/users/parents/all.xml'
// The post that LINK means, as people see it.
const post = (b: Site) => {
  const id = b.repo.raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(LINK) as string
  const i = b.store.snapshot((tx) => tx.projectItem(id, ANON))
  const parent = i?.parentLogicalItemId ? b.store.snapshot((tx) => tx.projectItem(i.parentLogicalItemId!, ANON))?.permalink : null
  return i && { text: i.content, author: i.selectedAuthor.kind === 'remote_publisher' ? i.selectedAuthor.canonicalFeedUrl : null, date: i.publishedAt, parent }
}
const all = (b: Site) => (b.repo.raw.prepare(`SELECT id FROM logical_items_v2`).pluck().all() as string[]).map((id) => b.store.snapshot((tx) => tx.projectItem(id, ANON)))
function adopt(b: Site) {
  for (let c; (c = b.db.write((tx) => claimOrphanWork(tx)));) b.db.write((tx) => adoptOrphans(tx, { claim: c!, now: new Date().toISOString(), limit: 100 }))
}
const count = (b: Site) => b.repo.raw.prepare(`SELECT count(*) FROM logical_items_v2 WHERE origin = 'remote'`).pluck().get()

test('the two feeds of one site give one post, in both orders', async () => {
  const PROFILE = 'https://a.test/u/ann/feed.xml' // the same feed, as the profile page names it
  for (const order of [[A, ANN], [ANN, A], [ANN, A.replace('a.test', 'www.a.test')], [A, PROFILE], [PROFILE, A]]) {
    const b = await makeTestApp()
    const read = reader(b, { [ANN]: feed(real), [A]: feed(real), 'https://www.a.test/users/all.xml': feed(real), [PROFILE]: feed(real) })
    for (const url of order) await read(url)
    expect(river(b)).toHaveLength(1)
    expect(shown(b).map(([text]) => text)).toEqual(['hello'])
    if (!order.includes(PROFILE)) expect(shown(b)).toEqual([['hello', ANN]])
  }
})

test.each([EVIL, COPY, PLANET].flatMap((from) => [[from, 'first'], [from, 'second']]))('another entry with the same link, from %s, %s: a post of its own that changes nothing about the first', async (from, order) => {
  const b = await makeTestApp()
  const read = reader(b, { [PARENTS]: feed(...parents), [ANN]: feed(dated), [from]: feed(lie), [EVIL_AUTHOR]: feed(lie) })
  await read(PARENTS)
  if (order === 'first') await read(from)
  await read(A, feed(dated))
  if (order === 'second') await read(from)
  const site = { text: 'hello', author: ANN, date: '2025-06-01T00:00:00.000Z', parent: P1 }
  expect(post(b)).toEqual(site)
  expect(count(b)).toBe(4) // two parents, the post, the entry
  expect(all(b).map((i) => i?.content)).toContain('FORGED') // under the parent it names, as any answer
  await read(from, feed({ ...lie, text: 'FORGED AGAIN' }))
  await read(from, feed({ ...lie, text: NOTICE }))
  expect(post(b)).toEqual(site)
  await read(A, feed({ ...dated, text: NOTICE })); await read(ANN, feed({ ...dated, text: NOTICE }))
  expect(post(b)).toBeUndefined()
})

test('two feeds of a site that is no RSC site: two posts, but one feed shows an entry once whatever its id', async () => {
  const b = await makeTestApp()
  const read = reader(b, {})
  const story: Item = { guid: 'g1', link: 'https://news.test/1', text: 'story' }
  await read('https://hn.test/newest', feed(story)); await read('https://hn.test/frontpage', feed(story))
  await read('https://hn.test/newest', feed({ ...story, guid: 'g2' }))
  expect(river(b)).toHaveLength(2)
})

test('a reply finds its parent in its own feed, whatever site the link is on', async () => {
  const b = await makeTestApp()
  const read = reader(b, {})
  const root: Item = { guid: 'g1', link: 'https://elsewhere.test/1', text: 'root' }
  const reply: Item = { guid: 'g2', link: 'https://chat.test/2', text: 'reply', answers: 'https://elsewhere.test/1' }
  await read('https://chat.test/users/all.xml', feed(root, reply))
  adopt(b)
  expect(river(b).map((i) => [i.content, i.conversationReplyCount])).toEqual([['root', 1]])
  // but one from another site only the post of the link's own site: here there is none
  await read('https://x.test/feed', feed({ guid: 'g3', link: 'https://x.test/3', text: 'other', answers: 'https://elsewhere.test/1' }))
  adopt(b)
  expect(river(b).map((i) => i.content).sort()).toEqual(['other', 'root'])
})

test('a feed that names itself or somebody as author of another site\'s post is not believed', async () => {
  for (const by of [EVIL_AUTHOR, ANN]) {
    const b = await makeTestApp()
    const read = reader(b, { [ANN]: feed(real), [EVIL_AUTHOR]: feed({ ...lie, link: LINK }) })
    await read(PLANET, feed({ ...lie, by }))
    expect(verified(b)).toEqual([])
  }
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

test.each(['first', 'second'])('an address of the site that answers from elsewhere is not the site, evil %s', async (order) => {
  const b = await makeTestApp()
  withPaul(b); mutual(b)
  const taken: Item = { guid: 'g1', link: LINK, text: `TAKEN ${paul}`, by: OLD }
  const read = reader(b, { [ANN]: feed(real), [A]: feed(real), [OLD]: `-> ${EVIL_AUTHOR}`, [EVIL_AUTHOR]: feed(taken) })
  for (const url of order === 'first' ? [OLD, A] : [A, OLD]) await read(url)
  expect(verified(b)).toEqual([ANN])
  expect(post(b)).toMatchObject({ text: 'hello', author: ANN })
  expect(mentions(b)).toEqual([])
  await read(OLD, undefined, { pushed: feed({ ...taken, text: NOTICE }) })
  expect(post(b)).toMatchObject({ text: 'hello', author: ANN })
})

test('a feed that starts to answer from another site changes nothing about the posts it shared', async () => {
  // straight there, and by way of there and back: it may have answered itself in between
  for (const hops of [{ [ANN]: `-> ${EVIL_AUTHOR}` }, { [ANN]: '-> https://evil.test/go', 'https://evil.test/go': `-> https://a.test/users/ann/extra.xml` }]) {
    const b = await makeTestApp()
    withPaul(b); mutual(b)
    const web: Record<string, string> = { [ANN]: feed(real), [A]: feed(real) }
    const read = reader(b, web)
    await read(A)
    await read(ANN)
    Object.assign(web, hops)
    for (const text of ['TAKEN', `TAKEN ${paul}`, NOTICE]) {
      web[EVIL_AUTHOR] = web['https://a.test/users/ann/extra.xml'] = feed({ ...real, text })
      await read(ANN)
      await read(ANN, undefined, { pushed: feed({ ...real, text: `${text} pushed` }) })
      expect(post(b)).toMatchObject({ text: 'hello', author: ANN })
    }
    expect(count(b)).toBe(1)
    expect(mentions(b)).toEqual([])
  }
})

test('a redirect within the site changes nothing: another path, http, www.', async () => {
  for (const target of ['https://a.test/feeds/ann.xml', 'http://a.test/ann.xml', 'https://www.a.test/ann.xml']) {
    const b = await makeTestApp()
    withPaul(b); mutual(b)
    const said = { ...real, text: `hello ${paul}` }
    const read = reader(b, { [ANN]: `-> ${target}`, [target]: feed(said), [A]: feed({ ...said, text: 'hello' }) })
    await read(A)
    expect(verified(b), target).toEqual([ANN])
    expect(mentions(b)).toEqual([{ user_id: 'paul', gone: 0 }])
    await read(ANN, undefined, { pushed: feed({ ...said, text: NOTICE }) })
    expect(river(b)).toEqual([])
    expect(mentions(b)).toEqual([{ user_id: 'paul', gone: 1 }])
  }
})

test('a removal that is the first thing verification reads hides the post at once', async () => {
  const b = await makeTestApp()
  const read = reader(b, { [ANN]: feed({ ...real, text: NOTICE }) })
  await read(A, feed(real))
  expect(verified(b)).toEqual([ANN])
  expect(hidden(b)).toBe(1)
  expect(b.repo.raw.prepare(`SELECT kind FROM logical_journal_v2 ORDER BY sequence DESC LIMIT 1`).pluck().get()).toBe('upsert')
})

test('the feed of somebody who moved: edits and answers there arrive, also after the upgrade', async () => {
  const b = await makeTestApp()
  const root: Item = { guid: 'r', link: 'https://new.test/post/1', text: 'root' }
  const reply: Item = { guid: 's', link: 'https://new.test/post/2', text: 'reply', answers: 'https://new.test/post/1' }
  const web: Record<string, string> = { [OLD]: '-> https://new.test/feed.xml', 'https://new.test/feed.xml': feed(reply) }
  const read = reader(b, web)
  await read(OLD)
  web['https://new.test/feed.xml'] = feed(reply, root)
  await read(OLD)
  adopt(b)
  expect(river(b).map((i) => [i.content, i.conversationReplyCount])).toEqual([['root', 1]])
  b.repo.raw.prepare(`UPDATE logical_identity_keys_v2 SET kind = 'permalink' WHERE kind LIKE 'permalink:%'`).run()
  for (const statement of MIGRATIONS[31]) b.repo.raw.exec(statement)
  web['https://new.test/feed.xml'] = feed(reply, { ...root, text: 'edited' })
  await read(OLD)
  expect(river(b).map((i) => i.content)).toEqual(['edited'])
})

test('an entry that answers the page it links to goes below that page\'s post, whichever came first', async () => {
  for (const order of [[COPY, A], [A, COPY]]) {
    const b = await makeTestApp()
    const read = reader(b, { [COPY]: feed({ guid: 'x', link: LINK, text: 'I agree', answers: LINK }), [A]: feed(real) })
    for (const url of order) await read(url)
    adopt(b)
    expect(river(b).map((i) => [i.content, i.conversationReplyCount])).toEqual([['hello', 1]])
  }
})

// --- the upgrade: posts that were joined by link alone ---

test('version 32 gives the posts that are here their new keys and changes nothing else', async () => {
  const b = await makeTestApp()
  const raw = b.repo.raw
  const read = reader(b, { [ANN]: feed(dated), [COPY]: feed(lie) })
  await read(PARENTS, feed(...parents)); await read(A, feed(dated)); await read(COPY)
  // as version 31 had it: one plain key for each link, held by whoever came first
  const story = { guid: 's', link: 'https://news.test/1', text: 'story' }
  await read('https://hn.test/newest', feed(story))
  const [copy, hn] = [COPY, 'https://hn.test/newest'].map((u) => raw.prepare(`SELECT k.logical_item_id FROM logical_identity_keys_v2 k JOIN deliveries_v2 d ON d.id = k.key JOIN remote_sources_v2 s ON s.id = d.source_id WHERE k.kind = 'delivery' AND s.canonical_url = ?`).pluck().get(u) as string)
  const mine = raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(LINK) as string
  raw.prepare(`UPDATE logical_identity_keys_v2 SET logical_item_id = ? WHERE kind = 'delivery' AND logical_item_id = ?`).run(mine, copy)
  raw.prepare(`UPDATE publisher_claims_v2 SET logical_item_id = ? WHERE logical_item_id = ?`).run(mine, copy)
  raw.prepare(`DELETE FROM logical_identity_keys_v2 WHERE kind LIKE 'permalink:%'`).run()
  raw.prepare(`INSERT INTO logical_identity_keys_v2 (kind, key, logical_item_id) VALUES ('permalink', 'https://news.test/1', ?)`).run(hn)
  const items = () => raw.prepare(`SELECT id, timeline_sort_at, parent_state, parent_logical_item_id, selected_delivery_id, hidden_at FROM logical_items_v2 ORDER BY id`).all()
  const [before, seen] = [items(), river(b)]
  for (let n = 0; n < 2; n++) for (const statement of MIGRATIONS[31]) raw.exec(statement) // twice: "Going back" in RUNNING.md
  expect(items()).toEqual(before)
  expect(river(b)).toEqual(seen)
  const keys = (id: string) => raw.prepare(`SELECT kind FROM logical_identity_keys_v2 WHERE logical_item_id = ? AND kind LIKE 'permalink%' ORDER BY kind`).pluck().all(id)
  expect(keys(mine)).toEqual(['permalink', 'permalink:a.test', `permalink:${COPY}`])
  expect(keys(hn)).toEqual(['permalink:https://hn.test/newest'])
  await read(A, feed({ ...dated, text: 'edited' }), { drain: true })
  expect(count(b)).toBe(5)
})
