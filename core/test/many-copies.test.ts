import { expect, test } from 'vitest'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { makeTestApp } from './approval-helper.ts'

// A podcast may give all its episodes the same link. A prepared statement holds memory that is
// freed only when the event loop turns, and the drain does not let it turn: one statement per
// copy and job took a server with 1 GB down, again after every start.
test('many entries under one link: the work for one of them prepares no statement per copy', async () => {
  const t = await makeTestApp()
  const { raw } = t.repo
  const url = 'https://pod.example/feed.xml', now = () => new Date().toISOString()
  raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, now())
  const prepared: string[] = []
  const prepare = raw.prepare.bind(raw)
  raw.prepare = ((sql: string) => { prepared.push(sql); return prepare(sql) }) as typeof raw.prepare
  const count = (f: () => unknown): number => { prepared.length = 0; f(); return prepared.length }

  const read = async (n: number): Promise<number> => {
    const items = Array.from({ length: n }, (_, i) => `<item><title>Episode ${i}</title><link>https://pod.example/show</link><guid isPermaLink="false">${i}</guid><description>Text ${i}</description></item>`)
    const xml = `<rss version="2.0"><channel><title>Pod</title><link>https://pod.example/</link>${items.join('')}</channel></rss>`
    await createAcquisition({ db: t.db, now, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml)) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
    return count(() => drainReconciliation({ store: t.store, now }))
  }
  const item = (): number => {
    const id = prepare(`SELECT logical_item_id FROM logical_identity_keys_v2 WHERE kind = 'delivery' LIMIT 1`).pluck().get() as string
    return count(() => t.store.snapshot((tx) => tx.projectItem(id, { localAccountId: null })))
  }

  await read(10)
  item() // prepares what is kept for all items
  const one = await read(11), shown = item()
  await read(60)
  expect(await read(61)).toBeLessThanOrEqual(one) // one more entry each time, among 10 and among 60
  expect(item()).toBe(shown)
})

// Each entry may be the page a waiting reply answers, so each asks for a look at all that wait.
test('many replies to pages RSC does not have: one look at them for a whole feed, with a few statements', async () => {
  const work = async (n: number): Promise<{ looks: number; prepared: number }> => {
    const t = await makeTestApp()
    const { raw } = t.repo
    const url = 'https://notes.example/feed.xml'
    let at = Date.parse('2026-12-30T10:00:00.000Z')
    const now = () => new Date(at++).toISOString() // each entry is worked on at its own moment
    raw.prepare(`INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, created_at) VALUES (?, ?, 'single_publisher', 'enabled', 'allowed', 'admin_federation', ?)`).run(url, url, now())
    const items = Array.from({ length: n }, (_, i) => `<item><link>https://notes.example/${i}</link><guid isPermaLink="false">${i}</guid><description>Text ${i}</description><source:inReplyTo>https://gone.example/${i}</source:inReplyTo></item>`)
    const xml = () => `<rss version="2.0" xmlns:source="http://source.scripting.com/"><channel><title>Notes</title><link>https://notes.example/</link>${items.join('')}</channel></rss>`
    const read = async () => {
      await createAcquisition({ db: t.db, now, lookupFn: async () => [{ address: '93.184.216.34' }], fetchFn: (async () => new Response(xml())) as unknown as typeof fetch }).acquireSource(url, { kind: 'scheduled' }, undefined)
      drainReconciliation({ store: t.store, now })
    }
    await read()
    items.push(items[0].replace('https://notes.example/0', 'https://gone.example/0').replace('>0</guid>', '>late</guid>').replace(/<source.*<\/source:inReplyTo>/, ''))
    await read() // what the first one answers has come: the look must find it
    expect(raw.prepare(`SELECT count(*) FROM logical_items_v2 WHERE parent_state = 'missing'`).pluck().get()).toBe(n)

    const prepare = raw.prepare.bind(raw)
    let looks = 0, prepared = 0
    raw.prepare = ((sql: string) => { prepared++; return prepare(sql) }) as typeof raw.prepare
    for (let claim; (claim = t.store.claimOrphanWork());) {
      looks++
      while (t.store.adoptOrphans({ claim, now: now(), limit: 100 }).remaining) { /* the next batch */ }
    }
    expect(prepare(`SELECT count(*) FROM orphan_work_v2 WHERE status <> 'complete'`).pluck().get()).toBe(0)
    expect(prepare(`SELECT count(*) FROM logical_items_v2 WHERE parent_state = 'missing'`).pluck().get()).toBe(n - 1)
    return { looks, prepared }
  }
  const few = await work(5), many = await work(40)
  expect(many.looks).toBe(1)
  expect(many.prepared).toBeLessThanOrEqual(few.prepared)
})
