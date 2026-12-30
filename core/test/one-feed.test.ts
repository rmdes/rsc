import { expect, test } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { MIGRATIONS } from '../src/storage/sqlite.ts'
import { makeTestApp } from './approval-helper.ts'

// The entries of one feed are posts of their own, whatever they link to. A podcast gives all
// its episodes the page of the show; scripting.com gives its notes one page a day, with a # each.

interface Entry { guid: string; link: string; title?: string; text: string; date: string }
const xml = (entries: Entry[]) => `<rss version="2.0"><channel><title>T</title>${entries.map((e) => `<item>${e.title ? `<title>${e.title}</title>` : ''}<link>${e.link}</link><guid isPermaLink="false">${e.guid}</guid><description>${e.text}</description><pubDate>${new Date(e.date).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`

async function setup() {
  const t = await makeTestApp()
  const { raw } = t.repo
  let at = Date.parse('2026-12-20T10:00:00.000Z')
  const now = () => new Date(at += 1000).toISOString()
  const read = async (url: string, entries: Entry[]) => {
    raw.prepare(`INSERT OR IGNORE INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, now())
    await createAcquisition({ db: t.db, now, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml(entries))) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
    drainReconciliation({ store: t.store, now })
  }
  const river = () => t.store.snapshot((tx) => tx.projectTimeline({ lens: { kind: 'public' }, before: null, limit: 50, viewer: { localAccountId: null, activeSourceIds: [] } })).timeline
  return { ...t, raw, now, read, river, texts: () => river().map((i) => i.content) }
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
  // As version 34 had it: one post with everything, shown as the newest episode, dated as another.
  const ids = s.river().slice(0, 3).map((i) => i.id)
  const [kept, ...gone] = ids
  for (const id of gone) {
    s.raw.prepare(`UPDATE logical_identity_keys_v2 SET logical_item_id = ? WHERE logical_item_id = ?`).run(kept, id)
    s.raw.prepare(`UPDATE publisher_claims_v2 SET logical_item_id = ? WHERE logical_item_id = ?`).run(kept, id)
    s.raw.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(id)
    s.raw.prepare(`DELETE FROM logical_items_v2 WHERE id = ?`).run(id)
  }
  s.raw.prepare(`UPDATE logical_items_v2 SET timeline_sort_at = '2026-12-11T08:00:00.000Z' WHERE id = ?`).run(kept)
  expect(s.texts()).toEqual(['about 3', 'chat'])
  for (let n = 0; n < 2; n++) { // twice: "Going back" in RUNNING.md
    for (const statement of MIGRATIONS[34]) s.raw.exec(statement)
    drainReconciliation({ store: s.store, now: s.now })
    expect(s.river().map((i) => [i.content, i.publishedAt.slice(0, 10)])).toEqual([['about 3', '2026-12-13'], ['about 2', '2026-12-12'], ['about 1', '2026-12-11'], ['chat', '2026-12-05']])
    expect(s.river()[0].id).toBe(kept) // its address stays good
  }
  await s.read(POD, episodes)
  expect(s.texts()).toHaveLength(4)
})
