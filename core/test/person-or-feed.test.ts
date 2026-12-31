import { test, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import type { SelectedAuthor } from '../src/logical/types.ts'
import { purge } from './purge-helper.ts'

const T = '2026-07-01T00:00:00.000Z'
type Remote = Extract<SelectedAuthor, { kind: 'remote_publisher' }>
type Answer = string | { status: number; url?: string }

async function setup() {
  const { raw } = await createSqliteRepository(':memory:')
  const db = createDatabaseContext(raw)
  const store = createLogicalStore(db)
  const answers = new Map<string, Answer>()
  const engine = createAcquisition({
    db, lookupFn: async () => [{ address: '93.184.216.34' }],
    fetchFn: (async (input: string | URL | Request) => {
      const a = answers.get(String(input)) ?? { status: 404 }
      return typeof a === 'string' ? new Response(a) : new Response(null, { status: a.status, headers: a.url ? { location: a.url } : {} })
    }) as typeof fetch,
  })
  return {
    raw,
    source(url: string, { mode = 'single_publisher', approved = false } = {}) {
      raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, ?, 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, mode, T)
      if (approved) raw.prepare(`INSERT INTO federation_relationships_v2 (source_id, status, created_at, updated_at) VALUES (?, 'approved', ?, ?)`).run(url, T, T)
    },
    async poll(url: string, answer: Answer) {
      answers.set(url, answer)
      await engine.acquireSource(url, { kind: 'scheduled' })
      drainReconciliation({ store, now: () => new Date().toISOString() })
    },
    async push(url: string, document: string) {
      await engine.acquireSource(url, { kind: 'push', document })
      drainReconciliation({ store, now: () => new Date().toISOString() })
    },
    member(handle: string, link: string, { verified = true, approved = true, anon = 0, avatar = null as string | null } = {}) {
      raw.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, ?, ?, 1, ?, ?, ?)`).run(`auth-${handle}`, handle, `${handle}@x.test`, T, T, anon)
      raw.prepare(`INSERT INTO users (id, kind, handle, display_name, created_at, auth_user_id, approved_at) VALUES (?, 'local', ?, ?, ?, ?, ?)`).run(handle, handle, `${handle} here`, T, `auth-${handle}`, approved ? T : null)
      raw.prepare(`INSERT INTO profiles (user_id, bio, role, pronouns, place, updated_at, picture_version) VALUES (?, '', '', '', '', ?, ?)`).run(handle, T, avatar)
      raw.prepare(`INSERT INTO profile_links (user_id, position, url, verified_at) VALUES (?, 0, ?, ?)`).run(handle, link, verified ? T : null)
    },
    people(origin: string, people: { handle: string; displayName: string; avatar?: string }[], at = new Date().toISOString()) {
      const list = people.map((p) => ({ avatar: null, bio: '', link: null, verified: false, place: '', ...p }))
      raw.prepare(`INSERT OR REPLACE INTO peer_sites (origin, mutual_at, people_at, people) VALUES (?, ?, ?, ?)`).run(origin, at, at, JSON.stringify(list))
    },
    logos: () => raw.prepare(`SELECT logo FROM source_about WHERE logo IS NOT NULL`).pluck().all(),
    about: () => raw.prepare(`SELECT logo, several_authors FROM source_about`).raw().all(),
    authors: () => store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: { localAccountId: null } })).timeline.map((i) => i.selectedAuthor as Remote),
  }
}
const item = (guid: string, extra = '') => `<item><guid isPermaLink="false">${guid}</guid><title>t</title><description>d</description>${extra}</item>`
const by = (name: string, url: string) => `<source url="${url}">${name}</source>`
const rss = (items: string, channel = '') => `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>The feed</title>${channel}${items}</channel></rss>`

const PEER = 'https://peer.test'
const ALL = `${PEER}/users/rss.xml`
const PAUL = `${PEER}/users/paul/feed.xml`

// --- a member of a connected site -------------------------------------------

test('a member of a connected site is a person, with name and picture from the list of its people', async () => {
  const t = await setup()
  t.source(ALL, { mode: 'aggregate', approved: true })
  t.source(PAUL)
  await t.poll(ALL, rss(item('1', by('paul', PAUL))))
  await t.poll(PAUL, rss(item('1')))
  t.people(PEER, [{ handle: 'paul', displayName: 'Paul P.', avatar: '0123456789abcdef' }])
  const authors = t.authors()
  expect(authors).toHaveLength(1)
  expect(authors[0]).toMatchObject({
    canonicalFeedUrl: PAUL, logo: null,
    person: { name: 'Paul P.', handle: 'paul', site: 'peer.test', picture: `${PEER}/u/paul/avatar.jpg?v=0123456789abcdef`, profile: `${PEER}/u/paul` },
  })
  // changed there, read again
  t.people(PEER, [{ handle: 'paul', displayName: 'Paul Q.' }], new Date(Date.now() + 1000).toISOString())
  expect(t.authors()[0].person).toMatchObject({ name: 'Paul Q.', picture: null })
})

test('the feed of all of a connected site names its author, before the author\'s own feed is read', async () => {
  const t = await setup()
  t.source(ALL, { mode: 'aggregate', approved: true })
  t.people(PEER, [])
  await t.poll(ALL, rss(item('1', by('Paul', PAUL))))
  expect(t.authors()[0].person).toEqual({ name: 'Paul', handle: 'paul', site: 'peer.test', picture: null, profile: `${PEER}/u/paul` })
})

test('without a list of people it is still a person; the profile is the site, which may have no such pages', async () => {
  const t = await setup()
  t.source(ALL, { mode: 'aggregate', approved: true })
  t.source(`${PEER}/u/paul/feed.xml`)
  await t.poll(`${PEER}/u/paul/feed.xml`, rss(item('1')))
  expect(t.authors()[0].person).toEqual({ name: 'The feed', handle: 'paul', site: 'peer.test', picture: null, profile: PEER })
  t.people(PEER, [{ handle: 'paul', displayName: 'Old' }], T)
  expect(t.authors()[0].person).toMatchObject({ name: 'The feed', profile: PEER })
})

test.each(['pending', 'blocked'])('a feed below /users/ of a site that is not connected is a feed (%s)', async (state) => {
  const t = await setup()
  t.source(ALL, { mode: 'aggregate', approved: state === 'blocked' })
  if (state === 'blocked') t.raw.prepare(`UPDATE remote_sources_v2 SET governance = 'blocked'`).run()
  t.source(PAUL)
  await t.poll(PAUL, rss(item('1')))
  expect(t.authors()[0].person).toBeNull()
})

test('another site cannot name a member of a connected site as the author of its posts', async () => {
  const t = await setup()
  t.source(ALL, { mode: 'aggregate', approved: true })
  t.source('https://evil.test/users/rss.xml', { mode: 'aggregate', approved: true })
  t.source('https://evil.test/feed')
  await t.poll('https://evil.test/users/rss.xml', rss(item('1', by('Paul', PAUL))))
  await t.poll('https://evil.test/feed', rss(item('2', by('Paul', PAUL))))
  expect(t.authors().map((a) => a.person)).toEqual([null, null])
})

// --- a website a member has proven ------------------------------------------

test('a proven website is its member', async () => {
  const t = await setup()
  t.member('ann', 'https://www.ann.test/', { avatar: 'v1' })
  t.source('https://ann.test/feed')
  await t.poll('https://ann.test/feed', rss(item('1') + item('2', by('Ann', 'https://ann.test/feed/')), '<image><url>https://ann.test/a.png</url></image>'))
  const person = { name: 'ann here', handle: null, site: 'ann.test', picture: '/u/ann/avatar.jpg?v=v1', profile: '/u/ann' }
  expect(t.authors().map((a) => [a.person, a.logo])).toEqual([[person, null], [person, null]])
})

test.each([
  ['not verified', 'https://ann.test/', { verified: false }],
  ['not the front page', 'https://ann.test/about', {}],
  ['a page of the host only', 'https://ann.test/?me', {}],
  ['another host', 'https://blog.ann.test/', {}],
  ['a member who waits for approval', 'https://ann.test/', { approved: false }],
  ['a guest', 'https://ann.test/', { anon: 1 }],
])('no proven website: %s', async (_why, link, opts) => {
  const t = await setup()
  t.member('ann', link, opts)
  t.source('https://ann.test/feed')
  await t.poll('https://ann.test/feed', rss(item('1')))
  expect(t.authors()[0].person).toBeNull()
})

test('a website that two members have proven is a feed', async () => {
  const t = await setup()
  t.member('ann', 'https://ann.test/')
  t.source('https://ann.test/feed')
  await t.poll('https://ann.test/feed', rss(item('1')))
  t.member('bob', 'http://www.ann.test/', { approved: false })
  expect(t.authors()[0].person).not.toBeNull()
  t.raw.prepare(`UPDATE users SET approved_at = ?`).run(T)
  expect(t.authors()[0].person).toBeNull()
})

test('a post on a proven website that names another author is not the member\'s, nor is a feed of many authors', async () => {
  const t = await setup()
  t.member('ann', 'https://ann.test/')
  t.source('https://ann.test/feed')
  t.source('https://ann.test/planet', { mode: 'aggregate' })
  await t.poll('https://ann.test/feed', rss(item('1', by('Bob', 'https://bob.test/feed')), '<image><url>https://ann.test/a.png</url></image>'))
  await t.poll('https://ann.test/planet', rss(item('2')))
  expect(t.authors().map((a) => [a.person, a.logo])).toEqual([[null, null], [null, null]])
})

const dc = (name: string) => `<dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">${name}</dc:creator>`
const entry = (id: number, ...names: string[]) => `<entry><id>${id}</id><title>t</title><updated>${T}</updated><content>d</content>${names.map((n) => `<author><name>${n}</name></author>`).join('')}</entry>`
const atomBy = (...entries: string[]) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>f</title><id>f</id><updated>${T}</updated><author><name>The team</name></author>${entries.join('')}</feed>`
const jsonBy = (...items: object[]) => JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'f', items: items.map((i, n) => ({ id: String(n), content_text: 'd', ...i })) })
test.each([
  ['dc:creator', rss(item('1', dc('Ann')) + item('2', dc('Bob'))), true],
  ['RSS author', rss(item('1', '<author>ann@x.test (Ann)</author>') + item('2', '<author>bob@x.test</author>')), true],
  ['Atom', atomBy(entry(1, 'Ann'), entry(2, 'Bob')), true],
  ['one post by two', atomBy(entry(1, 'Ann', 'Bob')), true],
  ['JSON Feed', jsonBy({ author: { name: 'Ann' } }, { authors: [{ name: 'Bob' }] }), true],
  ['one name in several spellings, or none', rss(item('1', dc('Ann')) + item('2', dc(' ANN ')) + item('3')), false],
  ['one author given twice', rss(item('1', '<author>ann@x.test (Ann Example)</author>' + dc('Ann'))), false],
  ['Atom, one', atomBy(entry(1, 'Ann'), entry(2)), false],
  ['JSON Feed, one', jsonBy({ author: { name: 'Ann' } }, { authors: [{ url: 'https://c.test/' }] }), false],
])('a proven website whose feed names several authors is a feed: %s', async (_how, body, several) => {
  const t = await setup()
  t.member('ann', 'https://ann.test/')
  t.source('https://ann.test/feed')
  await t.poll('https://ann.test/feed', body)
  expect(new Set(t.authors().map((a) => a.person === null))).toEqual(new Set([several]))
  expect(t.about()).toEqual(several ? [[null, 1]] : [])
})

test('several authors: forgotten when the feed names one again, and no matter for a member of a connected site', async () => {
  const t = await setup()
  t.member('ann', 'https://ann.test/')
  t.source(ALL, { mode: 'aggregate', approved: true })
  t.source('https://ann.test/feed')
  t.source(PAUL)
  await t.poll('https://ann.test/feed', rss(item('1', dc('Ann')) + item('2', dc('Bob'))))
  await t.push('https://ann.test/feed', rss(item('1', dc('Ann')))) // only what is new
  expect(t.about()).toEqual([[null, 1]])
  await t.poll('https://ann.test/feed', rss(item('1', dc('Ann')) + item('2', dc('Ann'))))
  await t.poll(PAUL, rss(item('3', dc('Paul')) + item('4', dc('Sam'))))
  expect(t.authors().map((a) => a.person?.site).sort()).toEqual(['ann.test', 'ann.test', 'peer.test', 'peer.test'])
})

// --- the logo of a feed -----------------------------------------------------

const FEED = 'https://blog.test/feeds/main'
const atom = (channel: string) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>The feed</title><id>f</id><updated>${T}</updated>${channel}<entry><id>1</id><title>t</title><updated>${T}</updated><content>d</content></entry></feed>`
const json = (extra: object) => JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'The feed', items: [{ id: '1', content_text: 'd' }], ...extra })
const image = (url: string) => `<image><url>${url}</url><title>x</title><link>https://blog.test/</link></image>`
const A = 'https://cdn.test/a.png', B = 'https://cdn.test/b.png'
test.each([
  ['RSS image', rss(item('1'), image(A) + `<itunes:image href="${B}"/>`), A],
  ['itunes:image', rss(item('1'), `<itunes:image href="${B}"/>`), B],
  ['itunes:image where the RSS image is no use', rss(item('1'), image('http://cdn.test/a.png') + `<itunes:image href="${B}"/>`), B],
  ['Atom logo', atom(`<icon>${B}</icon><logo>${A}</logo>`), A],
  ['Atom icon', atom(`<icon>${B}</icon>`), B],
  ['JSON Feed icon', json({ icon: A, favicon: B }), A],
  ['JSON Feed favicon', json({ favicon: B }), B],
  ['relative to the feed', atom('<logo>../logo.png</logo>'), 'https://blog.test/logo.png'],
  ['none', rss(item('1')), null],
  ['http', rss(item('1'), image('http://cdn.test/a.png')), null],
  ['credentials', rss(item('1'), image('https://u:p@cdn.test/a.png')), null],
  ['a script', json({ icon: 'javascript:alert(1)' }), null],
  ['inline data', json({ icon: 'data:image/png;base64,AAAA' }), null],
  ['too long', json({ icon: `https://cdn.test/${'a'.repeat(2048)}` }), null],
])('logo: %s', async (_name, body, logo) => {
  const t = await setup()
  t.source(FEED)
  await t.poll(FEED, body)
  expect(t.authors()).toMatchObject([{ person: null, logo }])
})

test('a logo follows its feed: changed, kept when nothing new was read, gone, and gone with the source', async () => {
  const t = await setup()
  t.source(FEED)
  await t.poll(FEED, rss(item('1'), image(A)))
  await t.poll(FEED, rss(item('1'), image(B)))
  expect(t.logos()).toEqual([B])
  await t.poll(FEED, { status: 304 })
  await t.poll(FEED, { status: 500 })
  expect(t.logos()).toEqual([B])
  await t.poll(FEED, rss(item('1')))
  expect(t.logos()).toEqual([])
  await t.poll(FEED, rss(item('1'), image(A)))
  purge(t.raw, FEED)
  expect(t.logos()).toEqual([])
})

test('version 44: feeds are read whole once more, for their logos; going back and forward again keeps the logos', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rsc-')), 'x.db')
  const first = (await createSqliteRepository(file)).raw
  first.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES ('s', ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(FEED, T)
  first.prepare(`INSERT INTO source_validators_v2 (source_id, effective_url, etag) VALUES ('s', ?, 'x')`).run(FEED)
  first.exec(`DROP TABLE source_about; DROP INDEX profile_links_verified_idx`)
  first.pragma('user_version = 43')
  first.close()
  const second = (await createSqliteRepository(file)).raw
  expect(second.pragma('user_version', { simple: true })).toBe(44)
  expect(second.prepare(`SELECT count(*) FROM source_validators_v2`).pluck().get()).toBe(0)
  second.prepare(`INSERT INTO source_about VALUES ('s', ?, 0)`).run(A)
  second.pragma('user_version = 43')
  second.close()
  const third = (await createSqliteRepository(file)).raw
  expect(third.prepare(`SELECT logo FROM source_about`).pluck().all()).toEqual([A])
  third.close()
})
