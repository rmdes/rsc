import { expect, test } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation, drainReconciliationAsync } from '../src/logical/reconcile.ts'
import { createVerificationRunner } from '../src/logical/verification.ts'
import { MIGRATIONS } from '../src/storage/sqlite.ts'
import { makeTestApp } from './approval-helper.ts'

// The entries of one feed are posts of their own, whatever they link to. A podcast gives all
// its episodes the page of the show; scripting.com gives its notes one page a day, with a # each.

interface Entry { guid: string; link: string; title?: string; text: string; date?: string; by?: string }
const xml = (entries: Entry[]) => `<rss version="2.0"><channel><title>T</title>${entries.map((e) => `<item>${e.title ? `<title>${e.title}</title>` : ''}<link>${e.link}</link><guid isPermaLink="false">${e.guid}</guid><description>${e.text}</description>${e.date ? `<pubDate>${new Date(e.date).toUTCString()}</pubDate>` : ''}${e.by ? `<source url="${e.by}">A</source>` : ''}</item>`).join('')}</channel></rss>`

async function setup() {
  const t = await makeTestApp()
  const { raw } = t.repo
  let at = Date.parse('2026-12-20T10:00:00.000Z')
  const now = () => new Date(at += 1000).toISOString()
  const read = async (url: string, entries: Entry[], mode = 'single_publisher') => {
    raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, ?, 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, mode, now())
    await createAcquisition({ db: t.db, now, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml(entries))) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
    drainReconciliation({ store: t.store, now })
  }
  const river = () => t.store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: { localAccountId: null, activeSourceIds: [] } })).timeline
  // What the scheduler does: the author's feed that an entry names is read too.
  const verify = async (url: string, entries: Entry[]) => {
    at += 5000
    const { runVerificationBatch } = createVerificationRunner({ db: t.db, store: t.store, now, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async (u: string | URL) => new Response(xml(String(u) === url ? entries : []))) as unknown as typeof fetch })
    await drainReconciliationAsync({ store: t.store, now, runVerificationBatch: ({ claim, now }) => runVerificationBatch(claim, now) })
  }
  // As version 34 had it: everything in the river is one post.
  const join = (keep: string): string => {
    const kept = river().find((i) => i.content === keep)!.id
    for (const { id } of river()) if (id !== kept) {
      raw.prepare(`UPDATE logical_identity_keys_v2 SET logical_item_id = ? WHERE logical_item_id = ?`).run(kept, id)
      raw.prepare(`UPDATE publisher_claims_v2 SET logical_item_id = ? WHERE logical_item_id = ?`).run(kept, id)
      for (const table of ['link_cards', 'verification_checks_v2']) raw.prepare(`DELETE FROM ${table} WHERE logical_item_id = ?`).run(id)
      raw.prepare(`DELETE FROM logical_items_v2 WHERE id = ?`).run(id)
    }
    raw.prepare(`DELETE FROM logical_identity_keys_v2 WHERE kind LIKE 'guid:%'`).run()
    return kept
  }
  const upgrade = () => { raw.transaction(() => { for (const statement of MIGRATIONS[34]) raw.exec(statement) })(); drainReconciliation({ store: t.store, now }) }
  const addressOf = (link: string) => river().find((i) => i.id === raw.prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key = ?`).pluck().get(link))?.content
  const later = (ms: number) => { at += ms }
  return { ...t, raw, now, read, river, verify, join, upgrade, addressOf, later, texts: () => river().map((i) => i.content) }
}
const POD = 'https://pod.example/feed.xml', SHOW = 'https://pod.example/show'
const episodes = [3, 2, 1].map((n): Entry => ({ guid: `e${n}`, link: SHOW, title: `Episode ${n}`, text: `about ${n}`, date: `2026-12-1${n}T08:00:00Z` }))

test('a podcast whose episodes all link to its page: every episode is a post, at its own date', async () => {
  const s = await setup()
  await s.read(POD, episodes)
  expect(s.river().map((i) => [i.title, i.publishedAt])).toEqual([3, 2, 1].map((n) => [`Episode ${n}`, `2026-12-1${n}T08:00:00.000Z`]))
  await s.read(POD, [{ ...episodes[0], guid: 'e4', title: 'Episode 4', text: 'about 4', date: '2026-12-14T08:00:00Z' }, { ...episodes[0], text: 'edited' }, ...episodes.slice(1)])
  expect(s.texts()).toEqual(['about 4', 'edited', 'about 2', 'about 1']) // read again: nothing twice, an edit in its place
})

test('notes that differ only after the #: each is a post', async () => {
  const s = await setup()
  const notes = ['a1', 'a2'].map((h, i): Entry => ({ guid: `https://notes.example/07.html#${h}`, link: `https://notes.example/07.html#${h}`, text: h, date: `2026-12-07T1${i}:00:00Z` }))
  await s.read('https://notes.example/rss.xml', notes)
  expect(s.texts()).toEqual(['a2', 'a1'])
})

test('the two feeds of one site, with two posts about one page elsewhere: two posts, each once, in any order', async () => {
  const both = ['1', '2'].map((n): Entry => ({ guid: `https://chat.example/?id=${n}`, link: 'https://news.example/story', text: `post ${n}`, date: `2026-12-1${n}T08:00:00Z` }))
  for (const [first, second] of [[both, both], [both, [...both].reverse()]]) {
    const s = await setup()
    await s.read('https://chat.example/users/rss.xml', first)
    await s.read('https://chat.example/users/ann/rss.xml', second)
    expect(s.texts()).toEqual(['post 2', 'post 1'])
  }
})

test('the upgrade gives back the entries that one post had hidden', async () => {
  const s = await setup()
  await s.read(POD, episodes)
  await s.read('https://chat.example/users/rss.xml', [{ guid: 'c', link: 'https://chat.example/1', text: 'chat', date: '2026-12-05T08:00:00Z' }])
  await s.read('https://chat.example/users/ann/rss.xml', [{ guid: 'c', link: 'https://chat.example/1', text: 'chat', date: '2026-12-05T08:00:00Z' }])
  // One post with everything, shown as the newest episode, dated as another.
  const chat = s.river()[3].id
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = 'x' WHERE id = ?`).run(chat)
  const kept = s.join('about 3')
  s.raw.prepare(`UPDATE logical_items_v2 SET hidden_at = NULL WHERE id = ?`).run(chat)
  s.raw.prepare(`UPDATE logical_items_v2 SET timeline_sort_at = '2026-12-11T08:00:00.000Z' WHERE id = ?`).run(kept)
  expect(s.texts()).toEqual(['about 3', 'chat'])
  for (let n = 0; n < 2; n++) { // twice: "Going back" in RUNNING.md
    s.upgrade()
    expect(s.river().map((i) => [i.content, i.publishedAt.slice(0, 10)])).toEqual([['about 3', '2026-12-13'], ['about 2', '2026-12-12'], ['about 1', '2026-12-11'], ['chat', '2026-12-05']])
    expect(s.river()[0].id).toBe(kept) // its address stays good
  }
  await s.read(POD, episodes)
  expect(s.texts()).toHaveLength(4)
})

const CHAT = 'https://chat.example', ANN = `${CHAT}/users/ann/rss.xml`, BOB = `${CHAT}/users/bob/rss.xml`, ALL = `${CHAT}/users/rss.xml`
const chat = (n: number, text: string, link = 'https://news.example/story', by?: string): Entry => ({ guid: `${CHAT}/?id=${n}`, link, text, date: `2026-12-1${n}T08:00:00Z`, by })

test('two people of one site about one page, followed one by one: two posts, also once the feed of all is read', async () => {
  const s = await setup()
  await s.read(BOB, [chat(1, 'bob')]); await s.read(ANN, [chat(2, 'ann')])
  expect(s.texts()).toEqual(['ann', 'bob'])
  await s.read(ALL, [chat(2, 'ann'), chat(1, 'bob')])
  expect(s.texts()).toEqual(['ann', 'bob'])
})

test('a post that links to another one of its site neither joins it nor takes its address', async () => {
  const link = `${CHAT}/?id=1`
  for (const first of [ANN, BOB]) {
    const s = await setup()
    const feeds: Record<string, Entry[]> = { [ANN]: [chat(1, 'ann')], [BOB]: [chat(2, 'linker', link)] }
    for (const url of [first, first === ANN ? BOB : ANN]) await s.read(url, feeds[url])
    expect(s.texts()).toEqual(['linker', 'ann'])
  }
  const s = await setup()
  await s.read(ALL, [chat(1, 'ann', link)])
  await s.read(ALL, [chat(2, 'linker', link), chat(1, 'ann', link)])
  expect([s.texts(), s.addressOf(link)]).toEqual([['linker', 'ann'], 'ann'])
})

test('two posts of one author about one page keep their own words when the author\'s feed is read', async () => {
  const s = await setup()
  await s.read(ALL, [chat(1, 'first', undefined, ANN)], 'aggregate') // so that it has the link
  await s.read(ALL, [chat(2, 'second', undefined, ANN), chat(1, 'first', undefined, ANN)], 'aggregate')
  await s.verify(ANN, [chat(2, 'second'), chat(1, 'first')])
  expect(s.texts()).toEqual(['second', 'first'])
  expect(s.raw.prepare(`SELECT count(*) FROM verification_checks_v2 WHERE state = 'verified'`).pluck().get()).toBe(2)
})

test('the upgrade: what two feeds of a site brought twice is there once, and nothing undated comes back as new', async () => {
  for (const keep of ['first', 'second']) {
    const s = await setup()
    for (const url of [ALL, ANN]) await s.read(url, [chat(2, 'second'), chat(1, 'first')])
    s.join(keep)
    for (let n = 0; n < 2; n++) { s.upgrade(); expect(s.texts()).toEqual(['second', 'first']) }
    expect(s.raw.pragma('foreign_key_check')).toEqual([])
  }
  const s = await setup()
  const undated = [1, 2, 3].map((n): Entry => ({ guid: `u${n}`, link: SHOW, text: `u${n}` }))
  await s.read(POD, undated)
  for (let n = 0; n < 5; n++) { s.later(86_400_000); await s.read(POD, undated) }
  s.join('u1'); s.raw.prepare(`DELETE FROM link_cards`).run(); s.upgrade()
  expect(new Set(s.river().map((i) => i.publishedAt.slice(0, 10)))).toEqual(new Set(['2026-12-20']))
  expect(s.river()).toHaveLength(3)
  expect(s.raw.prepare(`SELECT count(*) FROM link_cards`).pluck().get()).toBe(0)
})
