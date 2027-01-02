import type { DatabaseContext, ReadTx } from './database.ts'
import type {
  LogicalItemDto, JournalMetadata,
  AdminRunProjection, AdminReconciliationJobSummary, AdminPage,
  RunCursor, JobCursor, AdminFetchProjection, AdminReconciliationCounters, AdminAcquisitionCounters,
  ItemAuditEvent,
} from './types.ts'
import type { User, CommandEnvelope, PushProtocol } from '../domain/types.ts'
import type { PushRowV2 } from './push.ts'
import { getJournalMetadata, snapshotJournalCursor, appendJournal } from './journal.ts'
import { HandleTakenError } from '../domain/types.ts'
import { assertHandleUnreserved, keepOldHandle } from './schema.ts'
import type { PictureRef } from '../storage/pictures-sqlite.ts'
import type { EventDto } from '../domain/event.ts'
import { followedTags, followTag, tagsOfMember, unfollowTag, type FollowInput, type TagFollow } from './tags.ts'
import { addChannel, channelsOf, contentsOf, deleteChannel, forgetLinks, newAddress, orderChannels, placeNew, renameChannel, setLinks, setPublic, sortFeeds, tagRef, type Channel, type Followed, type FollowKind } from './channels.ts'
import { isPersonsFeed } from './person-of.ts'
import { countUnread, markAllRead, markRead, markReadFrom, markUnread, newestArrival, placeOf, unreadAmong, unreadIn } from './unread.ts'
import { goersOf, type Goer } from './going.ts'
import { cancelEvent, createAct, createLocalPost, editLocalPost, deleteLocalPost, deleteLocalAccount } from './local.ts'
import type { ReplyPage } from '../storage/page-cards-sqlite.ts'
import type { RemovalActor } from './local.ts'
import { answeredAt } from './acquisition.ts'
import { claimReconciliation, reconcileClaim, recordReconciliationFailure, deferVerification } from './reconcile.ts'
import { resolveVerificationBatch } from './verification.ts'
import type { ResolveVerificationInput } from './types.ts'
import { answering } from './answered.ts'
import { farBelow, type FarReply } from '../conversations/store.ts'
import { claimOrphanWork, adoptOrphans, projectThread } from './threading.ts'
import { projectItem, projectTimeline, projectHistory, aboutOf, projectLocalActivity, projectForYou, countForYou, repliesByFeed, resolveLocalAccount, resolvePublisher, rankAttribution, itemOrdinaryVisible } from './projector.ts'
import type { EvidenceLevel, ForYou } from './projector.ts'
import type { AnsweredDto, Does, StartDto, ProjectionViewer, TimelineQuery, LogicalTimelineEnvelope, LogicalHistoryEnvelope, LogicalThreadEnvelope, PublicLocalAccount, PublicPublisher } from './types.ts'
import type { AdminItemDetail, AdminDeliveryRow, AdminClaimRow, AdminConflictRow, AdminSourceItemRow, TombstoneView } from './types.ts'
import type { ReconciliationClaim, ReconcileClaimInput, ReconcileResult, RecordJobFailureInput } from './types.ts'
import type { OrphanClaim, AdoptOrphansInput, AdoptOrphansResult } from './types.ts'
import type { WriteTx } from './database.ts'
import { encodeCursor } from '../domain/cursor.ts'
import { clampLimit } from '../domain/source-repository.ts'
import { itemsAt } from '../webmentions/store.ts'
import { isBare, storedAct } from './acts.ts'
import { leaving, numbersOf, rowsOf, type Leave, type Numbers, type Row } from './numbers.ts'
import { approvedInstancePrefixes, prefixUpperBound } from './membership.ts'
import { rowToItemAuditEvent, hideItem, restoreItem } from './moderation.ts'
import type { ItemAuditRow } from './moderation.ts'
import type { ModerationCommandInput, ItemModerationResult } from './types.ts'
import { claimFanout, processFanoutBatch } from './fanout.ts'
import type { FanoutClaim, FanoutBatchResult } from './fanout.ts'
import { isTombstoned, unblockTombstone } from './tombstones.ts'
import type { UnblockCommandInput, UnblockResult } from './tombstones.ts'
import { deriveRoot as adminDeriveRoot } from './roots.ts'
import { mutualPeople, peoplePublic, type ListedPerson, type PeerPerson } from './peers.ts'
import { editableText, findPeople, type NamedPerson } from './mentions.ts'

// Bounded transactional reads/writes over the logical-v2 schema (plan File map,
// VP6: the concrete factory is exported and TS infers its type — no LogicalStore
// interface).

// What a snapshot callback can read.
export type ReadSeam = {
  getJournalMetadata(): JournalMetadata
  projectItem(id: string, viewer: ProjectionViewer): LogicalItemDto | undefined
  projectTimeline(query: TimelineQuery): LogicalTimelineEnvelope
  projectThread(id: string, viewer: ProjectionViewer): LogicalThreadEnvelope | undefined
  projectHistory(id: string, viewer: ProjectionViewer): LogicalHistoryEnvelope | undefined
  projectLocalActivity(opts: { authorId: string | null; limit: number }): LogicalItemDto[]
  projectForYou(input: Parameters<typeof projectForYou>[1]): ForYou
  countForYou(userId: string): number
  // Whom a post answers, and what began the conversation of one: answered.ts.
  answeredOf(item: LogicalItemDto): AnsweredDto | null
  startOf(postId: string): StartDto | null
  // What connected sites tell of the answers in a conversation: conversations/store.ts.
  farBelow(items: LogicalItemDto[]): FarReply[]
  repliesByFeed(postIds: string[]): Map<string, string[]>
  resolveLocalAccount(handle: string, viewerId?: string | null): PublicLocalAccount | undefined
  resolvePublisher(publisherId: string): PublicPublisher | undefined
  journalCursor(): string
  // Which of these posts a member has not read, and up to when a page read now is complete.
  unreadOf(userId: string, ids: string[]): { unread: Set<string>; asOf: string }
  // All unread posts of one channel, and where a post stands in timelines.
  unreadIn(userId: string, channel: string): { id: string; at: string }[]
  placeOf(id: string): { id: string; at: string } | null
  // Whether a feed is a person's: of a member of a connected site.
  isPersonsFeed(url: string): boolean
  peoplePublic(): ListedPerson[]
  mutualPeople(publicUrl: string | null, now: string): PeerPerson[]
  editableText(input: Parameters<typeof editableText>[1]): string | undefined
  findPeople(input: Parameters<typeof findPeople>[1]): NamedPerson[] | undefined
}

function makeReadTx(tx: ReadTx, publicUrl: string | null): ReadSeam {
  const answered = answering(tx, publicUrl) // remembers for this one snapshot
  return {
    getJournalMetadata: () => getJournalMetadata(tx),
    projectItem: (id, viewer) => projectItem(tx, id, viewer, publicUrl),
    projectTimeline: (query) => projectTimeline(tx, query, publicUrl),
    // projectThread takes projectItem as an INJECTED dependency (Task 7's clean
    // structure-vs-policy seam); bind it to the real projector here.
    projectThread: (id, viewer) => projectThread(tx, id, (cid) => projectItem(tx, cid, viewer, publicUrl)),
    projectHistory: (id, viewer) => projectHistory(tx, id, viewer),
    projectLocalActivity: (opts) => projectLocalActivity(tx, opts, publicUrl),
    projectForYou: (input) => {
      const found = projectForYou(tx, input, publicUrl)
      return { ...found, entries: found.entries.map((e) => (e.yours ? { ...e, yours: { ...e.yours, start: answered.startOf(e.yours.id) } } : e.item ? { ...e, item: { ...e.item, answers: answered.of(e.item) } } : e)) }
    },
    answeredOf: (item) => answered.of(item),
    startOf: (postId) => answered.startOf(postId),
    farBelow: (items) => farBelow(tx, items, publicUrl),
    repliesByFeed: (postIds) => repliesByFeed(tx, postIds),
    countForYou: (userId) => countForYou(tx, userId),
    resolveLocalAccount: (handle, viewerId) => resolveLocalAccount(tx, handle, viewerId),
    resolvePublisher: (publisherId) => resolvePublisher(tx, publisherId),
    journalCursor: () => snapshotJournalCursor(tx),
    unreadOf: (userId, ids) => ({ unread: unreadAmong(tx, userId, contentsOf(tx, userId), ids), asOf: newestArrival(tx) }),
    unreadIn: (userId, channel) => unreadIn(tx, userId, contentsOf(tx, userId), channel),
    placeOf: (id) => placeOf(tx, id),
    isPersonsFeed: (url) => isPersonsFeed(tx, url),
    peoplePublic: () => peoplePublic(tx),
    mutualPeople: (publicUrl, now) => mutualPeople(tx, publicUrl, now),
    editableText: (input) => editableText(tx, input),
    findPeople: (input) => findPeople(tx, input),
  }
}

// --- v2 inbound push rows (V4 Task 2, spec §1.2) -----------------------------
// push_subscriptions_v2, keyed by source. Two states only.
const PUSH_COLUMNS = `id, source_id, mode, endpoint, topic, callback_token, secret, state, expires_at, created_at`

interface PushRow {
  id: string; source_id: string; mode: PushProtocol; endpoint: string; topic: string
  callback_token: string; secret: string | null; state: 'pending' | 'active'
  expires_at: string; created_at: string
}

function toPushRowV2(r: PushRow): PushRowV2 {
  return {
    id: r.id, sourceId: r.source_id, mode: r.mode, endpoint: r.endpoint, topic: r.topic,
    callbackToken: r.callback_token, secret: r.secret, state: r.state, expiresAt: r.expires_at, createdAt: r.created_at,
  }
}

// --- admin acquisition projections (spec §6.2-6.3) ---------------------------
// The run row (acquisition_runs_v2) stores outcome/counters/timestamps but NOT
// the final effective URL, HTTP status, or parser adapter/version — Task 4's
// schema has no columns for them. So the projection derives effectiveUrl from the
// run's redirect evidence (else the source's canonical URL), maps not_modified to
// 304.
// ponytail: derive effectiveUrl/httpStatus from what the run persists; add run
// columns only if an operator needs the exact final status of a parsed poll.

const RUN_COLUMNS = `id, source_id, reason, status, started_at, acquisition_committed_at, completed_at, outcome, counters_json, failure_category, diagnostic`

interface RunRow {
  id: string
  source_id: string
  reason: 'scheduled' | 'administrator_refresh'
  status: 'processing' | 'terminal'
  started_at: string
  acquisition_committed_at: string | null
  completed_at: string | null
  outcome: AdminFetchProjection['outcome']
  counters_json: string
  failure_category: AdminFetchProjection['failureCategory']
  diagnostic: string | null
}

// Overall run terminality (spec §2.1: terminal = pending + processing + retrying
// = 0). The row's own status tracks the acquisition transaction; a run is only
// "terminal" for admin purposes once no reconciliation job is still open.
function overallStatus(tx: ReadTx, row: RunRow): 'terminal' | 'processing' {
  if (row.status === 'processing') return 'processing'
  const n = (tx.prepare(`SELECT COUNT(*) AS n FROM reconciliation_jobs_v2 WHERE run_id = ? AND status IN ('pending','processing','retrying')`).get(row.id) as { n: number }).n
  return n === 0 ? 'terminal' : 'processing'
}

function reconciliationCounters(tx: ReadTx, runId: string): AdminReconciliationCounters {
  const rows = tx.prepare(`SELECT status, failure_category, COUNT(*) AS n FROM reconciliation_jobs_v2 WHERE run_id = ? GROUP BY status, failure_category`).all(runId) as { status: string; failure_category: string | null; n: number }[]
  const c: AdminReconciliationCounters = { reconciled: 0, conflicted: 0, pending: 0, processing: 0, retrying: 0, failed: 0, failedByCategory: { operationalExhausted: 0, invariantOrDataFailure: 0 } }
  for (const r of rows) {
    if (r.status === 'reconciled') c.reconciled += r.n
    else if (r.status === 'conflicted') c.conflicted += r.n
    else if (r.status === 'pending') c.pending += r.n
    else if (r.status === 'processing') c.processing += r.n
    else if (r.status === 'retrying') c.retrying += r.n
    else if (r.status === 'failed') {
      c.failed += r.n
      if (r.failure_category === 'operational_exhausted') c.failedByCategory.operationalExhausted += r.n
      else if (r.failure_category === 'invariant_or_data_failure') c.failedByCategory.invariantOrDataFailure += r.n
    }
  }
  return c
}

function runProjection(tx: ReadTx, row: RunRow): AdminRunProjection {
  return {
    model: 'logical-v2',
    runId: row.id,
    sourceId: row.source_id,
    status: overallStatus(tx, row),
    statusLocation: `/admin/acquisition-runs/${row.id}`,
    fetch: {
      outcome: row.outcome,
      effectiveUrl: answeredAt(tx, row.id) ?? null,
      httpStatus: row.outcome === 'not_modified' ? 304 : null,
      failureCategory: row.failure_category,
      diagnostic: row.diagnostic,
    },
    acquisition: JSON.parse(row.counters_json) as AdminAcquisitionCounters,
    reconciliation: reconciliationCounters(tx, row.id),
  }
}

const JOB_COLUMNS = `id, created_at, status, attempts, next_attempt_at, failure_category, diagnostic`
interface JobRow {
  id: string
  created_at: string
  status: AdminReconciliationJobSummary['status']
  attempts: number
  next_attempt_at: string | null
  failure_category: AdminReconciliationJobSummary['failureCategory']
  diagnostic: string | null
}

// The refresh command ledger decision (spec §6.2), read from acquisition_commands_v2.
export type RefreshLedgerCheck =
  | { kind: 'fresh' }
  | { kind: 'conflict' }
  | { kind: 'refused'; refusal: unknown }
  | { kind: 'replay'; runId: string }

// --- V3 admin review reads (Task 8, spec §7.3) -------------------------------
// Every section is inline-capped at ADMIN_SECTION_CAP newest-first (ponytail:
// inline caps, no cursors; paginate a section only when a real item ever exceeds
// 100). Raw evidence is BOUNDED text (Core returns semantic text; Web renders):
// truncated, never HTML-rendered here.
const ADMIN_SECTION_CAP = 100
const ADMIN_RAW_EVIDENCE_CAP = 4096
const ADMIN_ANON: ProjectionViewer = { localAccountId: null }

function boundText(s: string, cap: number): string {
  return s.length > cap ? s.slice(0, cap) : s
}

interface AdminItemRow {
  id: string; origin: 'local' | 'remote'; timeline_sort_at: string
  parent_state: string; parent_logical_item_id: string | null
  selected_delivery_id: string | null; selected_publisher_id: string | null
  hidden_at: string | null; structural_tombstone: number
}

// The five terminal/moderation states (spec §5.3, §1.1): structural tombstone and
// deleted-local markers first, then hidden, then ordinary-visible vs unsupported
// (no ordinary-eligible delivery) via THE shared projector gate.
function adminItemState(tx: ReadTx, row: { id: string; hidden_at: string | null; structural_tombstone: number }): AdminItemDetail['state'] {
  if (row.structural_tombstone === 1) return 'structural_tombstone'
  if (tx.prepare(`SELECT 1 FROM logical_deleted_local_v2 WHERE logical_item_id = ? LIMIT 1`).get(row.id)) return 'deleted_local'
  if (row.hidden_at != null) return 'hidden'
  return projectItem(tx, row.id, ADMIN_ANON) !== undefined ? 'ordinary' : 'unsupported'
}

function adminItemDetail(tx: ReadTx, id: string): AdminItemDetail | undefined {
  const li = tx.prepare(
    `SELECT id, origin, timeline_sort_at, parent_state, parent_logical_item_id, selected_delivery_id, selected_publisher_id, hidden_at, structural_tombstone
     FROM logical_items_v2 WHERE id = ?`,
  ).get(id) as AdminItemRow | undefined
  if (!li) return undefined

  // TRUE totals (independent of the per-section caps).
  const one = (sql: string, ...args: unknown[]): number => (tx.prepare(sql).get(...args) as { n: number }).n
  const counts = {
    deliveries: one(`SELECT COUNT(*) AS n FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND logical_item_id = ?`, id),
    claims: one(`SELECT COUNT(*) AS n FROM publisher_claims_v2 WHERE logical_item_id = ?`, id),
    conflicts: one(`SELECT COUNT(*) AS n FROM logical_conflicts_v2 WHERE logical_item_id = ?`, id),
    audit: one(`SELECT COUNT(*) AS n FROM item_audit_v2 WHERE logical_item_id = ?`, id),
  }

  // deliveries (cap, newest-first)
  const deliveryRows = tx.prepare(
    `SELECT d.id, d.source_id, d.key_kind, d.key, d.first_seen_at
     FROM deliveries_v2 d
     JOIN logical_identity_keys_v2 ik ON ik.key = d.id AND ik.kind = 'delivery'
     WHERE ik.logical_item_id = ?
     ORDER BY d.first_seen_at DESC, d.id DESC LIMIT ?`,
  ).all(id, ADMIN_SECTION_CAP) as { id: string; source_id: string; key_kind: string; key: string; first_seen_at: string }[]
  const deliveries: AdminDeliveryRow[] = deliveryRows.map((d) => {
    const gov = tx.prepare(`SELECT governance FROM remote_sources_v2 WHERE id = ?`).get(d.source_id) as { governance: string } | undefined
    const hasEligibleVersion = tx.prepare(
      `SELECT 1 FROM observation_versions_v2 v JOIN reconciliation_jobs_v2 j ON j.observation_version_id = v.id AND j.kind = 'observation'
       WHERE v.delivery_id = ? AND j.status IN ('reconciled','conflicted') LIMIT 1`,
    ).get(d.id) !== undefined
    return { deliveryId: d.id, sourceId: d.source_id, eligible: gov?.governance === 'allowed' && hasEligibleVersion, keyKind: d.key_kind, key: d.key, firstSeenAt: d.first_seen_at }
  })

  // claims (cap, newest-first) — conflictIds are the conflicts sharing the claim's version
  const claimRows = tx.prepare(
    `SELECT id, evidence_level, publisher_id, first_seen_at, observation_version_id FROM publisher_claims_v2 WHERE logical_item_id = ? ORDER BY first_seen_at DESC, id DESC LIMIT ?`,
  ).all(id, ADMIN_SECTION_CAP) as { id: string; evidence_level: EvidenceLevel; publisher_id: string; first_seen_at: string; observation_version_id: string }[]
  const claims: AdminClaimRow[] = claimRows.map((c) => ({
    claimId: c.id, evidenceLevel: c.evidence_level, publisherId: c.publisher_id, firstSeenAt: c.first_seen_at, observationVersionId: c.observation_version_id,
    conflictIds: (tx.prepare(`SELECT id FROM logical_conflicts_v2 WHERE observation_version_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`).all(c.observation_version_id, ADMIN_SECTION_CAP) as { id: string }[]).map((r) => r.id),
  }))

  // conflicts (cap, newest-first)
  const conflictRows = tx.prepare(
    `SELECT id, kind, evidence_json, logical_item_id, observation_version_id, created_at FROM logical_conflicts_v2 WHERE logical_item_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).all(id, ADMIN_SECTION_CAP) as { id: string; kind: string; evidence_json: string; logical_item_id: string | null; observation_version_id: string | null; created_at: string }[]
  const conflicts: AdminConflictRow[] = conflictRows.map((c) => ({ conflictId: c.id, kind: c.kind, disputed: boundText(c.evidence_json, ADMIN_RAW_EVIDENCE_CAP), logicalItemId: c.logical_item_id, observationVersionId: c.observation_version_id, createdAt: c.created_at }))

  // verification (cap, newest-first): one row per check; attempts from the batch job
  const checkRows = tx.prepare(
    `SELECT publisher_feed_url, state, batch_key, resolved_at FROM verification_checks_v2 WHERE logical_item_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).all(id, ADMIN_SECTION_CAP) as { publisher_feed_url: string; state: 'pending' | 'verified' | 'unverified'; batch_key: string; resolved_at: string | null }[]
  const verification = checkRows.map((c) => {
    const job = tx.prepare(`SELECT attempts FROM reconciliation_jobs_v2 WHERE kind = 'verification' AND verification_batch_key = ? ORDER BY attempts DESC LIMIT 1`).get(c.batch_key) as { attempts: number } | undefined
    return { publisherFeedUrl: c.publisher_feed_url, state: c.state, attempts: job?.attempts ?? 0, lastCheckedAt: c.resolved_at }
  })

  // selected: stored hints + the selected publisher's strongest claim level
  const selLevels = li.selected_publisher_id
    ? (tx.prepare(`SELECT evidence_level FROM publisher_claims_v2 WHERE logical_item_id = ? AND publisher_id = ?`).all(id, li.selected_publisher_id) as { evidence_level: EvidenceLevel }[]).map((r) => r.evidence_level)
    : []

  return {
    model: 'logical-v2',
    logicalItemId: li.id,
    origin: li.origin,
    state: adminItemState(tx, li),
    hiddenAt: li.hidden_at,
    selected: { deliveryId: li.selected_delivery_id, publisherId: li.selected_publisher_id, attributionLevel: rankAttribution(selLevels) },
    parentLogicalItemId: li.parent_logical_item_id,
    threadRootId: li.parent_logical_item_id ? adminDeriveRoot(tx, li.parent_logical_item_id) : null,
    counts,
    deliveries,
    claims,
    conflicts,
    verification,
  }
}

// The schedulability predicate (spec §1.3): enabled, not blocked, and either
// actively subscribed, federated, or an origin_verification member of an
// instance we federate with. Shared by listSchedulableSources (the full
// membership-check list push.ts uses), countSchedulableSources, listDueSources
// and schedulerStats (all below) — one predicate, never re-expressed.
//
// The member arm (2026-08-17) fixes a bug that predates it: verification mints
// a single_publisher source for an author's own feed and fetches it ONCE, and
// that delivery then outranks the aggregate one in display selection. Left
// unschedulable, the copy readers actually see was frozen at ingest, so no
// later change at the origin could reach them — including a removal, which
// travels as a notice at the same guid (projector.ts localRemovals), not as an
// absence.
//
// ponytail: schedulability follows the instance model — one approved instance
// makes every origin_verification source on that scheme+host pollable. That is
// how membership already works everywhere else (governance cascade, reap
// guard), but this is the first consumer that spends NETWORK on it. Narrow it
// to per-author opt-in only if a peer's author count ever makes the poll
// budget hurt.
//
// Prefixes are computed by instancePrefix and bound as parameters rather than
// re-derived in SQL: membership.ts is the one definition of what an instance
// is, and a SQL copy of it would be a second one, free to drift. Every query
// below opens its WHERE with this clause, so these params always bind FIRST.
// 2^8 = 256 x the poll interval, i.e. ~4h at the 60 s default: long enough to
// stop hammering a dead feed, short enough that a recovered one returns the
// same day. ponytail: fixed, no setting — nobody has asked to tune it.
const FAILURE_BACKOFF_MAX_SHIFT = 8

function schedulableSourceWhere(tx: ReadTx): { sql: string; params: string[] } {
  const prefixes = approvedInstancePrefixes(tx, { activeOnly: true })
  const ranges = prefixes.map(() => `(s.canonical_url >= ? AND s.canonical_url < ?)`).join(' OR ')
  const member = prefixes.length === 0 ? '' : ` OR (s.provenance = 'origin_verification' AND (${ranges}))`
  return {
    sql: `s.operation = 'enabled' AND s.governance != 'blocked'
  AND (EXISTS (SELECT 1 FROM source_subscriptions_v2 sub WHERE sub.source_id = s.id AND sub.state = 'active')
       OR EXISTS (SELECT 1 FROM federation_relationships_v2 f WHERE f.source_id = s.id)${member})`,
    params: prefixes.flatMap((p) => [p, prefixUpperBound(p)]),
  }
}

// The local-mutation write seam (Task 3): each command runs inside ONE db.write()
// so local storage, logical metadata, and journal effects commit atomically (spec
// §2.6). service.ts routes local mutations here.
export function createLogicalStore(db: DatabaseContext, { publicUrl = null }: { publicUrl?: string | null } = {}) {
  return {
    snapshot<T>(fn: (tx: ReadSeam) => T): T {
      return db.read((tx) => fn(makeReadTx(tx, publicUrl)))
    },
    createLocalPost(input: { author: User; title?: string; content: string; replyToId: string | null; now: string; published?: string; publicUrl?: string | null; answersPage?: string; replyPage?: ReplyPage; pictures?: PictureRef[]; event?: EventDto; once?: string }): LogicalItemDto {
      return db.write((tx) => createLocalPost({ tx, ...input }))
    },
    // The reply-target gate: true iff the id is a local post or an
    // ordinary-visible remote logical item — exactly what a reader can see,
    // so exactly what a reply may target (the v1 posts lookup alone rejects
    // every remote item under v2). Not a bare like, bookmark or repost: nothing there to answer.
    replyTargetVisible(id: string): boolean {
      return db.read((tx) => {
        const act = storedAct(tx, id)
        return itemOrdinaryVisible(tx, id) && !(act && isBare(act))
      })
    },
    // Null when the post it is about is hidden or gone by now.
    createAct(input: Omit<Parameters<typeof createAct>[0], 'tx' | 'publicUrl'>): ReturnType<typeof createAct> {
      return db.write((tx) => createAct({ tx, publicUrl, ...input }))
    },
    aboutOf(id: string): string | null {
      return db.read((tx) => aboutOf(tx, id, publicUrl)?.url ?? null)
    },
    // What a like, repost or bookmark without words does; null for any other post.
    bareAct(id: string): Does | null {
      return db.read((tx) => {
        const act = storedAct(tx, id)
        return act && isBare(act) ? act.does : null
      })
    },
    // Who liked, reposted, quoted, bookmarked or mentioned it.
    rowsOf: (id: string, only?: Parameters<typeof rowsOf>[3]): Row[] => db.read((tx) => rowsOf(tx, id, publicUrl, only)),
    numbersOf(ids: string[], viewerId: string | null): Map<string, Numbers> {
      return db.read((tx) => numbersOf(tx, ids, viewerId, publicUrl))
    },
    itemsAt(page: string): string[] {
      return db.read((tx) => itemsAt(tx, page))
    },
    editLocalPost(input: { postId: string; authorId: string; title?: string; content: string; now: string; pictures?: PictureRef[]; event?: EventDto }): ReturnType<typeof editLocalPost> {
      return db.write((tx) => editLocalPost({ tx, publicUrl, ...input }))
    },
    cancelEvent(input: { postId: string; now: string }): boolean {
      return db.write((tx) => cancelEvent({ tx, ...input }))
    },
    // Whom and what For you does not tell a member of in its lines.
    leaving: (userId: string): Leave => db.read((tx) => leaving(tx, userId)),
    goersOf(id: string, leave?: Leave): Goer[] {
      return db.read((tx) => goersOf(tx, id, publicUrl, leave))
    },
    deleteLocalPost(input: { postId: string; actor: RemovalActor; now: string }): void {
      db.write((tx) => deleteLocalPost({ tx, ...input }))
    },
    deleteLocalAccount(input: { accountId: string; actorId: string; now: string }): void {
      db.write((tx) => deleteLocalAccount({ tx, ...input }))
    },

    // Only ever forward, and never past now, or posts still to come would count as seen.
    markForYouSeen({ userId, asOf, now }: { userId: string; asOf: string; now: string }): void {
      db.write((tx) => tx.prepare(
        `INSERT INTO for_you_seen (user_id, seen_at) VALUES (?, MIN(?, ?))
         ON CONFLICT (user_id) DO UPDATE SET seen_at = MAX(seen_at, excluded.seen_at)`,
      ).run(userId, asOf, now))
    },

    // --- V1 membership/profile bridge (Task 9, spec §3.7) -----------------
    // service.ts routes local-account follow/unfollow and profile
    // edits here so the domain mutation and its single Personal-membership reset
    // commit in one atomic write. A reset is appended only when a row actually
    // changes (an idempotent re-follow/unfollow appends nothing); a profile edit
    // is an explicit command and always appends one. No source generation moves —
    // these are membership/identity, not source policy. No fan-out.
    addLocalFollow(input: { followerId: string; followedId: string; now: string }): void {
      db.write((tx) => {
        // follows has only its composite PK, so a bare DO NOTHING targets it.
        const r = tx.prepare(`INSERT INTO follows (follower_id, followed_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(input.followerId, input.followedId, input.now)
        if (r.changes > 0) appendJournal(tx, { kind: 'reset', changeMask: 'barrier' }, input.now)
      })
    },
    // Following a tag, or no more: then Following holds other posts.
    setTagFollow(input: FollowInput, on: boolean, now: string): void {
      db.write((tx) => {
        if (!on) forgetLinks(tx, input.userId, 'tag', tagRef(input))
        if (on ? followTag(tx, input, now) : unfollowTag(tx, input)) appendJournal(tx, { kind: 'reset', changeMask: 'barrier' }, now)
      })
    },
    followedTags(userId: string): TagFollow[] {
      return db.read((tx) => followedTags(tx, userId, (id) => resolvePublisher(tx, id)?.displayName))
    },
    // A member's channels. None of this writes to the journal: nobody else's page changes, and a reset would reload every open one.
    channels(userId: string): { channels: (Channel & { unread: number })[]; all: number; follows: Followed[] } {
      return db.read((tx) => {
        const follows = contentsOf(tx, userId), unread = countUnread(tx, userId, follows)
        return { channels: channelsOf(tx, userId).map((c) => ({ ...c, unread: unread[c.id] })), all: unread.all, follows }
      })
    },
    // Those on the member's profile, or the one with this key in its address. holds: feeds by their id, members by theirs.
    sharedChannels(userId: string, key?: string): { name: string; opml: string; holds: string[] }[] {
      return db.read((tx) => {
        const shared = channelsOf(tx, userId).filter((c) => (key === undefined ? c.isPublic : c.opml === key))
        const follows = shared.length ? contentsOf(tx, userId).filter((f) => f.kind !== 'tag') : []
        return shared.map((c) => ({ name: c.name, opml: c.opml!, holds: follows.filter((f) => f.channels.includes(c.id)).map((f) => f.ref) }))
      })
    },
    newAddress: (userId: string, id: string): boolean => db.write((tx) => newAddress(tx, userId, id)),
    setPublic: (userId: string, id: string, on: boolean): boolean => db.write((tx) => setPublic(tx, userId, id, on)),
    sortFeeds: (userId: string, id: string, refs: string[], on: boolean): number | null => db.write((tx) => sortFeeds(tx, userId, id, refs, on)),
    hasChannel: (userId: string, id: string): boolean => db.read((tx) => channelsOf(tx, userId).some((c) => c.id === id)),
    addChannel: (userId: string, name: string): Channel => db.write((tx) => addChannel(tx, userId, name)),
    renameChannel: (userId: string, id: string, name: string): Channel | null => db.write((tx) => renameChannel(tx, userId, id, name)),
    deleteChannel: (userId: string, id: string): boolean => db.write((tx) => deleteChannel(tx, userId, id)),
    orderChannels: (userId: string, ids: string[]): void => db.write((tx) => orderChannels(tx, userId, ids)),
    placeNew: (userId: string, kind: FollowKind, ref: string, channels: string[]): void => db.write((tx) => placeNew(tx, userId, kind, ref, channels)),
    setLinks: (userId: string, kind: FollowKind, ref: string, channels: string[]): boolean => db.write((tx) => setLinks(tx, userId, kind, ref, channels)),
    markRead: (userId: string, ids: string[]): void => db.write((tx) => markRead(tx, userId, ids)),
    markReadFrom: (userId: string, channel: string, id: string): void => db.write((tx) => markReadFrom(tx, userId, contentsOf(tx, userId), channel, id)),
    markUnread: (userId: string, ids: string[]): number => db.write((tx) => markUnread(tx, userId, ids)),
    markAllRead: (userId: string, channel: string, asOf: string): void => db.write((tx) => markAllRead(tx, userId, contentsOf(tx, userId), channel, asOf)),
    tagsOfMember(userId: string): string[] {
      return db.read((tx) => tagsOfMember(tx, userId))
    },
    removeLocalFollow(input: { followerId: string; followedId: string; now: string }): void {
      db.write((tx) => {
        const r = tx.prepare(`DELETE FROM follows WHERE follower_id = ? AND followed_id = ?`).run(input.followerId, input.followedId)
        forgetLinks(tx, input.followerId, 'person', input.followedId)
        if (r.changes > 0) appendJournal(tx, { kind: 'reset', changeMask: 'barrier' }, input.now)
      })
    },
    // Mirrors SqliteRepository.updateUserProfile (the SHARED reservation guard +
    // RETURNING + HandleTakenError on a UNIQUE collision), plus the reset.
    // Column-named UPDATE; the caller has already normalized handle/displayName.
    // This is the rename service.ts takes, so the guard MUST run here;
    // it runs inside this write, so check and rename are one transaction.
    updateUserProfile(userId: string, patch: { handle?: string; displayName?: string }): User {
      return db.write((tx) => {
        if (patch.handle !== undefined) {
          assertHandleUnreserved(tx, patch.handle, userId)
          keepOldHandle(tx, userId, patch.handle)
          // Websites link to the old address: a new handle starts with no marks.
          tx.prepare(
            `UPDATE profile_links SET verified_at = NULL, checked_at = NULL
             WHERE user_id = ? AND (SELECT handle FROM users WHERE id = user_id) <> ?`,
          ).run(userId, patch.handle)
        }
        const sets: string[] = []
        const args: unknown[] = []
        if (patch.handle !== undefined) { sets.push('handle = ?'); args.push(patch.handle) }
        if (patch.displayName !== undefined) { sets.push('display_name = ?'); args.push(patch.displayName) }
        const cols = `id, kind, handle, display_name, feed_url, created_at, auth_user_id, feed_type`
        type Row = { id: string; kind: 'local' | 'remote'; handle: string; display_name: string; feed_url: string | null; created_at: string; auth_user_id: string | null; feed_type: User['feedType'] }
        let row: Row | undefined
        try {
          row = sets.length === 0
            ? tx.prepare(`SELECT ${cols} FROM users WHERE id = ?`).get(userId) as Row | undefined
            : tx.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ? RETURNING ${cols}`).get(...args, userId) as Row | undefined
        } catch (err) {
          if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new HandleTakenError('handle already taken')
          throw err
        }
        if (!row) throw new Error(`updateUserProfile: unknown user ${userId}`)
        if (sets.length > 0) appendJournal(tx, { kind: 'reset', changeMask: 'barrier' }, new Date().toISOString())
        return { id: row.id, kind: row.kind, handle: row.handle, displayName: row.display_name, feedUrl: row.feed_url, createdAt: row.created_at, authUserId: row.auth_user_id, feedType: row.feed_type }
      })
    },
    // --- reconciliation write seam (Task 6) -------------------------------
    // The in-process serial drain (reconcile.ts) drives these. claim + reconcile
    // are separate transactions per the two-transaction spirit (spec §2.3): claim
    // commits 'processing' before the job transaction runs; a rolled-back job
    // transaction records its failure in this SEPARATE small transaction.
    claimReconciliation(now: string): ReconciliationClaim | null {
      return db.write((tx) => claimReconciliation(tx, now))
    },
    reconcileClaim(input: ReconcileClaimInput): ReconcileResult {
      return db.write((tx) => reconcileClaim(tx, input, publicUrl))
    },
    recordReconciliationFailure(input: RecordJobFailureInput): void {
      db.write((tx) => recordReconciliationFailure(tx, input))
    },

    // --- bounded origin verification (Task 4, spec §7.1) ------------------
    // The verification enqueue (verification.ts scheduleVerification) is called
    // directly from reconcile.ts inside V2 reconciliation's aggregate-claim
    // transaction. deferVerification lets the SYNC drain un-claim a verification
    // job (async fetch belongs to the async drain).
    deferVerification(jobId: string, now: string): void {
      db.write((tx) => deferVerification(tx, jobId, now))
    },
    // Outcome handling: ONE db.write() resolves the fetched/failed batch —
    // per-check verified/unverified, verified direct-origin evidence, the audit,
    // hint recompute, journal effect, and publisher aliases all commit atomically.
    resolveVerificationBatch(input: ResolveVerificationInput): void {
      db.write((tx) => resolveVerificationBatch(tx, input, publicUrl))
    },

    // --- orphan-work write seam (Task 7) ----------------------------------
    // The enqueue (threading.ts scheduleOrphanWork) commits inside its caller's
    // write, atomically with the alias mint that triggers it (spec §4.2); claim +
    // adopt run the continuous worker (driven by Task 10's runtime), each its own
    // transaction.
    claimOrphanWork(): OrphanClaim | null {
      return db.write((tx) => claimOrphanWork(tx))
    },
    adoptOrphans(input: AdoptOrphansInput): AdoptOrphansResult {
      return db.write((tx) => adoptOrphans(tx, input))
    },

    // --- admin acquisition reads (Task 5) ---------------------------------
    getRunProjection(runId: string): AdminRunProjection | undefined {
      return db.read((tx) => {
        const row = tx.prepare(`SELECT ${RUN_COLUMNS} FROM acquisition_runs_v2 WHERE id = ?`).get(runId) as RunRow | undefined
        return row ? runProjection(tx, row) : undefined
      })
    },
    listRuns(sourceId: string, before: RunCursor | undefined, limit: number): AdminPage<AdminRunProjection> {
      return db.read((tx) => {
        const rows = (before
          ? tx.prepare(`SELECT ${RUN_COLUMNS} FROM acquisition_runs_v2 WHERE source_id = ? AND (started_at < ? OR (started_at = ? AND id < ?)) ORDER BY started_at DESC, id DESC LIMIT ?`).all(sourceId, before.startedAt, before.startedAt, before.runId, limit + 1)
          : tx.prepare(`SELECT ${RUN_COLUMNS} FROM acquisition_runs_v2 WHERE source_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`).all(sourceId, limit + 1)) as RunRow[]
        const page = rows.slice(0, limit)
        const last = page[page.length - 1]
        const nextCursor = rows.length > limit && last ? encodeCursor(1, [last.started_at, last.id]) : null
        return { model: 'logical-v2', items: page.map((r) => runProjection(tx, r)), nextCursor }
      })
    },
    listJobs(runId: string, before: JobCursor | undefined, limit: number): AdminPage<AdminReconciliationJobSummary> {
      return db.read((tx) => {
        const rows = (before
          ? tx.prepare(`SELECT ${JOB_COLUMNS} FROM reconciliation_jobs_v2 WHERE run_id = ? AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at ASC, id ASC LIMIT ?`).all(runId, before.createdAt, before.createdAt, before.jobId, limit + 1)
          : tx.prepare(`SELECT ${JOB_COLUMNS} FROM reconciliation_jobs_v2 WHERE run_id = ? ORDER BY created_at ASC, id ASC LIMIT ?`).all(runId, limit + 1)) as JobRow[]
        const page = rows.slice(0, limit)
        const last = page[page.length - 1]
        const nextCursor = rows.length > limit && last ? encodeCursor(1, [last.created_at, last.id]) : null
        return { model: 'logical-v2', items: page.map((r) => ({ jobId: r.id, createdAt: r.created_at, status: r.status, attempts: r.attempts, nextAttemptAt: r.next_attempt_at, failureCategory: r.failure_category, diagnostic: r.diagnostic })), nextCursor }
      })
    },

    // --- hidden moderation (Task 2, spec §1.1) ----------------------------
    // Each is ONE ledger-backed BEGIN IMMEDIATE write: state change + one audit
    // record + inline single-item hint recompute + the §6 journal effect atomic.
    hideItem(input: ModerationCommandInput): ItemModerationResult {
      return db.write((tx) => hideItem(tx, input))
    },
    restoreItem(input: ModerationCommandInput): ItemModerationResult {
      return db.write((tx) => restoreItem(tx, input))
    },

    // --- purge + tombstones (Task 6, spec §5) -----------------------------
    // isTombstoned is the resolution guard (Task 7's first caller).
    isTombstoned(url: string): boolean {
      return db.read((tx) => isTombstoned(tx, url))
    },
    // Unblock (Task 7 built the free fn; Task 8 wires it): ONE ledger-backed write
    // deleting the tombstone + its aliases, creating NO source. The route maps on
    // .kind.
    unblockTombstone(input: UnblockCommandInput): UnblockResult {
      return db.write((tx) => unblockTombstone(tx, input))
    },

    // --- policy fan-out (Task 3, spec §4.1) -------------------------------
    // The enqueue (fanout.ts scheduleFanout) commits atomically with the
    // transition's reset + generation advance — storage/source-sqlite.ts calls it
    // directly, next to advancePolicyGeneration.
    // claim + processBatch drive the ONE V2 drain (reconcile.ts); each is its own
    // transaction, and a batch bounds the writer-lock hold of a full recompute.
    claimFanout(now: string): FanoutClaim | null {
      return db.write((tx) => claimFanout(tx, now))
    },
    processFanoutBatch(input: { claim: FanoutClaim; now: string }): FanoutBatchResult {
      return db.write((tx) => processFanoutBatch(tx, input))
    },

    // --- item audit reads (Task 1, spec §1.2) -----------------------------
    // Mirrors listRuns/listJobs exactly: newest-first over the immutable
    // (createdAt, id) tuple through the shared cursor codec. limit defaults to
    // 50 and clamps to [1,100] (V1's clampLimit) — Task 1 has no route yet to
    // apply that default, so the primitive owns it directly.
    listItemAudit(logicalItemId: string, cursor: { createdAt: string; id: string } | undefined, limit: number = 50): AdminPage<ItemAuditEvent> {
      return db.read((tx) => {
        const lim = clampLimit(limit)
        const COLS = `id, logical_item_id, command_id, actor_id, actor_kind, action, category, note, result_json, created_at`
        const rows = (cursor
          ? tx.prepare(`SELECT ${COLS} FROM item_audit_v2 WHERE logical_item_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?`).all(logicalItemId, cursor.createdAt, cursor.createdAt, cursor.id, lim + 1)
          : tx.prepare(`SELECT ${COLS} FROM item_audit_v2 WHERE logical_item_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`).all(logicalItemId, lim + 1)) as ItemAuditRow[]
        const page = rows.slice(0, lim)
        const last = page[page.length - 1]
        const nextCursor = rows.length > lim && last ? encodeCursor(1, [last.created_at, last.id]) : null
        return { model: 'logical-v2', items: page.map(rowToItemAuditEvent), nextCursor }
      })
    },

    // --- V3 admin review reads (Task 8, spec §7.3) ------------------------
    // Bounded item evidence detail; the source→items list (paginated, newest-first
    // over the shared (timelineSortAt, logicalItemId) tuple) carrying the source's
    // TRUE conflictCount; the unpaginated tombstone list.
    getAdminItemDetail(id: string): AdminItemDetail | undefined {
      return db.read((tx) => adminItemDetail(tx, id))
    },
    listSourceItems(sourceId: string, cursor: { timelineSortAt: string; logicalItemId: string } | undefined, limit: number): AdminPage<AdminSourceItemRow> & { conflictCount: number } {
      return db.read((tx) => {
        const lim = clampLimit(limit)
        const rows = (cursor
          ? tx.prepare(`SELECT DISTINCT li.id, li.timeline_sort_at, li.hidden_at, li.structural_tombstone FROM logical_items_v2 li JOIN logical_identity_keys_v2 ik ON ik.logical_item_id = li.id AND ik.kind = 'delivery' JOIN deliveries_v2 d ON d.id = ik.key WHERE d.source_id = ? AND (li.timeline_sort_at < ? OR (li.timeline_sort_at = ? AND li.id < ?)) ORDER BY li.timeline_sort_at DESC, li.id DESC LIMIT ?`).all(sourceId, cursor.timelineSortAt, cursor.timelineSortAt, cursor.logicalItemId, lim + 1)
          : tx.prepare(`SELECT DISTINCT li.id, li.timeline_sort_at, li.hidden_at, li.structural_tombstone FROM logical_items_v2 li JOIN logical_identity_keys_v2 ik ON ik.logical_item_id = li.id AND ik.kind = 'delivery' JOIN deliveries_v2 d ON d.id = ik.key WHERE d.source_id = ? ORDER BY li.timeline_sort_at DESC, li.id DESC LIMIT ?`).all(sourceId, lim + 1)) as { id: string; timeline_sort_at: string; hidden_at: string | null; structural_tombstone: number }[]
        const page = rows.slice(0, lim)
        const last = page[page.length - 1]
        const nextCursor = rows.length > lim && last ? encodeCursor(1, [last.timeline_sort_at, last.id]) : null
        // From this source's own stored version, not the projection: the admin has to see
        // what a blocked or quarantined source says before judging it.
        const material = tx.prepare(
          `SELECT v.canonical_material FROM logical_identity_keys_v2 ik JOIN deliveries_v2 d ON d.id = ik.key JOIN observation_versions_v2 v ON v.delivery_id = d.id
           WHERE ik.kind = 'delivery' AND ik.logical_item_id = ? AND d.source_id = ? ORDER BY v.last_seen_at DESC LIMIT 1`).pluck()
        const items: AdminSourceItemRow[] = page.map((r) => {
          const stored = material.get(r.id, sourceId) as Buffer | undefined
          const m = (stored ? JSON.parse(stored.toString('utf8')) : {}) as { title?: string | null; content?: string | null }
          return { logicalItemId: r.id, state: adminItemState(tx, r), timelineSortAt: r.timeline_sort_at, hiddenAt: r.hidden_at, title: m.title ?? null, excerpt: (m.content ?? '').slice(0, 500) }
        })
        // TRUE conflict count across ALL the source's items (not just this page) —
        // Task 9's source-detail page reads it (AdminSourceAcquisitionSummary never
        // shipped; see the dated plan note).
        const conflictCount = (tx.prepare(
          `SELECT COUNT(*) AS n FROM logical_conflicts_v2 WHERE logical_item_id IN (SELECT DISTINCT ik.logical_item_id FROM logical_identity_keys_v2 ik JOIN deliveries_v2 d ON d.id = ik.key WHERE ik.kind = 'delivery' AND d.source_id = ?)`,
        ).get(sourceId) as { n: number }).n
        return { model: 'logical-v2', items, nextCursor, conflictCount }
      })
    },
    listTombstones(): TombstoneView[] {
      return db.read((tx) => {
        const rows = tx.prepare(`SELECT id, canonical_url, action, category, note, created_at FROM blocked_source_tombstones_v2 ORDER BY created_at DESC, id DESC`).all() as { id: string; canonical_url: string; action: 'block' | 'purge'; category: TombstoneView['category']; note: string | null; created_at: string }[]
        return rows.map((r) => ({
          id: r.id, canonicalUrl: r.canonical_url, action: r.action, category: r.category, note: r.note, createdAt: r.created_at,
          aliases: (tx.prepare(`SELECT url FROM tombstone_aliases_v2 WHERE tombstone_id = ? ORDER BY url ASC`).all(r.id) as { url: string }[]).map((a) => a.url),
        }))
      })
    },

    // --- refresh command ledger (spec §6.2) -------------------------------
    checkAcquisitionCommand(command: CommandEnvelope): RefreshLedgerCheck {
      return db.read((tx) => {
        const row = tx.prepare(`SELECT request_fingerprint, run_id, refusal_json FROM acquisition_commands_v2 WHERE actor_id = ? AND command_id = ?`).get(command.actorId, command.commandId) as { request_fingerprint: string; run_id: string | null; refusal_json: string | null } | undefined
        if (!row) return { kind: 'fresh' }
        if (row.request_fingerprint !== command.requestFingerprint) return { kind: 'conflict' }
        if (row.refusal_json != null) return { kind: 'refused', refusal: JSON.parse(row.refusal_json) }
        if (row.run_id != null) return { kind: 'replay', runId: row.run_id }
        return { kind: 'fresh' }
      })
    },
    // A valid command against an unavailable source is LEDGERED so replay returns
    // the same refusal even after the source's state changes (spec §6.2).
    ledgerRefusal(input: { command: CommandEnvelope; refusal: unknown; now: string }): void {
      db.write((tx) => {
        tx.prepare(`INSERT INTO acquisition_commands_v2 (actor_id, command_id, request_fingerprint, run_id, refusal_json, created_at) VALUES (?, ?, ?, NULL, ?, ?)`)
          .run(input.command.actorId, input.command.commandId, input.command.requestFingerprint, JSON.stringify(input.refusal), input.now)
      })
    },

    // --- v2 inbound push rows (V4 Task 2, spec §1.2) ----------------------
    // The write methods take the caller's WriteTx so a registration's row and
    // whatever else the caller commits stay in one transaction.
    findPushRow(filter: { token?: string; sourceId?: string; mode?: PushProtocol; topic?: string }, opts?: { unexpiredAt?: string; state?: 'pending' | 'active' }): PushRowV2 | undefined {
      return db.read((tx) => {
        const where: string[] = []
        const args: unknown[] = []
        if (filter.token !== undefined) { where.push('callback_token = ?'); args.push(filter.token) }
        if (filter.sourceId !== undefined) { where.push('source_id = ?'); args.push(filter.sourceId) }
        if (filter.mode !== undefined) { where.push('mode = ?'); args.push(filter.mode) }
        if (filter.topic !== undefined) { where.push('topic = ?'); args.push(filter.topic) }
        if (opts?.unexpiredAt !== undefined) { where.push('expires_at > ?'); args.push(opts.unexpiredAt) }
        if (opts?.state !== undefined) { where.push('state = ?'); args.push(opts.state) }
        const clause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
        const r = tx.prepare(`SELECT ${PUSH_COLUMNS} FROM push_subscriptions_v2${clause} LIMIT 1`).get(...args) as PushRow | undefined
        return r ? toPushRowV2(r) : undefined
      })
    },
    // H4 (v1 sqlite.ts:597-599, kept): token and secret are the subscription's
    // IDENTITY across renewals — never rewritten on conflict.
    upsertPushRow(tx: WriteTx, row: PushRowV2): void {
      tx.prepare(
        `INSERT INTO push_subscriptions_v2 (${PUSH_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, mode) DO UPDATE SET endpoint = excluded.endpoint, topic = excluded.topic, state = excluded.state, expires_at = excluded.expires_at`,
      ).run(row.id, row.sourceId, row.mode, row.endpoint, row.topic, row.callbackToken, row.secret, row.state, row.expiresAt, row.createdAt)
    },
    deletePushRow(tx: WriteTx, id: string): void {
      tx.prepare(`DELETE FROM push_subscriptions_v2 WHERE id = ?`).run(id)
    },
    listRenewablePushRows(horizon: string): PushRowV2[] {
      return db.read((tx) => (tx.prepare(`SELECT ${PUSH_COLUMNS} FROM push_subscriptions_v2 WHERE state = 'active' AND expires_at < ? ORDER BY id ASC`).all(horizon) as PushRow[]).map(toPushRowV2))
    },
    purgeExpiredPushRows(tx: WriteTx, now: string): void {
      tx.prepare(`DELETE FROM push_subscriptions_v2 WHERE expires_at <= ?`).run(now)
    },

    // --- scheduler support (spec §1.3) ------------------------------------
    listSchedulableSources(): string[] {
      return db.read((tx) => {
        const sched = schedulableSourceWhere(tx)
        const rows = tx.prepare(
          `SELECT s.id FROM remote_sources_v2 s WHERE ${sched.sql} ORDER BY s.id ASC`,
        ).all(...sched.params) as { id: string }[]
        return rows.map((r) => r.id)
      })
    },
    // Durable per-source health (spec §1.3): success/304/truncation/committed
    // conflict reset the failure count; operational failures increment it;
    // cancellation/supersession/policy rejection only bump the poll timestamp.
    recordHealth(input: { sourceId: string; outcome: AdminFetchProjection['outcome']; now: string }): void {
      const { sourceId, outcome, now } = input
      const success = outcome === 'parsed' || outcome === 'completed_truncated' || outcome === 'not_modified' || outcome === 'redirect_conflict'
      const opFailure = outcome === 'operational_failure'
      db.write((tx) => {
        // Deleted while its fetch was running: there is nothing left to record against.
        if (!tx.prepare(`SELECT 1 FROM remote_sources_v2 WHERE id = ?`).get(sourceId)) return
        const existing = tx.prepare(`SELECT source_id FROM source_health_v2 WHERE source_id = ?`).get(sourceId)
        if (!existing) {
          tx.prepare(`INSERT INTO source_health_v2 (source_id, last_poll_at, last_success_at, last_failure_at, consecutive_failures) VALUES (?, ?, ?, ?, ?)`)
            .run(sourceId, now, success ? now : null, opFailure ? now : null, opFailure ? 1 : 0)
        } else if (success) {
          tx.prepare(`UPDATE source_health_v2 SET last_poll_at = ?, last_success_at = ?, consecutive_failures = 0 WHERE source_id = ?`).run(now, now, sourceId)
        } else if (opFailure) {
          tx.prepare(`UPDATE source_health_v2 SET last_poll_at = ?, last_failure_at = ?, consecutive_failures = consecutive_failures + 1 WHERE source_id = ?`).run(now, now, sourceId)
        } else {
          tx.prepare(`UPDATE source_health_v2 SET last_poll_at = ? WHERE source_id = ?`).run(now, sourceId)
        }
      })
    },
    countSchedulableSources(): number {
      return db.read((tx) => {
        const sched = schedulableSourceWhere(tx)
        return (tx.prepare(
          `SELECT COUNT(*) AS n FROM remote_sources_v2 s WHERE ${sched.sql}`,
        ).get(...sched.params) as { n: number }).n
      })
    },
    // Failure backoff: the interval doubles per consecutive failure, capped at
    // 2^8 = 256x. consecutive_failures was written by recordHealth and read by
    // NOTHING, so a permanently broken feed was retried at full cadence forever
    // — 5670 consecutive failures measured on one real subscription. Deleting
    // such a source is wrong while somebody subscribes to it (a broken feed may
    // come back), so it is polled rarely instead. The cap keeps a recovered feed
    // to hours, not days; recordHealth zeroes the counter on any success.
    //
    // Expressed as elapsed-seconds arithmetic rather than the precomputed cutoff
    // strings this used to compare against, because the interval is now
    // per-source. julianday parses this codebase's ISO timestamps (probed) with
    // ~2e-5 s of float error — irrelevant against a 60 s floor.
    // Staleness-ordered (oldest last_poll_at first, NULLs first — never-polled
    // is maximally overdue), LIMIT-bounded due-query (spec 2026-07-28 §1). A
    // source with an active, unexpired push lease needs pollSeconds ×
    // pushPollFactor elapsed instead of pollSeconds — same rule scheduler.ts
    // used to apply per-source in JS, now SQL. The ORDER BY is a temp B-tree
    // sort over the schedulable set (a LEFT JOIN forces remote_sources_v2 as
    // the outer loop, so no index on source_health_v2 can satisfy this
    // ordering) — fine at any realistic catalog size. The LIMIT is what keeps
    // per-tick fetch/parse/commit work at O(batchSize), not the ordering.
    listDueSources(input: { now: string; pollSeconds: number; pushPollFactor: number; limit: number }): { id: string; canonicalUrl: string }[] {
      return db.read((tx) => {
        const sched = schedulableSourceWhere(tx)
        const rows = tx.prepare(
          `SELECT s.id AS id, s.canonical_url AS canonical_url FROM remote_sources_v2 s
           LEFT JOIN source_health_v2 h ON h.source_id = s.id
           WHERE ${sched.sql}
             AND (
               h.last_poll_at IS NULL
               OR (julianday(?) - julianday(h.last_poll_at)) * 86400.0 >
                  ? * (CASE WHEN EXISTS (SELECT 1 FROM push_subscriptions_v2 p WHERE p.source_id = s.id AND p.state = 'active' AND p.expires_at > ?)
                            THEN ? ELSE 1 END)
                    * (1 << MIN(COALESCE(h.consecutive_failures, 0), ?))
             )
           ORDER BY h.last_poll_at ASC, s.id ASC
           LIMIT ?`,
        ).all(...sched.params, input.now, input.pollSeconds, input.now, input.pushPollFactor, FAILURE_BACKOFF_MAX_SHIFT, input.limit) as { id: string; canonical_url: string }[]
        return rows.map((r) => ({ id: r.id, canonicalUrl: r.canonical_url }))
      })
    },
    // /admin/overview's cycle-health readout (spec 2026-07-28 §4): every field
    // computed fresh from durable state here, matching how every other
    // /admin/overview field already works (service.instanceStats) — no new
    // in-memory scheduler-closure bookkeeping.
    schedulerStats(input: { now: string; pollSeconds: number }): {
      catalogSize: number
      mostOverdueSeconds: number | null
      attemptedLastWindow: number
      windowSpanSeconds: number | null
    } {
      return db.read((tx) => {
        const sched = schedulableSourceWhere(tx)
        const { n: catalogSize } = tx.prepare(
          `SELECT COUNT(*) AS n FROM remote_sources_v2 s WHERE ${sched.sql}`,
        ).get(...sched.params) as { n: number }

        const staleness = tx.prepare(
          `SELECT MIN(h.last_poll_at) AS oldest, SUM(CASE WHEN h.last_poll_at IS NULL THEN 1 ELSE 0 END) AS neverPolled
           FROM remote_sources_v2 s LEFT JOIN source_health_v2 h ON h.source_id = s.id
           WHERE ${sched.sql}`,
        ).get(...sched.params) as { oldest: string | null; neverPolled: number | null }
        const mostOverdueSeconds = catalogSize === 0 || (staleness.neverPolled ?? 0) > 0 || staleness.oldest === null
          ? null
          : Math.round((Date.parse(input.now) - Date.parse(staleness.oldest)) / 1000)

        const windowStart = new Date(Date.parse(input.now) - input.pollSeconds * 1000).toISOString()
        const window = tx.prepare(
          `SELECT COUNT(*) AS attempted, MIN(started_at) AS windowStart, MAX(COALESCE(completed_at, started_at)) AS windowEnd
           FROM acquisition_runs_v2 WHERE started_at >= ?`,
        ).get(windowStart) as { attempted: number; windowStart: string | null; windowEnd: string | null }
        const windowSpanSeconds = window.attempted > 0 && window.windowStart && window.windowEnd
          ? Math.round((Date.parse(window.windowEnd) - Date.parse(window.windowStart)) / 1000)
          : null

        return { catalogSize, mostOverdueSeconds, attemptedLastWindow: window.attempted, windowSpanSeconds }
      })
    },
  }
}

export type LogicalStore = ReturnType<typeof createLogicalStore>

// The read seam alone — what a consumer that only projects needs (the pulled feed
// routes, the personal API routes, push's fat-ping bodies).
export type LogicalReader = Pick<LogicalStore, 'snapshot'>
