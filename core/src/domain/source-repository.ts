import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { removeSourceEvidence } from '../logical/tombstones.ts'
import type { DeleteSourceResult } from '../logical/delete-source.ts'
import { appendJournal } from '../logical/journal.ts'
import { approvedInstanceFor } from '../logical/membership.ts'
import { encodeCursor as encodeTupleCursor, decodeCursor as decodeTupleCursor } from './cursor.ts'
import type { CommandEnvelope, RemoteSource, SourceSubscription, SourceAuditEvent, Page, SourceSummary, SourceDetail, OwnerSourceFollow, PublicLocalFollow, OwnerFollowingView, PublicFollowingEntry, AttributionMode, AuditCategory, FederationRelationship, FederationStatus, SourceGovernance, SourceOperation, SourceTransitionResult } from './types.ts'

// Plain assignment instead of a parameter property everywhere in this file:
// Node's native type stripping can't erase parameter properties (core/CLAUDE.md).
type Db = InstanceType<typeof Database>

export interface Cursor { createdAt: string; id: string }

// Owner-projected outcome of a subscribe command — never carries governance
// detail beyond 'available'/'awaiting_review'/'unavailable' (design §4:
// quarantined/blocked reveal nothing about why).
export type SubscribeResult =
  | { kind: 'source'; created: boolean; subscription: OwnerSourceFollow }
  | { kind: 'local'; created: boolean; follow: PublicLocalFollow }
  | { kind: 'unavailable' | 'not_subscribable' | 'cap' | 'conflict' | 'waiting' }

// Owner-projected outcome of the batch OPML import command (Task 4) — the
// counting analogue of SubscribeResult for a mixed local/remote import.
// unavailable folds both pre-write SSRF/URL-parse rejects and any blocked
// source found during the write into one generic bucket (design §4: blocked
// and never-existed must look identical to the caller).
export interface ImportSourcesResult {
  localFollowed: number
  active: number
  pending: number
  unavailable: number
  notSubscribable: number
  capSkipped: number
}

// Outcome of the unsubscribe command (Task 5). 'unknown' means no matching
// subscription exists for (ownerId, sourceId) — still ledgered, same as every
// other negative result in this file, so a retry replays instead of re-reading.
export type UnsubscribeResult = { kind: 'removed'; sourceRemoved: boolean } | { kind: 'unknown' | 'conflict' }

// Outcome of administrator federation establishment (Task 6). 'exists' means the
// resolved source already carries a relationship — a second, different command
// converges on the one row (federation_relationships_v2's PK is source_id);
// 'unavailable' is the blocked source, which reveals nothing more (design §4).
export type EstablishFederationResult =
  | { kind: 'established'; source: RemoteSource; federation: FederationRelationship }
  | { kind: 'exists' | 'unavailable' | 'conflict' }

export type SourceTransitionAction =
  | 'pause' | 'resume' | 'quarantine' | 'allow' | 'approve' | 'reject' | 'revoke'
  | 'block' | 'unblock' | 'set_attribution_mode'

// The three independent lifecycle axes (design §5). A transition patches the
// axes it names and preserves the rest: a pause never touches governance, a
// quarantine never touches operation.
export interface SourceAxes {
  operation: SourceOperation
  governance: SourceGovernance
  federation: 'none' | FederationStatus
}

// The COMPLETE transition matrix (rev 5, review Finding 5 — every cell is
// pinned). null = invalid transition, which is refused as a conflict and writes
// nothing. Deliberate, non-obvious cells:
//   - block is permitted from quarantined as well as allowed: it applies
//     regardless of operation and is not restricted to allowed (design §5);
//   - quarantine/allow from blocked are refused — the only source-governance
//     exits from blocked are explicit unblock or purge;
//   - unblock returns a source to allowed in one step (2026-12-28);
//   - approve needs a non-blocked source and lifts a quarantined candidate to
//     allowed; reject/revoke stay permitted while blocked (they only end a
//     relationship), and so do pause/resume (the operation axis is independent).
export const SOURCE_TRANSITIONS: Record<SourceTransitionAction, (a: SourceAxes) => Partial<SourceAxes> | null> = {
  pause: (a) => (a.operation === 'enabled' ? { operation: 'paused' } : null),
  resume: (a) => (a.operation === 'paused' ? { operation: 'enabled' } : null),
  quarantine: (a) => (a.governance === 'allowed' ? { governance: 'quarantined' } : null),
  allow: (a) => (a.governance === 'quarantined' ? { governance: 'allowed' } : null),
  approve: (a) =>
    a.federation === 'pending' && a.governance !== 'blocked'
      ? { federation: 'approved', governance: a.governance === 'quarantined' ? 'allowed' : a.governance }
      : null,
  reject: (a) => (a.federation === 'pending' ? { federation: 'none' } : null),
  revoke: (a) => (a.federation === 'approved' ? { federation: 'none' } : null),
  block: (a) => (a.governance !== 'blocked' ? { governance: 'blocked' } : null),
  unblock: (a) => (a.governance === 'blocked' ? { governance: 'allowed' } : null),
  // Mode is not an axis of this table; the caller-supplied attributionMode is
  // applied (and its subscription effect run) alongside the empty patch.
  set_attribution_mode: () => ({}),
}

// pause/resume are operational rather than moderation decisions, so they alone
// may carry a null category (design §5); every other action requires one.
export const CATEGORY_OPTIONAL_ACTIONS: ReadonlySet<SourceTransitionAction> = new Set<SourceTransitionAction>(['pause', 'resume'])

export type SourceFilter = 'instance' | 'feed' | 'governance' | 'orphan'

export interface SourceRepository {
  getSource(id: string): Promise<RemoteSource | undefined>
  listSourceSummaries(cursor: Cursor | undefined, limit: number, filter?: SourceFilter, q?: string): Promise<Page<SourceSummary>>
  // The "Connected instances" widget's read (bug fix, 2026-07): approved
  // federation instances, not legacy markdown-post authorship — the retired
  // listTextcastingPeers, which this now wholly supersedes.
  listApprovedFederationSources(): Promise<{ canonicalUrl: string }[]>
  getSourceDetail(id: string): Promise<SourceDetail | undefined>
  listSourceSubscriptions(sourceId: string, cursor: Cursor | undefined, limit: number): Promise<Page<SourceSubscription>>
  listSourceAudit(sourceId: string, cursor: Cursor | undefined, limit: number): Promise<Page<SourceAuditEvent>>
  // Task 5 (instance-governed-members): admin reads of an instance's members —
  // gated on the target CURRENTLY holding an approved federation relationship
  // (Task 2's memberRowsPage/memberCounts, F2) — same empty-not-404 posture as
  // the :id/subscriptions and :id/audit siblings above for a non-instance id.
  listSourceMembers(sourceId: string, cursor: Cursor | undefined, limit: number): Promise<Page<SourceSummary>>
  sourceMemberCounts(sourceId: string): Promise<{ members: number; overridden: number }>
  // Each is a single ledger-backed BEGIN IMMEDIATE transaction (Task 3).
  followLocalAccount(input: { command: CommandEnvelope; ownerId: string; targetId: string; now: string }): Promise<SubscribeResult>
  resolveAndSubscribeSource(input: { command: CommandEnvelope; ownerId: string; canonicalUrl: string; cap: number; now: string }): Promise<SubscribeResult>
  // One ledger-backed BEGIN IMMEDIATE transaction for the whole import (Task
  // 4). Parsing, local-feed resolution, normalization, and SSRF checks all
  // happen in source-service.ts BEFORE this is called — this method only
  // writes: ledger check, local follows, resolve/create sources, cap, store.
  importSourceSubscriptions(input: {
    command: CommandEnvelope
    ownerId: string
    localTargetIds: string[]
    canonicalUrls: string[]
    unavailableCount: number
    cap: number
    now: string
  }): Promise<ImportSourcesResult | { kind: 'conflict' }>

  // Ordinary reads (Task 5) — plain queries, not commands. Never project
  // governance/operation/provenance/provenanceNote/adminRetained/audit/counts;
  // see OwnerSourceFollow/PublicFollowingEntry in types.ts for the frozen shapes.
  ownerFollowing(ownerId: string): Promise<OwnerFollowingView>
  publicFollowing(ownerId: string): Promise<PublicFollowingEntry[]>

  // One ledger-backed BEGIN IMMEDIATE transaction (Task 5): ledger check,
  // delete the subscription, evaluate last-subscription retention
  // (reapSourceIfOrphaned), store, commit.
  unsubscribe(input: { command: CommandEnvelope; ownerId: string; sourceId: string; now: string }): Promise<UnsubscribeResult>

  deleteSource(input: { command: CommandEnvelope; sourceId: string; block: boolean; now: string }): Promise<DeleteSourceResult>
  accountFeeds(userId: string): { gone: string[]; others: { id: string; name: string; followers: number }[] }
  removeSources(ids: string[], actorId: string, now: string): void

  // Task 2 (admin-governance-visibility): the operator override of
  // reapSourceIfOrphaned's guard chain. force can lift the admin_retained and
  // source_audit_v2 holds (and, only when explicit, the verified-origin
  // evidence hold); it never lifts subscriber/governance/federation.
  reapSource(input: { command: CommandEnvelope; sourceId: string; force: boolean; now: string }): Promise<ReapCommandResult>

  // Two more ledger-backed BEGIN IMMEDIATE transactions (Task 6). Each writes
  // exactly one audit row and one ledger row on success; a conflict writes
  // nothing at all, not even to the ledger.
  establishFederation(input: {
    command: CommandEnvelope
    canonicalUrl: string
    attributionMode: AttributionMode
    category: AuditCategory
    note: string | null
    // Widened with the audit vocabulary (V4 §6): the ops-token federation route
    // (Task 9) ledgers as 'operator_token'. The SqliteSourceRepository impl already
    // accepts it — this declaration is what Task 9's route is typed against.
    actorKind: 'administrator' | 'operator_token'
    now: string
  }): Promise<EstablishFederationResult>
  transition(input: {
    command: CommandEnvelope
    sourceId: string
    action: SourceTransitionAction
    category: AuditCategory | null
    note: string | null
    attributionMode?: AttributionMode
    actorKind: 'administrator' | 'system'
    now: string
  }): Promise<SourceTransitionResult>
}

// Every mutation command's requestFingerprint is SHA-256 of [operation, ...parts]
// — never secrets. Shared so later verticals (Task 4 OPML, Task 6 federation)
// fingerprint identically instead of re-deriving the scheme.
export function fingerprintRequest(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

// Cursor = the displayed (created_at, id) pair — the exact tuple every v2
// listing orders DESC by, so ties on created_at still resolve deterministically
// off the stable id. These are thin adapters over the ONE shared tuple codec in
// ./cursor.ts (Task 2 correction A, 2026-07-23): both verticals encode through
// the neutral module, so this V1 source plane never imports the logical
// vertical. decodeCursor preserves throw-on-bad-input so app.ts's 400 path is
// unchanged. The opaque wire format changed with the unification — safe today
// (opaque + ephemeral + nothing deployed), FROZEN after the first deploy.
export function encodeCursor(c: Cursor): string {
  return encodeTupleCursor(1, [c.createdAt, c.id])
}

export function decodeCursor(s: string): Cursor {
  const decoded = decodeTupleCursor(s)
  if (!decoded || decoded.tuple.length !== 2) throw new Error('cursor invalid')
  return { createdAt: decoded.tuple[0], id: decoded.tuple[1] }
}

export function clampLimit(n: number): number {
  return Math.max(1, Math.min(100, Math.trunc(n)))
}

// Shared tail of every v2 cursor-paginated read: rows arrived limit+1 deep;
// split off the displayed page and, if the extra row is present, encode a
// nextCursor off the last displayed row's (created_at, id).
export function splitPage<R extends { created_at: string; id: string }>(rows: R[], lim: number): { page: R[]; nextCursor: string | null } {
  const page = rows.slice(0, lim)
  const last = page[page.length - 1]
  return { page, nextCursor: rows.length > lim && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null }
}

export type LedgerCheck<T> = { kind: 'new' } | { kind: 'replay'; result: T } | { kind: 'conflict' }

interface LedgerRow { request_fingerprint: string; result_json: string }

// Runs INSIDE the caller's own BEGIN IMMEDIATE transaction — never opens one
// itself. Every later mutation composes checkCommand then, if 'new', does its
// writes and finishes with storeCommand, all inside one transaction() callback
// on the same `tx` handle. Same (actorScope,actorId,commandId) key with the
// same requestFingerprint replays the stored result; a changed fingerprint on
// the same key conflicts and writes nothing.
export function checkCommand<T>(tx: Db, command: CommandEnvelope): LedgerCheck<T> {
  const row = tx.prepare(
    `SELECT request_fingerprint, result_json FROM command_ledger_v2
     WHERE actor_scope = ? AND actor_id = ? AND command_id = ?`,
  ).get(command.actorScope, command.actorId, command.commandId) as LedgerRow | undefined
  if (!row) return { kind: 'new' }
  if (row.request_fingerprint !== command.requestFingerprint) return { kind: 'conflict' }
  return { kind: 'replay', result: JSON.parse(row.result_json) as T }
}

// Last-subscription retention, shared by unsubscribe and account deletion so
// the two exits from "a source lost its last subscriber" cannot drift. Runs
// INSIDE the caller's own transaction; returns true iff the source row was
// deleted. A source is kept when anything still depends on it: a remaining
// subscriber, non-allowed governance, a federation relationship, the
// administrative retention flag, ANY audit history (source_audit_v2.source_id is
// ON DELETE CASCADE, so keeping the source row is the only way to keep a
// moderation record), or CURRENT verification evidence.
//
// V3 Task 7 — evidence-aware cleanup (spec §5, replacing V2's interim
// retain-if-any-RESTRICT-child rule AND V1's deferred origin_verification
// branch). When nothing above retains the source, it applies the SAME step-4
// rules purge uses (via the shared removeSourceEvidence helper) — shared logical
// items reselect, unsupported items delete, descendant-referenced items become
// structural tombstones, unreferenced publishers delete — then deletes the source
// row. It writes NO block tombstone (cleanup is not a moderation action) and
// appends ONE journal reset only when an ordinary item was actually affected.
export type ReapResult = { kind: 'reaped' } | { kind: 'refused'; reason: 'has_subscribers' | 'not_allowed' | 'federated' | 'instance_member' | 'admin_retained' | 'audit_history' | 'verified_origin_evidence' }
// The command-layer outcome adds the two idempotency-ledger cases (source
// not found, replayed command fingerprint mismatch) that only apply once
// reapSource is wrapped behind checkCommand/storeCommand in sqlite.ts —
// reapSource itself (the raw guard chain below) only ever returns ReapResult.
export type ReapCommandResult = ReapResult | { kind: 'unknown' } | { kind: 'conflict' }

// The full operator-reap command (Task 2, admin-governance-visibility): every
// guard reapSourceIfOrphaned always enforced, PLUS an operator override for
// the two guards auto-reap has no way to bypass (source_audit_v2 row,
// admin_retained). governance/subscription/federation stay always-enforced
// regardless of force; admin_retained, source_audit_v2, and verified-origin
// evidence are each gated on `!opts.force` — force must be explicit to lift
// any of them, never silent.
// A source whose feed has NEVER once been fetched successfully and has failed
// repeatedly is a dead reference, not a live source. Both retention guards in
// reapSource below exist to preserve evidence for a source that still EXISTS;
// neither should pin a URL that has never resolved. The commonest case: a guest
// account posts, verification mints a source for its per-user feed, the guest is
// swept, and that feed 404s forever while its items keep displaying from it.
// ponytail: fixed threshold, no setting — at one poll per cycle this is hours of
// unbroken failure, and nobody has asked to tune it.
export const DEAD_SOURCE_FAILURES = 20

export function isDeadSource(tx: Db, sourceId: string): boolean {
  const h = tx.prepare(
    `SELECT last_success_at, consecutive_failures FROM source_health_v2 WHERE source_id = ?`,
  ).get(sourceId) as { last_success_at: string | null; consecutive_failures: number } | undefined
  return h !== undefined && h.last_success_at === null && h.consecutive_failures >= DEAD_SOURCE_FAILURES
}

// Why the automatic cleanup would keep this source, or null when it would remove it.
// `leavingOwnerId` asks as if that person had already unsubscribed.
export function reapRefusal(tx: Db, sourceId: string, leavingOwnerId = '', force = false): (ReapResult & { kind: 'refused' })['reason'] | null {
  const { n } = tx.prepare(`SELECT COUNT(*) AS n FROM source_subscriptions_v2 WHERE source_id = ? AND owner_id <> ?`).get(sourceId, leavingOwnerId) as { n: number }
  if (n > 0) return 'has_subscribers'
  const source = tx.prepare(`SELECT governance, admin_retained, canonical_url, provenance FROM remote_sources_v2 WHERE id = ?`).get(sourceId) as { governance: SourceGovernance; admin_retained: 0 | 1; canonical_url: string; provenance: string } | undefined
  if (!source || source.governance !== 'allowed') return 'not_allowed'
  if (tx.prepare(`SELECT 1 FROM federation_relationships_v2 WHERE source_id = ?`).get(sourceId)) return 'federated'
  // Instance-membership retention guard (2026-08-06 design rev 2): a member's
  // verified_origin claim churns far more often than its membership does, so
  // gating reap on the claim alone (verified_origin_evidence, below) let a
  // still-governed member get auto-reaped the moment its claim lapsed. Check
  // membership directly instead — force is still the only way past it.
  // `dead` narrows the two evidence-retention guards below (NOT the subscriber,
  // federation, admin_retained or audit_history guards — those record a human
  // decision, which a broken feed does not undo).
  const dead = isDeadSource(tx, sourceId)
  if (!force && !dead && source.provenance === 'origin_verification' && approvedInstanceFor(tx, source.canonical_url) !== null) {
    return 'instance_member'
  }
  if (!force && source.admin_retained !== 0) return 'admin_retained'
  if (!force && tx.prepare(`SELECT 1 FROM source_audit_v2 WHERE source_id = ? LIMIT 1`).get(sourceId)) return 'audit_history'
  // Verification-evidence retention guard (spec §2.4/§7): a source whose
  // deliveries are CURRENT verification evidence for any logical item — i.e. they
  // back a verified_origin publisher claim — is never removed UNLESS force is
  // explicitly set (this is the one guard force CAN lift, but never silently).
  const hasVerifiedOrigin = tx.prepare(`SELECT 1 FROM publisher_claims_v2 WHERE source_id = ? AND evidence_level = 'verified_origin' LIMIT 1`).get(sourceId)
  if (hasVerifiedOrigin && !force && !dead) return 'verified_origin_evidence'
  return null
}

export function reapSource(tx: Db, sourceId: string, opts: { force: boolean }, now: string = new Date().toISOString()): ReapResult {
  const reason = reapRefusal(tx, sourceId, '', opts.force)
  if (reason) return { kind: 'refused', reason }
  // Evidence-aware cleanup: remove the source's evidence under the shared step-4
  // rules and delete the source row. NO block tombstone; ONE reset iff an ordinary
  // item was affected (a zero-effect cleanup appends nothing).
  const { ordinaryAffected } = removeSourceEvidence(tx, { sourceId, now })
  if (ordinaryAffected) appendJournal(tx, { kind: 'reset', changeMask: 'barrier' }, now)
  return { kind: 'reaped' }
}

// Auto-reap (unsubscribe, account deletion): every guard enforced, force
// never available. reapSource's own admin_retained/audit_history/
// verified-origin checks, all gated on `!opts.force`, produce byte-for-byte
// the same refusals this function always had when called with force: false.
export function reapSourceIfOrphaned(tx: Db, sourceId: string, now: string = new Date().toISOString()): boolean {
  return reapSource(tx, sourceId, { force: false }, now).kind === 'reaped'
}

export function storeCommand<T>(tx: Db, command: CommandEnvelope, result: T, now: string): void {
  // Explicit column list (frozen contract): later verticals add columns to
  // command_ledger_v2, and a positional INSERT would silently break.
  tx.prepare(
    `INSERT INTO command_ledger_v2 (actor_scope, actor_id, command_id, request_fingerprint, result_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(command.actorScope, command.actorId, command.commandId, command.requestFingerprint, JSON.stringify(result), now)
}
