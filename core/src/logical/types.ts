// Logical-v2 wire DTOs and internal record contracts (Task 2 foundation).
// Transcribed verbatim from the governing spec
// (docs/superpowers/specs/2026-07-22-rsc-logical-items-ordinary-reads-design.md)
// and the plan's "File map and shared interfaces" section. These are the frozen
// shapes every later Vertical 2 task consumes by import.
//
// Placement notes (Task 2 plan corrections, 2026-07-23):
//  - DatabaseContext / ReadTx / WriteTx live in ./database.ts (the transaction
//    module), not here.
//  - the shared pagination cursor codec (encodeCursor/decodeCursor tuple form)
//    lives in ../domain/cursor.ts (neutral home) so the V1 source plane never
//    imports the logical vertical. See that module + the dated plan note.
//  - the journal cursor codec + appendJournal live in ./journal.ts.

import type { FetchReason } from '../domain/fetch-reason.ts'
import type { CommandEnvelope, RemoteSource, AuditCategory } from '../domain/types.ts'

// --- Ordinary-read DTOs (spec §3.4) --------------------------------------

export type LogicalItemId = string

// V3 widens V2's exact three-level enum to FOUR, strongest first — the intentional
// in-place supersession spec §4.3 authorizes (verified_origin prepended at rank 0).
export type AttributionLevel =
  | 'verified_origin' | 'bound_single_publisher'
  | 'aggregate_assertion' | 'source_scoped_fallback'

export type SelectedAuthor =
  | { kind: 'local'; id: string; handle: string; displayName: string; avatar: string | null } // the picture's version
  | {
      kind: 'remote_publisher'
      id: string
      displayName: string
      canonicalFeedUrl: string | null
      profileAvailable: boolean
      attributionLevel: AttributionLevel
    }

export type ReplyContextDto = {
  kind: 'asserted_external'
  authorLabel: string | null
  snippet: string | null
  url: string | null
}

export type EnclosureDto = {
  url: string
  mimeType: string | null
  title: string | null
  sizeBytes: number | null
  durationSeconds: number | null
}

// What RSC read of a page that a post answers, when that page is not a post here.
export type PageCardDto = { id: string; url: string; site: string; title: string | null; summary: string | null; author: { name: string | null; url: string | null } | null; authorPhoto: boolean; picture: boolean }

// What RSC read of the page that a post points to. `own`: the post's own page; `link`: the first
// link in it. picture: its version, null without one.
export type LinkCardDto = { kind: 'own' | 'link'; url: string; site: string; title: string | null; summary: string | null; picture: string | null; whole: boolean; does: 'reply' | 'repost' | 'like' | 'bookmark' | null }

export type LogicalItemDto = {
  kind: 'logical_item'
  id: LogicalItemId
  origin: 'local' | 'remote'
  parentResolutionState: 'none' | 'missing' | 'ambiguous' | 'resolved'
  parentLogicalItemId: LogicalItemId | null
  threadRootId: LogicalItemId | null
  selectedAuthor: SelectedAuthor
  title: string | null
  content: string | null
  contentMarkdown: string | null
  permalink: string | null
  // The origin wire <guid> a REMOTE item re-emits (v1 parity: posts.guid = the
  // ingested guid) — its delivery key: an opaque delivery's bare wire guid, or a
  // permalink delivery's normalized permalink (guid == permalink, rss.chat). Null
  // for a local item (its guid is derived from permalink/id by localGuid).
  originGuid: string | null
  // The stored reply-parent wire reference (posts.in_reply_to for a local item):
  // an absolute permalink/guid the outbound feed re-emits as <source:inReplyTo>.
  // Null for a top-level item and (for now) for remote items. Distinct from
  // parentLogicalItemId (the internal ancestry edge) and replyContext (a remote
  // unresolved-reply hint) — this is the on-the-wire ref v1 stored at create.
  inReplyToRef: string | null
  // The address a reply points at, on the page and in the webmention it sends: they must be
  // the same. http(s) or null. For an answer to a webmention response it is that page, while
  // inReplyToRef stays the RSC post.
  replyAddress: string | null
  pageCard: PageCardDto | null // set only on a local post with no parent
  linkCard: LinkCardDto | null
  sourceLink: string | null
  replyContext: ReplyContextDto | null
  enclosures: EnclosureDto[]
  publishedAt: string
  updatedAt: string | null
  // spec §3.4: null exactly when updatedAt is null. Vertical 4 widens the DTO
  // with 'legacy_unknown' (the SQL CHECK was created wide by V2), written only
  // by the legacy conversion — DTO consumers check membership, not exhaustive
  // equality.
  updatedAtProvenance: 'explicit' | 'arrival' | 'legacy_unknown' | null
  directReplyCount: number
  conversationReplyCount: number
  classification: { personal: boolean; federated: boolean }
}

export type LogicalSingleItemEnvelope = {
  model: 'logical-v2'
  item: LogicalItemDto
  journalCursor: string
}

// --- Lenses and timeline (spec §3.5) -------------------------------------

export type PublicLocalAccount = { id: string; handle: string; displayName: string }
export type PublicPublisher = {
  id: string
  displayName: string
  canonicalFeedUrl: string
  identityLevel: 'feed_anchored'
}

export type TimelineLens =
  | { kind: 'public' }
  | { kind: 'local' }
  | { kind: 'personal'; account: PublicLocalAccount }
  | { kind: 'local_author'; account: PublicLocalAccount }
  | { kind: 'publisher'; publisher: PublicPublisher }
  | { kind: 'federated' }

export type LogicalTimelineEnvelope = {
  model: 'logical-v2'
  lens: TimelineLens
  timeline: LogicalItemDto[]
  nextCursor: string | null
  journalCursor: string
}

// --- Thread and history envelopes (spec §4.3, §4.5) ----------------------

export type LogicalThreadEnvelope = {
  model: 'logical-v2'
  requestedLogicalItemId: string
  rootId: string | null
  nodes: Array<
    | { kind: 'item'; item: LogicalItemDto }
    | {
        kind: 'placeholder'
        logicalItemId: string
        parentLogicalItemId: string | null
        timelineSortAt: string
        placeholderKind: 'unavailable'
      }
  >
  truncated: { depth: boolean; nodes: boolean; cycle: boolean }
  journalCursor: string
  deleted: boolean // the requested post was: answered with 410
}

export type LogicalHistoryEnvelope = {
  model: 'logical-v2'
  logicalItemId: string
  origin: 'local' | 'remote'
  entries: Array<{
    sequence: number
    title: string | null
    content: string | null
    markdown: string | null
    permalink: string | null
    enclosures: EnclosureDto[]
    updatedAt: string | null
    updatedAtProvenance: 'explicit' | 'arrival' | 'legacy_unknown' | null
    current: boolean
  }>
  currentSequence: number
  journalCursor: string
}

// --- Journal (spec §5.1-5.2) ---------------------------------------------

export type JournalChangeMask =
  | 'presentation' | 'author' | 'visibility' | 'classification'
  | 'ancestry' | 'reply_counts' | 'history' | 'barrier'

export type JournalEffect =
  | { kind: 'upsert'; logicalItemId: string; changeMask: JournalChangeMask }
  | { kind: 'remove'; logicalItemId: string; changeMask: JournalChangeMask }
  | { kind: 'reset'; changeMask: JournalChangeMask }

export interface JournalMetadata {
  highWaterSeq: number
  resetGeneration: number
}

// Decoded journal cursor (opaque on the wire; encodes model + version +
// generation + sequence). Distinct from the pagination cursors below.
export interface JournalCursor {
  version: 1
  resetGeneration: number
  sequence: number
}

export type ReplyCountOverlay = {
  rootLogicalItemId: string
  rootConversationReplyCount: number
}

// --- Activation (spec §7.1) ----------------------------------------------

export interface SourceModelV2Activation {
  schemaVersion: 1
  state: 'never_activated' | 'active' | 'reconciliation_required'
  lastActivatedAt: string | null
  lastReconciledAt: string | null
}

// --- Admin projections (spec §6.2-6.3) -----------------------------------

export type AdminFetchProjection = {
  outcome:
    | 'pending' | 'not_modified' | 'parsed' | 'completed_truncated'
    | 'redirect_conflict' | 'operational_failure' | 'cancelled'
    | 'superseded' | 'policy_rejected'
  effectiveUrl: string | null
  httpStatus: number | null
  failureCategory:
    | 'network' | 'timeout' | 'http' | 'body_limit'
    | 'feed_parse' | 'policy' | 'superseded' | 'interrupted' | FetchReason | null
  diagnostic: string | null
}

export type AdminAcquisitionCounters = {
  candidates: number
  seen: number
  observed: number
  unchanged: number
  skipped: number
  omitted: number
  itemsTruncated: boolean
  bodyLimitExceeded: boolean
  notModified: boolean
  // Task 2 (retention loop-breaker): incremented when an incoming item on a NEW
  // delivery is older than the live max-age cap and is therefore never created.
  retentionFiltered: number
}

export type AdminReconciliationCounters = {
  reconciled: number
  conflicted: number
  pending: number
  processing: number
  retrying: number
  failed: number
  failedByCategory: { operationalExhausted: number; invariantOrDataFailure: number }
}

export type AdminAcquisitionVersions = {
  parserAdapter: string | null
  parserVersion: string | null
  boundsProfileVersion: string
  identifierNormalizationVersion: string
  fingerprintVersion: string
}

export type AdminRunProjection = {
  model: 'logical-v2'
  runId: string
  sourceId: string
  status: 'terminal' | 'processing'
  statusLocation: string
  fetch: AdminFetchProjection
  acquisition: AdminAcquisitionCounters
  reconciliation: AdminReconciliationCounters
}

export type AdminRefreshResult = AdminRunProjection & {
  disposition: 'created' | 'joined' | 'replayed'
}

export type AdminAcquisitionRun = AdminRunProjection & {
  reason: 'scheduled' | 'administrator_refresh'
  startedAt: string
  acquisitionCommittedAt: string | null
  completedAt: string | null
  versions: AdminAcquisitionVersions
}

export type AdminReconciliationJobSummary = {
  jobId: string
  createdAt: string
  status: 'pending' | 'processing' | 'retrying' | 'reconciled' | 'conflicted' | 'failed'
  attempts: number
  nextAttemptAt: string | null
  failureCategory: 'operational_exhausted' | 'invariant_or_data_failure' | null
  diagnostic: string | null
}

// --- Item audit (V3 foundation, spec §1.2) --------------------------------
// item_audit_v2 mirrors V1's source_audit_v2 shape; actor kind is narrower
// (no 'operator_token' — nothing v3 audits runs under a token actor). The SQL
// CHECK on category is its OWN nine-value CHECK (schema.ts) — never a mirror
// of this TS union.

export interface ItemAuditEvent {
  id: string
  logicalItemId: string
  commandId: string
  actorId: string | null
  actorKind: 'administrator' | 'system'
  action: string
  category: AuditCategory | null
  note: string | null
  resultJson: string
  createdAt: string
}

// hide/restore command shapes (Task 2, spec §1.1). Both share the input; the
// action distinguishes them at the store method. Category is required and enters
// the route fingerprint; the note is free text and does NOT (spec §7.1).
export interface ModerationCommandInput {
  command: CommandEnvelope
  logicalItemId: string
  category: AuditCategory
  note: string | null
  now: string
}
export type ItemModerationResult =
  | { kind: 'applied'; logicalItemId: string; hiddenAt: string | null }
  | { kind: 'unknown' | 'local_origin' | 'not_applicable' | 'conflict' }

// --- V3 admin review DTOs (spec §7.3, plan shared-interfaces table) --------
// The bounded evidence-review surface behind GET /admin/items/:id and the
// source→items / tombstone reads. Sections are inline-capped at ADMIN_SECTION_CAP
// (store.ts), newest-first, with TRUE totals in `counts`. Raw evidence is BOUNDED
// escaped text (Core returns semantic text; Web alone renders — spec §1.5): no
// secrets, no unbounded blobs, no rendered HTML from Core.

export interface AdminDeliveryRow {
  deliveryId: string
  sourceId: string
  eligible: boolean
  keyKind: string
  key: string
  firstSeenAt: string
}
export interface AdminClaimRow {
  claimId: string
  evidenceLevel: AttributionLevel
  publisherId: string
  firstSeenAt: string
  observationVersionId: string
  conflictIds: string[]
}
export interface AdminConflictRow {
  conflictId: string
  kind: string
  disputed: string
  logicalItemId: string | null
  observationVersionId: string | null
  createdAt: string
}
export interface AdminItemDetail {
  model: 'logical-v2'
  logicalItemId: string
  origin: 'local' | 'remote'
  state: 'ordinary' | 'hidden' | 'unsupported' | 'structural_tombstone' | 'deleted_local'
  hiddenAt: string | null
  selected: { deliveryId: string | null; publisherId: string | null; attributionLevel: AttributionLevel | null }
  parentLogicalItemId: string | null
  threadRootId: string | null
  counts: { deliveries: number; claims: number; conflicts: number; audit: number }
  deliveries: AdminDeliveryRow[]
  claims: AdminClaimRow[]
  conflicts: AdminConflictRow[]
  // rev 2 (RC5): one entry per verification check for this item; [] = never
  // scheduled. state from verification_checks_v2; attempts from the batch-key job.
  verification: { publisherFeedUrl: string; state: 'pending' | 'verified' | 'unverified'; attempts: number; lastCheckedAt: string | null }[]
}
export interface AdminSourceItemRow {
  logicalItemId: string
  state: AdminItemDetail['state']
  timelineSortAt: string
  hiddenAt: string | null
  title: string | null
  excerpt: string // raw feed content, cut; the web strips the markup
}
export interface TombstoneView {
  id: string
  canonicalUrl: string
  action: 'block' | 'purge'
  category: AuditCategory
  note: string | null
  createdAt: string
  aliases: string[]
}

// --- Pagination cursors (spec §6.3) --------------------------------------
// Decoded forms; the shared opaque codec lives in ../domain/cursor.ts.

export interface RunCursor { startedAt: string; runId: string }
export interface JobCursor { createdAt: string; jobId: string }
export interface TimelineCursorV2 { version: 1; timelineSortAt: string; logicalItemId: string }

export interface AdminPage<T> {
  model: 'logical-v2'
  items: T[]
  nextCursor: string | null
}

// --- Projection inputs (plan File map) -----------------------------------

export interface ProjectionViewer {
  localAccountId: string | null
  activeSourceIds: readonly string[]
}

export interface TimelineQuery {
  lens: TimelineLens
  before: TimelineCursorV2 | null
  limit: number
  viewer: ProjectionViewer
}

// --- Acquisition / reconciliation / orphan input records (plan File map) --
// Fixed before their first consumer so later tasks widen usage, not shape.

export interface ConditionalValidators {
  effectiveUrl: string
  etag: string | null
  lastModified: string | null
}

// --- Acquisition claim/commit/fail records (plan File map lines 189-200) ---
// Fixed here before their first consumer (Task 4). These reference the V1
// domain types CommandEnvelope/RemoteSource, so Task 2 (which only touched the
// logical vertical) deferred them; Task 4 is the acquisition writer that adds
// them. Shapes are transcribed verbatim from the plan — do not re-derive.

export type AcquisitionReason =
  | { kind: 'scheduled' }
  | { kind: 'administrator'; command: CommandEnvelope }
  // A push callback drove this acquisition (V4 §1.4). `document` is the fat ping's
  // delivered body — the fetch is SKIPPED and that body IS the document; a thin
  // ping carries none and fetches ordinarily. This selects the DELIVERY MECHANISM,
  // not a stored reason: the run row keeps V2's two-value `reason` vocabulary
  // ('scheduled') and records `delivery_mechanism = 'push'` (V4 adjudication FC1).
  | { kind: 'push'; document: string | null }

export interface ClaimAcquisitionInput {
  sourceId: string
  reason: AcquisitionReason
  now: string
}

export type ClaimAcquisitionResult =
  | { kind: 'claimed'; runId: string; source: RemoteSource; disposition: 'created' | 'joined' | 'replayed' }
  | { kind: 'unavailable'; reason: 'unknown' | 'paused' | 'blocked' | 'unscheduled' }

export interface CommitAcquisitionInput {
  failureCategory?: FetchReason // why an operational_failure failed
  runId: string
  sourceId: string
  committedAt: string
  effectiveUrl: string | null
  validators: ConditionalValidators | null
  redirects: RedirectObservation[]
  // rev 5 (RC1): proven permanent-chain targets (spec §1.6) upserted into
  // source_aliases_v2 inside the result transaction.
  aliases: string[]
  observations: NewObservationVersion[]
  findings: AcquisitionFinding[]
  counters: AdminAcquisitionCounters
  outcome: AdminFetchProjection['outcome']
  pushCapabilityJson: string | null
  // Optional (Task 2 plan review MF1): only the ONE real commit site
  // (acquisition.ts's commitFromBody) passes this; the four observation-less
  // terminal call sites (loop/ownership_collision/not_modified/body-limit)
  // are untouched and default away via `?? 0`.
  maxAgeDays?: number
}

export interface FailAcquisitionInput {
  runId: string
  sourceId: string
  now: string
  outcome: 'operational_failure' | 'cancelled' | 'superseded' | 'policy_rejected'
  category: AdminFetchProjection['failureCategory']
  diagnostic: string | null
}

// Return of commitAcquisition/failAcquisition — the durable run's terminal
// identity (plan File map: `commitAcquisition(input):AcquisitionRun`).
export interface AcquisitionRun {
  runId: string
  sourceId: string
  status: 'processing' | 'terminal'
  outcome: AdminFetchProjection['outcome']
}

export interface RedirectObservation {
  ordinal: number
  status: number | null
  fromEvidence: string
  toEvidence: string
  permanentProof: boolean
}

export interface NewObservationVersion {
  id: string
  deliveryId: string
  wireOrdinal: number
  arrivalAt: string
  fingerprintVersion: 1
  fingerprint: string
  canonicalMaterial: Uint8Array
  rawEvidenceJson: string
  normalizedJson: string
}

export interface AcquisitionFinding {
  kind:
    | 'fingerprint_collision' | 'item_evidence_limit' | 'enclosure_limit'
    | 'operational_identifier_limit' | 'invalid_identifier'
    | 'redirect_ownership_conflict' | 'redirect_loop' | 'parser_item_error'
  evidenceJson: string
}

export interface NewOrphanWork {
  aliasKind: 'permalink' | 'scoped_opaque'
  aliasKey: string
  candidateHighWater: string
  createdAt: string
}

export interface OrphanClaim {
  workId: string
  candidateHighWater: string
}

export interface AdoptOrphansInput {
  claim: OrphanClaim
  now: string
  limit: number
}

export interface AdoptOrphansResult {
  adopted: number
  ambiguous: number
  remaining: boolean
}

// Widened to a discriminated union (V3 Task 4) — an intentional supersession of
// V2's single shape. The ONE drain claims either variant in the same
// (nextAttemptAt ASC, jobId ASC) order and dispatches on `kind`; verification
// jobs do NOT get their own queue. The observation variant is byte-identical to
// V2's shape plus the `kind` tag, so the observation drain path is unchanged.
export type ReconciliationClaim =
  | { kind: 'observation'; jobId: string; runId: string; observationVersionId: string }
  | { kind: 'verification'; jobId: string; batchKey: string }

export interface ReconcileClaimInput {
  claim: ReconciliationClaim
  now: string
}

// --- Bounded origin verification (V3 Task 4, spec §7) ---------------------
// scheduleVerification writes the check rows + one batch job; the ONE drain
// runs the bounded batched fetch and hands the parsed response to
// resolveVerificationBatch (Task 5 fills the outcome handling — it is a stub
// here). Attempt counts and next-attempt times live ONLY on the job rows.

export interface VerificationFeedItem {
  normalizedPermalink: string | null
  opaqueId: string | null
  evidence: NewObservationVersion
}
export interface PermanentRedirectProof {
  fromUrl: string
  toUrl: string
}
export interface ResolveVerificationInput {
  claim: { kind: 'verification'; jobId: string; batchKey: string }
  outcome:
    | { kind: 'fetched'; parsedItems: VerificationFeedItem[]; publisherRedirect: PermanentRedirectProof | null; redirects: RedirectObservation[] }
    | { kind: 'operational_failure'; category: string; diagnostic: string | null }
  now: string
}

export type ReconcileResult =
  | { kind: 'reconciled' | 'conflicted'; logicalItemId: string }
  | { kind: 'superseded' }

export interface RecordJobFailureInput {
  jobId: string
  now: string
  category: 'operational_exhausted' | 'invariant_or_data_failure'
  diagnostic: string | null
  retryAt: string | null
}

// --- Threading (plan File map) -------------------------------------------

export type NormalizedReplyReference =
  | { kind: 'permalink'; key: string; scope: null; near: string; raw: string } // near: the linkKey of the feed that says so
  | { kind: 'opaque'; key: string; scope: { kind: 'source' | 'publisher'; id: string } | null; raw: string }

export type ParentResolutionResult =
  | { state: 'none' | 'missing' | 'ambiguous'; parentLogicalItemId: null }
  | { state: 'resolved'; parentLogicalItemId: string }

// --- Read seam (plan File map, VP6) --------------------------------------
// The one stub seam later tasks fill in. Task 2 realizes only getActivation and
// getJournalMetadata (see store.ts). Later tasks widen the store's snapshot
// callback to the fuller shape.

export interface LogicalReadTx {
  getActivation(): SourceModelV2Activation
  getJournalMetadata(): JournalMetadata
  projectItem(id: string, viewer: ProjectionViewer): LogicalItemDto | undefined
  projectTimeline(query: TimelineQuery): LogicalTimelineEnvelope
  projectThread(id: string, viewer: ProjectionViewer): LogicalThreadEnvelope | undefined
  projectHistory(id: string, viewer: ProjectionViewer): LogicalHistoryEnvelope | undefined
  getRun(id: string): AdminAcquisitionRun | undefined
  listRuns(sourceId: string, cursor: RunCursor | undefined, limit: number): AdminPage<AdminRunProjection>
  listJobs(runId: string, cursor: JobCursor | undefined, limit: number): AdminPage<AdminReconciliationJobSummary>
  listItemAudit(logicalItemId: string, cursor: { createdAt: string; id: string } | undefined, limit: number): AdminPage<ItemAuditEvent>
  // V3 admin review reads (spec §7.3, Task 8). listSourceItems carries the
  // source-level conflictCount (a true count across ALL the source's items) that
  // Task 9's source-detail page reads — AdminSourceAcquisitionSummary never
  // shipped (V2 Task 5 gap), so it lives on the shipped source→items envelope.
  getAdminItemDetail(id: string): AdminItemDetail | undefined
  listSourceItems(sourceId: string, cursor: { timelineSortAt: string; logicalItemId: string } | undefined, limit: number): AdminPage<AdminSourceItemRow> & { conflictCount: number }
  listTombstones(): TombstoneView[]
}
