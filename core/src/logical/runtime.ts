import type { DatabaseContext, ReadTx } from './database.ts'
import type { LogicalStore } from './store.ts'
import type { AcquisitionEngine } from './acquisition.ts'
import { healOrphanedRuns } from './acquisition.ts'
import type { LogicalItemDto, ProjectionViewer, ReplyCountOverlay } from './types.ts'
import {
  getJournalMetadata, readJournalBatch, appendJournal, reconstructJournal,
  encodeJournalCursor, decodeJournalCursor, isServeableCursor,
} from './journal.ts'
import { createScheduler } from './scheduler.ts'
import type { LogicalScheduler, Breather } from './scheduler.ts'
import { createLogicalPush } from './push.ts'
import type { LogicalPush } from './push.ts'
import type { Config } from '../config.ts'
import type { LookupFn } from '../domain/push-guard.ts'
import { drainReconciliation, drainReconciliationAsync } from './reconcile.ts'
import { createVerificationRunner } from './verification.ts'
import { projectItem } from './projector.ts'
import { deriveRoot } from './roots.ts'
import { trimSourceToCap } from './tombstones.ts'
import { createFetchHistoryPruner, fetchHistoryDays } from './fetch-history.ts'

// Startup activation and worker composition (spec §7.1-7.2). This is the module
// that REPLACES Task 2's temporary fail-closed guard: on every boot the runtime
// unconditionally constructs every worker, runs the ONE pre-listen activation
// transaction, then lets the server accept traffic. The construction order is
// exactly journal → projector → scheduler → reconcile → orphan → activate → listen
// (Appendix D). No TS parameter properties; no new dependency.

// The SSE stream event union (spec §5.3) — the wire shape Web consumes.
export type LogicalV2StreamEvent =
  | { model: 'logical-v2'; kind: 'upsert'; logicalItemId: string; item: LogicalItemDto; replyCounts?: ReplyCountOverlay }
  | { model: 'logical-v2'; kind: 'remove'; logicalItemId: string; replyCounts?: ReplyCountOverlay }
  | { model: 'logical-v2'; kind: 'reset' }

// One outbound frame the /stream route serializes: a data event carrying its
// generation-qualified `id`, OR a reset control that stops replay and closes.
// A stored reset carries the reset row's encoded cursor; a synthesized recovery
// reset (generation change or unsafe reconstruction) has no invented id.
export type StreamOutFrame =
  | { control: 'reset'; id?: string }
  | { control: 'event'; id: string; event: LogicalV2StreamEvent }

export interface StreamStart {
  kind: 'serve' | 'reset'
  afterSequence: number
  generation: number
}

export interface StreamBatch {
  frames: StreamOutFrame[]
  lastSequence: number
  done: boolean // a reset control terminated this batch — the caller closes
}

export interface LogicalStreamSource {
  // Resolve the opaque incoming cursor. Missing/empty/malformed/unserveable
  // (unknown, stale, or older-generation) all resolve to a reset (spec §5.3).
  start(cursor: string | null): StreamStart
  // One consistent snapshot: read high water + replay rows after `afterSequence`,
  // project each under CURRENT policy. Stops at the first stored reset / generation
  // change / unsafe reconstruction (spec §5.4). The in-memory bus is never authority.
  batch(input: { afterSequence: number; generation: number; viewer: ProjectionViewer; limit: number }): StreamBatch
  // Current high water + generation, with NO reset semantics — for callers
  // (the public firehose) where a missing cursor is the normal first-connection
  // case, not an anomaly worth resetting on.
  current(): { afterSequence: number; generation: number }
}

export interface LogicalRuntime {
  scheduler: LogicalScheduler
  acquisition: AcquisitionEngine // wrapped: drains + hints after every committed acquisition
  streamSource: LogicalStreamSource
  // The v2 inbound push lifecycle + its four callbacks (V4 §1.2-1.4). Exposed so
  // server.ts routes the existing public callback paths at it; the scheduler drives
  // the lifecycle half on its poll pass.
  push: LogicalPush
  ready: Promise<void>
  // The background drain — the ONLY path that runs verification's network I/O.
  // The scheduler's poll tick calls it; exposed so a test can drive it explicitly.
  drainVerification(): Promise<void>
  stop(): Promise<void>
}

const ORPHAN_BATCH = 100

// Send-time reply-count overlay (spec §5.5): the derived root's ID and its current
// ordinary-visible conversation total, computed in THIS projection snapshot. Present
// for a resolved-reply subject; because it is an authoritative TOTAL (not a delta),
// replay and duplicate delivery are idempotent.
function overlayFor(tx: ReadTx, rootId: string | null, viewer: ProjectionViewer): ReplyCountOverlay | null {
  if (!rootId) return null
  const root = projectItem(tx, rootId, viewer)
  if (!root) return null
  return { rootLogicalItemId: root.id, rootConversationReplyCount: root.conversationReplyCount }
}

function upsertFrame(tx: ReadTx, item: LogicalItemDto, viewer: ProjectionViewer): LogicalV2StreamEvent {
  const rc = item.parentResolutionState === 'resolved' ? overlayFor(tx, item.threadRootId, viewer) : null
  return { model: 'logical-v2', kind: 'upsert', logicalItemId: item.id, item, ...(rc ? { replyCounts: rc } : {}) }
}

function removeFrame(tx: ReadTx, id: string, viewer: ProjectionViewer): LogicalV2StreamEvent {
  // A removed / now-unavailable reply still carries an overlay so its root's card
  // reflects the decremented total. Read the durable ancestry edge directly (the
  // item is no longer ordinary-visible, so projectItem yields nothing for it).
  const row = tx.prepare(`SELECT parent_state, parent_logical_item_id FROM logical_items_v2 WHERE id = ?`).get(id) as
    { parent_state: string; parent_logical_item_id: string | null } | undefined
  const rc = row && row.parent_state === 'resolved' && row.parent_logical_item_id
    ? overlayFor(tx, deriveRoot(tx, row.parent_logical_item_id), viewer)
    : null
  return { model: 'logical-v2', kind: 'remove', logicalItemId: id, ...(rc ? { replyCounts: rc } : {}) }
}

export function createStreamSource(db: DatabaseContext, publicUrl: string | null = null): LogicalStreamSource {
  const RESET_SYNTH: StreamOutFrame = { control: 'reset' }
  return {
    start(cursor) {
      return db.read((tx) => {
        const meta = getJournalMetadata(tx)
        if (!cursor) return { kind: 'reset', afterSequence: 0, generation: meta.resetGeneration }
        const dec = decodeJournalCursor(cursor)
        if (!dec || !isServeableCursor(meta, dec)) return { kind: 'reset', afterSequence: 0, generation: meta.resetGeneration }
        return { kind: 'serve', afterSequence: dec.sequence, generation: dec.resetGeneration }
      })
    },
    current() {
      return db.read((tx) => {
        const meta = getJournalMetadata(tx)
        return { afterSequence: meta.highWaterSeq, generation: meta.resetGeneration }
      })
    },
    batch({ afterSequence, generation, viewer, limit }) {
      return db.read((tx) => {
        const meta = getJournalMetadata(tx)
        // An explicit reconstruction advanced the generation → single reset, close.
        if (meta.resetGeneration !== generation) return { frames: [RESET_SYNTH], lastSequence: afterSequence, done: true }
        const rows = readJournalBatch(tx, afterSequence, limit)
        const frames: StreamOutFrame[] = []
        let lastSequence = afterSequence
        for (const row of rows) {
          lastSequence = row.sequence
          const id = encodeJournalCursor({ version: 1, resetGeneration: generation, sequence: row.sequence })
          if (row.kind === 'reset') {
            // A STORED reset (policy barrier, account deletion, orphan adoption)
            // uses its own encoded cursor; stop replay and close (spec §5.3).
            frames.push({ control: 'reset', id })
            return { frames, lastSequence, done: true }
          }
          let event: LogicalV2StreamEvent
          try {
            if (row.kind === 'remove') {
              event = removeFrame(tx, row.logicalItemId as string, viewer)
            } else {
              // Historical upsert projected under CURRENT policy: visible → upsert;
              // unavailable → remove; placeholders are never streamed (projectItem
              // returns undefined for a non-visible item, never a placeholder node).
              const item = projectItem(tx, row.logicalItemId as string, viewer, publicUrl)
              event = item ? upsertFrame(tx, item, viewer) : removeFrame(tx, row.logicalItemId as string, viewer)
            }
          } catch {
            // Unsafe reconstruction → single synthesized reset, stop, close.
            frames.push(RESET_SYNTH)
            return { frames, lastSequence, done: true }
          }
          frames.push({ control: 'event', id, event })
        }
        return { frames, lastSequence, done: false }
      })
    },
  }
}

// ---- activation (spec §7.1) -------------------------------------------------

export const ACTIVE_WITHOUT_MARKER =
  'v2 activation present without conversion marker: this database was repaired by hand or restored in part; restore a complete backup'

// The one transaction before listening: a fresh database gets its journal and its first
// reset, then becomes active. A database with content of the first version never gets
// here: storage/sqlite.ts refuses it on opening. No network I/O in here.
export function activateLogicalV2(db: DatabaseContext, now: string): void {
  db.write((tx) => {
    const act = tx.prepare(`SELECT state, converted_at FROM logical_activation_v2 WHERE singleton = 1`).get() as { state: string; converted_at: string | null }
    if (act.state !== 'never_activated' && !act.converted_at) throw new Error(ACTIVE_WITHOUT_MARKER)
    if (act.state === 'active') return // a restart keeps generation and timestamps, and appends no reset
    reconstructJournal(tx, now)
    // converted_at stays: builds before this one refuse an active database without it.
    tx.prepare(
      `UPDATE logical_activation_v2 SET state = 'active', last_activated_at = ?, converted_at = COALESCE(converted_at, ?) WHERE singleton = 1`,
    ).run(now, now)
  })
}

export function createLogicalRuntime(input: {
  db: DatabaseContext
  store: LogicalStore
  acquisition: AcquisitionEngine
  // The whole Config, not just the poll cadence: the push lifecycle built below
  // reads RSC_PUSH_IN + RSC_PUBLIC_URL through pushInEffective.
  config: Config
  now?: () => string
  notify?: (sequence: number) => void
  // Push's outbound registration/renewal I/O. Production passes neither — default
  // global fetch and real DNS, the same posture acquisition takes in server.ts.
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  // Remote content retention (spec 2026-07-29): read live (not baked in at
  // construction) so an admin's setting change takes effect on the very next
  // poll, with no restart. Production wires it to repo.getSetting; a test
  // omitting it gets the inert default below (trim never runs).
  getSetting?: (key: string) => Promise<string | undefined>
}): LogicalRuntime {
  const { db, store, acquisition, config } = input
  const now = input.now ?? (() => new Date().toISOString())

  const streamSource = createStreamSource(db, config.publicUrl)

  // After any committed journal effect, publish the coalesced high-water hint so an
  // open /stream catches up before its heartbeat. Bus carries the number only.
  const hint = (): void => { input.notify?.(store.snapshot((tx) => tx.getJournalMetadata().highWaterSeq)) }

  // Startup crash-recovery + after-acquisition drains (Task 6 deferred this here):
  // pending/retrying reconciliation jobs and pending orphan work. A crashed
  // nonterminal run is left as history and never resumed (spec §7.2); the in-flight
  // flag died with the process (acquisition.ts Map), so startup begins with none.
  const drainOrphans = (): void => {
    for (;;) {
      const claim = store.claimOrphanWork()
      if (!claim) break
      let res
      do { res = store.adoptOrphans({ claim, now: now(), limit: ORPHAN_BATCH }) } while (res.remaining)
    }
  }
  // The drain that STARTUP and the acquisition result path run: observation, fan-out
  // and orphan work — local DB work only, NO network. Verification jobs are
  // deferred here (deferVerification) and picked up by the background drain below.
  const drainSync = (): void => {
    drainReconciliation({ store, now })
    drainOrphans()
    hint()
  }

  // Origin verification (spec §7.1) rides the SAME claim ordering, but its bounded
  // fetch is NETWORK I/O — up to 10 s per batch key — so it runs ONLY on the
  // scheduler's background cadence (scheduler.tick calls this), never pre-listen
  // and never on a request path. Production posture matches acquisition
  // (server.ts): default global fetch, no injected DNS lookup.
  const verificationRunner = createVerificationRunner({ db, store, now })
  const pruneHistory = createFetchHistoryPruner()
  const drainVerification = async (): Promise<void> => {
    await drainReconciliationAsync({
      store, now,
      runVerificationBatch: (i) => verificationRunner.runVerificationBatch(i.claim, i.now),
    })
    drainOrphans()
    hint()
    // Read live, like the retention settings below.
    const days = fetchHistoryDays(await input.getSetting?.('fetch_history_days'))
    db.write((tx) => pruneHistory(tx, { days, now: now() }))
  }

  // Wrap the acquisition engine so every committed acquisition (scheduled OR admin
  // refresh) is followed by a reconciliation + orphan drain and a wake-up hint.
  const wrapped: AcquisitionEngine = {
    inFlight: (id) => acquisition.inFlight(id),
    async acquireSource(id, reason, signal) {
      const r = await acquisition.acquireSource(id, reason, signal)
      if (!('kind' in r)) {
        drainSync()
        // Retention settings are read LIVE, here, after the drain -- not baked
        // in at construction -- so an admin's change to either cap takes
        // effect on the very next poll of any source, no restart needed.
        const getSetting = input.getSetting ?? (async () => undefined)
        const maxCount = Number((await getSetting('max_remote_items_per_source')) ?? '0')
        const maxAgeDays = Number((await getSetting('max_remote_item_age_days')) ?? '0')
        if (maxCount > 0 || maxAgeDays > 0) {
          db.write((tx) => {
            const trimNow = now()
            const removedItemIds = trimSourceToCap(tx, { sourceId: id, maxCount, maxAgeDays, now: trimNow })
            // Trim can run on every poll of an over-cap source, so it appends a
            // 'remove' per actually-removed item -- NOT a reset (finding 2): an
            // unconditional reset closes every connected client's stream
            // (see the stored-reset `done: true` handling below), which is fine
            // for the rare purge/reap path but wrong for a routine, repeatable trim.
            for (const removedId of removedItemIds) {
              appendJournal(tx, { kind: 'remove', logicalItemId: removedId, changeMask: 'presentation' }, trimNow)
            }
          })
        }
      }
      return r
    },
  }

  // The v2 inbound push lifecycle (V4 §1.2-1.4), built HERE — the one composition
  // root — over the WRAPPED engine, so a push-delivered acquisition drains
  // reconciliation and hints the stream exactly as a poll does. Handing it to the
  // scheduler is what makes registration, renewal and the purge run at all;
  // test/logical-push-callbacks.test.ts drives a real runtime through a poll pass
  // and asserts a lease row is written, so dropping this argument goes red.
  const push = createLogicalPush({ db, store, config, acquisition: wrapped, fetchFn: input.fetchFn, lookupFn: input.lookupFn })

  // The poll tick runs post-listen (server.ts fires it via scheduler.start after it
  // awaits `ready`, and each subsequent tick is a background timer), so yielding a
  // macrotask between per-source acquisitions lets pending HTTP callbacks — SSR /,
  // real clients — run instead of starving behind the burst. setImmediate targets
  // the check phase, where socket-read/HTTP callbacks are queued; a microtask yield
  // (queueMicrotask/await Promise.resolve) would NOT let them in, which is exactly
  // why the awaited fetches alone did not prevent the starvation. The pre-listen
  // drainSync path takes no breather and stays synchronous (I1: nothing awaited does
  // network I/O), so this is the ONE place a real breather is wired.
  const breather: Breather = () => new Promise((resolve) => { setImmediate(resolve) })
  const scheduler = createScheduler({ store, acquisition: wrapped, config, now, drainVerification, push, breather })

  const ready = (async (): Promise<void> => {
    activateLogicalV2(db, now())
    healOrphanedRuns(db, now())
    // Startup drain: pick up pending/retrying jobs and pending orphan work a crash
    // may have left, then start the serial poll loop. NOTHING here awaits network
    // I/O — server.ts awaits this promise BEFORE it listens, so a crash-left
    // verification backlog must never delay the process accepting traffic.
    drainSync()
    scheduler.start()
  })()

  return {
    scheduler,
    acquisition: wrapped,
    streamSource,
    push,
    ready,
    drainVerification,
    async stop() { scheduler.stop() },
  }
}
