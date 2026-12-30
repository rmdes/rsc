import { test, expect } from 'vitest'
import { createSqliteRepository } from '../src/storage/sqlite.ts'
import { createDatabaseContext } from '../src/logical/database.ts'
import { createLogicalStore } from '../src/logical/store.ts'
import { createAcquisition } from '../src/logical/acquisition.ts'
import { drainReconciliation } from '../src/logical/reconcile.ts'
import { createLogicalRuntime } from '../src/logical/runtime.ts'
import { projectItem } from '../src/logical/projector.ts'
import { createFetchHistoryPruner, fetchHistoryDays, pruneFetchHistory } from '../src/logical/fetch-history.ts'

const DAY = 86400_000
const ago = (days: number, ms = 0) => new Date(Date.now() - days * DAY + ms).toISOString()
async function setup() {
  const repo = await createSqliteRepository(':memory:')
  const raw = repo.raw, db = createDatabaseContext(raw), store = createLogicalStore(db)
  const source = (id: string, governance = 'allowed') => raw.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, admin_retained, created_at) VALUES (?, ?, 'single_publisher', 'enabled', ?, 'user_subscription', 0, ?)`,
  ).run(id, `https://${id}.test/f.xml`, governance, ago(99))
  let n = 0
  const run = (sourceId: string, startedAt: string, outcome = 'not_modified', push: string | null = null, status = 'terminal') => {
    const id = `run-${++n}`
    raw.prepare(`INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, outcome, counters_json, push_capability_json) VALUES (?, ?, 'scheduled', ?, ?, ?, '{}', ?)`).run(id, sourceId, status, startedAt, outcome, push)
    return id
  }
  const left = (sourceId: string) => raw.prepare(`SELECT id FROM acquisition_runs_v2 WHERE source_id = ? ORDER BY started_at`).pluck().all(sourceId)
  return { repo, raw, db, store, source, run, left }
}

test('old fetches go; recent, newest, last parsed, last failed and unfinished ones stay', async () => {
  const { db, source, run, left } = await setup()
  source('s')
  run('s', ago(40), 'parsed')
  const parsed = run('s', ago(30), 'parsed', '{"mode":"websub"}')
  run('s', ago(20)); const failed = run('s', ago(10), 'operational_failure')
  const open = run('s', ago(9), 'pending', null, 'processing')
  const recent = [run('s', ago(3)), run('s', ago(1))]
  expect(db.write((tx) => pruneFetchHistory(tx, { sourceId: 's', before: ago(7), limit: 100 }))).toBe(2)
  expect(left('s')).toEqual([parsed, failed, open, ...recent])
  source('quiet')
  const newest = [run('quiet', ago(60)), run('quiet', ago(50))][1]
  db.write((tx) => pruneFetchHistory(tx, { sourceId: 'quiet', before: ago(7), limit: 100 }))
  expect(left('quiet')).toEqual([newest])
})

test('the newest failed fetch stays: it says why a feed brings nothing', async () => {
  const { raw, db, source, run, left } = await setup()
  source('s')
  run('s', ago(40), 'operational_failure')
  const failed = run('s', ago(30), 'operational_failure')
  const cut = run('s', ago(25), 'operational_failure')
  raw.prepare(`UPDATE acquisition_runs_v2 SET failure_category = 'interrupted' WHERE id = ?`).run(cut)
  const newest = run('s', ago(20), 'policy_rejected')
  db.write((tx) => pruneFetchHistory(tx, { sourceId: 's', before: ago(7), limit: 100 }))
  expect(left('s')).toEqual([failed, newest])
})

test('a post stays exactly as it was when the history around it is cleared', async () => {
  const { raw, db, store, source, run, left } = await setup()
  source('s')
  const xml = '<rss version="2.0"><channel><title>T</title><item><guid isPermaLink="true">https://x.test/1</guid><title>hello</title><description>body</description></item></channel></rss>'
  await createAcquisition({ db, lookupFn: async () => [{ address: '93.184.216.34', family: 4 }], fetchFn: async () => new Response(xml, { headers: { 'content-type': 'application/rss+xml' } }) }).acquireSource('s', { kind: 'scheduled' })
  drainReconciliation({ store, now: () => new Date().toISOString() })
  const arrival = left('s')[0] as string
  raw.prepare(`UPDATE acquisition_runs_v2 SET started_at = ? WHERE id = ?`).run(ago(60), arrival)
  raw.exec('DELETE FROM reconciliation_jobs_v2') // so only the post itself holds the run
  const newer = [run('s', ago(50), 'parsed'), run('s', ago(40), 'parsed')]
  const id = raw.prepare(`SELECT id FROM logical_items_v2`).pluck().get() as string
  const show = () => projectItem(raw, id, { localAccountId: null, activeSourceIds: [] })
  const before = show()
  db.write((tx) => pruneFetchHistory(tx, { sourceId: 's', before: ago(7), limit: 100 }))
  expect(left('s')).toEqual([arrival, newer[1]])
  expect(show()).toEqual(before)
  expect(raw.pragma('foreign_key_check')).toEqual([])
})

test('the walk covers every source, blocked ones too, in bounded steps', async () => {
  const { raw, db, source, run, left } = await setup()
  for (const [id, governance] of [['a', 'allowed'], ['b', 'blocked'], ['c', 'allowed']]) {
    source(id, governance)
    raw.transaction(() => { for (let i = 0; i < 1500; i++) run(id, ago(30, i)) })()
  }
  const step = createFetchHistoryPruner()
  const steps = [1, 2, 3, 4].map(() => db.write((tx) => step(tx, { days: 7, now: new Date().toISOString() })))
  expect(steps).toEqual([2000, 2000, 497, 0])
  for (const id of ['a', 'b', 'c']) expect(left(id)).toHaveLength(1)
  source('d'); run('d', ago(30)); run('d', ago(20))
  expect(db.write((tx) => step(tx, { days: 7, now: new Date().toISOString() }))).toBe(1) // starts over
})

test('the running site clears history by the live setting', async () => {
  const { repo, db, store, source, run, left } = await setup()
  source('s'); for (const d of [40, 20, 5, 1]) run('s', ago(d))
  await repo.setSetting('fetch_history_days', '3')
  const runtime = createLogicalRuntime({
    db, store, acquisition: createAcquisition({ db }), getSetting: (k: string) => repo.getSetting(k),
    config: { pollSeconds: 60, ingestCycleMinutes: 30, ingestConcurrency: 1, ingestMaxPerHost: 1 },
  } as never)
  await runtime.ready
  await expect.poll(() => left('s').length).toBe(1)
  await runtime.stop()
})

test('a missing or odd stored value means 7 days', () => {
  expect([undefined, '', '0', '31', 'x', '1', '30'].map(fetchHistoryDays)).toEqual([7, 7, 7, 7, 7, 1, 30])
})
