import type { WriteTx } from './database.ts'

export const FETCH_HISTORY_DAYS = { default: 7, min: 1, max: 30 }

// Each poll leaves one acquisition_runs_v2 row. Unpruned, that log outgrew everything
// else (880,000 rows for 1,645 posts on one site), and deleting a source has to delete
// its rows too. Removes one source's old rows, at most `limit`, except those still read:
// - a run a post arrived in: projector.ts and reconcile.ts join to it, and without it
//   the post disappears;
// - the newest run, and the newest that parsed a document: push.ts reads that one for
//   the feed's push endpoint, however many "not modified" answers followed;
// - the newest that failed: it says why the feed brings nothing (problemFor in source-sqlite.ts).
export function pruneFetchHistory(tx: WriteTx, input: { sourceId: string; before: string; limit: number }): number {
  const newest = `SELECT id FROM acquisition_runs_v2 WHERE source_id = @s`
  const ids = tx.prepare(
    `SELECT r.id FROM acquisition_runs_v2 r
     WHERE r.source_id = @s AND r.started_at < @before AND r.status = 'terminal'
       AND r.id NOT IN (SELECT run_id FROM observation_versions_v2 WHERE run_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM reconciliation_jobs_v2 j WHERE j.run_id = r.id)
       AND r.id IS NOT (${newest} ORDER BY started_at DESC, id DESC LIMIT 1)
       AND r.id IS NOT (${newest} AND outcome IN ('parsed', 'completed_truncated') ORDER BY started_at DESC, id DESC LIMIT 1)
       AND r.id IS NOT (${newest} AND outcome = 'operational_failure' AND failure_category IS NOT 'interrupted' ORDER BY started_at DESC, id DESC LIMIT 1)
     LIMIT @limit`,
  ).pluck().all({ s: input.sourceId, before: input.before, limit: input.limit }) as string[]
  if (ids.length === 0) return 0
  const list = JSON.stringify(ids)
  for (const child of ['redirect_observations_v2', 'acquisition_findings_v2', 'acquisition_commands_v2']) {
    tx.prepare(`DELETE FROM ${child} WHERE run_id IN (SELECT value FROM json_each(?))`).run(list)
  }
  tx.prepare(`DELETE FROM acquisition_runs_v2 WHERE id IN (SELECT value FROM json_each(?))`).run(list)
  return ids.length
}

// One small step per scheduler pass, walking all sources in turn, blocked and paused
// ones included. ponytail: 2,000 rows a minute clears a first backlog of 880,000 in
// about 7 hours without holding the database for more than a fraction of a second.
const SOURCES_PER_STEP = 20
const ROWS_PER_STEP = 2000

export function createFetchHistoryPruner(): (tx: WriteTx, input: { days: number; now: string }) => number {
  let after = ''
  return (tx, { days, now }) => {
    const before = new Date(Date.parse(now) - days * 86400_000).toISOString()
    let left = ROWS_PER_STEP
    for (let i = 0; i < SOURCES_PER_STEP && left > 0; i++) {
      const id = tx.prepare(`SELECT id FROM remote_sources_v2 WHERE id > ? ORDER BY id LIMIT 1`).pluck().get(after) as string | undefined
      if (id === undefined) { after = ''; break }
      left -= pruneFetchHistory(tx, { sourceId: id, before, limit: left })
      if (left > 0) after = id // out of budget: the same source continues next time
    }
    return ROWS_PER_STEP - left
  }
}

// Settings are stored as text and may be missing or out of range.
export function fetchHistoryDays(stored: string | undefined): number {
  const n = Number(stored ?? FETCH_HISTORY_DAYS.default)
  return Number.isInteger(n) && n >= FETCH_HISTORY_DAYS.min && n <= FETCH_HISTORY_DAYS.max ? n : FETCH_HISTORY_DAYS.default
}
