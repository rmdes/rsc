import { randomUUID } from 'node:crypto'
import type { DatabaseContext, WriteTx } from './database.ts'
import { isPrivateIp } from '../domain/push-guard.ts'
import type { LookupFn } from '../domain/push-guard.ts'
import {
  BOUNDS, fetchBounded, readCappedBody, raceDeadline, DeadlineError, parseCandidates,
  insertRedirects, overwriteObservationVersion, resetObservationJob, findCurrentDeliveryVersion,
  type FetchCtx, type FetchResult,
} from './acquisition.ts'
import type { RedirectObservation, ResolveVerificationInput, VerificationFeedItem, NewObservationVersion, PermanentRedirectProof, ProjectionViewer } from './types.ts'
import { applyPresentation, applySelectionHints, getOrCreatePublisher, answersItself, isOfItsSite, placeAsItsSite, recordIncomingMentions, removeItems, recordReconciliationFailure } from './reconcile.ts'
import { ownDeliveries, projectItem } from './projector.ts'
import { appendJournal } from './journal.ts'
import { appendItemAudit } from './moderation.ts'
import { isTombstoned } from './tombstones.ts'
import { isRemovalNotice } from './local.ts'
import { sameHost } from '../domain/same-page.ts'
import { approvedInstanceFor } from './membership.ts'

// Bounded origin verification — SCHEDULING + the batched fetch (V3 Task 4, spec
// §7). A valid publisher (origin feed) URL first seen in an aggregate claim
// enqueues one check per (logical item, URL) and one batch job on V2's ONE
// reconciliation drain; the drain runs a single bounded fetch per URL and hands
// the parsed response to resolveVerificationBatch. OUTCOME handling (containment
// match, the verified rung, publisher aliases) is Task 5 — resolveVerificationBatch
// is a no-op stub here. Attempt counts and next-attempt times live ONLY on the
// job rows; the check row carries state + timestamps only.

// Bounds (spec §7.1, plan-adjustable). Each is pinned by a boundary test.
export const VERIFICATION_MAX_NEW_PER_RESPONSE = 25
export const VERIFICATION_MAX_PENDING_PER_PUBLISHER = 50
export const VERIFICATION_MAX_PENDING_PER_SOURCE = 200
export const VERIFICATION_RESPONSE_REUSE_MS = 10 * 60 * 1000

// Synchronous URL gate for scheduling (runs inside the reconcile write tx, so it
// cannot do DNS): http(s) only, no credentials, and reject IP-literal private
// hosts. The AUTHORITATIVE SSRF guard — DNS resolution on the initial URL AND on
// every redirect hop — runs at fetch time (checkFetchHop inside fetchBounded);
// a stored URL is never trusted. isPrivateIp returns false for domain names, so
// those pass here and are resolved at fetch time.
function normalizeVerificationUrl(raw: string): string | null {
  let u: URL
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  const host = u.hostname.replace(/^\[|\]$/g, '') // strip IPv6 brackets (mirrors checkCallbackUrl)
  if (host === 'localhost' || host.endsWith('.localhost')) return null
  if (isPrivateIp(host)) return null
  u.hash = ''
  return u.toString()
}

// Schedule one containment check per (logical item, publisher feed URL) plus at
// most one active batch job per batch key (spec §7.1). Called from V2
// reconciliation's aggregate-claim path when a valid publisher URL is first seen.
// The batch key is the normalized publisher feed URL. All caps hold exactly; a
// URL that fails normalization/SSRF, a re-seen (item, URL) pair, or a capped
// insertion creates NOTHING. Job dedup is an app-level check INSIDE this write
// transaction — the single Core process needs no lease.
export function scheduleVerification(
  tx: WriteTx,
  input: { logicalItemId: string; sourceId: string; publisherFeedUrl: string; now: string },
): void {
  const { logicalItemId, sourceId, now } = input
  const url = normalizeVerificationUrl(input.publisherFeedUrl)
  if (!url) return // fails normalization / sync SSRF gate

  // re-seeing a known (item, URL) pair creates nothing (UNIQUE also enforces it), with one
  // exception: whose word it is decides whether the author feed may be joined (mayJoin). When
  // a relay named the author first and the post's own site says so now, the check passes to
  // the site, and one that has failed runs again. That happens once for a check.
  const known = tx.prepare(`SELECT id, state, source_id FROM verification_checks_v2 WHERE logical_item_id = ? AND publisher_feed_url = ?`)
    .get(logicalItemId, url) as { id: string; state: string; source_id: string } | undefined
  if (known) {
    if (known.state === 'verified' || namedByItsSite(tx, logicalItemId, known.source_id) || !namedByItsSite(tx, logicalItemId, sourceId)) return
    if (known.state === 'pending') {
      tx.prepare(`UPDATE verification_checks_v2 SET source_id = ? WHERE id = ?`).run(sourceId, known.id)
      return
    }
  }

  // cap: at most 50 pending checks per publisher URL
  const perPublisher = (tx.prepare(`SELECT COUNT(*) AS n FROM verification_checks_v2 WHERE publisher_feed_url = ? AND state = 'pending'`).get(url) as { n: number }).n
  if (perPublisher >= VERIFICATION_MAX_PENDING_PER_PUBLISHER) return

  // cap: at most 200 pending checks per source
  const perSource = (tx.prepare(`SELECT COUNT(*) AS n FROM verification_checks_v2 WHERE source_id = ? AND state = 'pending'`).get(sourceId) as { n: number }).n
  if (perSource >= VERIFICATION_MAX_PENDING_PER_SOURCE) return

  // cap: at most 25 previously-unseen publisher URLs. The pinned signature carries
  // no run id, so "per aggregate response" is enforced as at most 25 DISTINCT
  // pending publisher URLs per source — a single response cannot exceed it, so the
  // spec bound (26 distinct URLs in one response ⇒ 25 checks) holds; it is a
  // strictly tighter ceiling across responses. ponytail: per-source distinct-URL
  // count; thread a run id only if per-poll (not per-source) accounting ever matters.
  const urlAlreadyPending = tx.prepare(`SELECT 1 FROM verification_checks_v2 WHERE source_id = ? AND publisher_feed_url = ? AND state = 'pending'`).get(sourceId, url)
  if (!urlAlreadyPending) {
    const distinctUrls = (tx.prepare(`SELECT COUNT(DISTINCT publisher_feed_url) AS n FROM verification_checks_v2 WHERE source_id = ? AND state = 'pending'`).get(sourceId) as { n: number }).n
    if (distinctUrls >= VERIFICATION_MAX_NEW_PER_RESPONSE) return
  }

  if (known) tx.prepare(`UPDATE verification_checks_v2 SET source_id = ?, state = 'pending', resolved_at = NULL WHERE id = ?`).run(sourceId, known.id)
  else tx.prepare(
    `INSERT INTO verification_checks_v2 (id, logical_item_id, source_id, publisher_feed_url, batch_key, state, created_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL)`,
  ).run(randomUUID(), logicalItemId, sourceId, url, url, now)

  // one active drain job per batch key (app-level dedup inside this tx). The job
  // is the verification-ready shape V2 created: kind='verification',
  // verification_batch_key set, run_id/observation_version_id NULL. Attempts and
  // next-attempt times live here, never on the check.
  const activeJob = tx.prepare(`SELECT 1 FROM reconciliation_jobs_v2 WHERE kind = 'verification' AND verification_batch_key = ? AND status IN ('pending','processing','retrying') LIMIT 1`).get(url)
  if (!activeJob) {
    tx.prepare(
      `INSERT INTO reconciliation_jobs_v2 (id, kind, run_id, observation_version_id, verification_batch_key, status, attempts, next_attempt_at, failure_category, diagnostic, created_at)
       VALUES (?, 'verification', NULL, NULL, ?, 'pending', 0, ?, NULL, NULL, ?)`,
    ).run(randomUUID(), url, now, now)
  }
}

// ---- the bounded batched fetch (spec §7.1) ----------------------------------
// ONE fetch per batch key serves every pending check for that publisher URL,
// reusing V2's §1.5 network/bounds profile verbatim (10 s deadline, ≤5 redirects,
// 5 MiB decoded cap, SSRF + credential guard on EVERY hop via fetchBounded). A
// response fetched within the last 10 minutes serves newly queued checks without
// refetching, from an in-process cache.
// ponytail: in-process response cache; persist it only if verification ever
// outlives the process.

type FetchedOutcome = ResolveVerificationInput['outcome']

export interface VerificationRunnerDeps {
  db: DatabaseContext
  store: { resolveVerificationBatch(input: ResolveVerificationInput): void }
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  now?: () => string
}

export function createVerificationRunner(deps: VerificationRunnerDeps): {
  runVerificationBatch(claim: { kind: 'verification'; jobId: string; batchKey: string }, now: string): Promise<void>
} {
  const fetchFn = deps.fetchFn ?? fetch
  const cache = new Map<string, { fetchedAt: number; outcome: FetchedOutcome }>()

  async function runVerificationBatch(claim: { kind: 'verification'; jobId: string; batchKey: string }, now: string): Promise<void> {
    const batchKey = claim.batchKey

    // Paused/blocked targets are NEVER fetched (spec §7.1). The tombstone-hop
    // guard is Task 7 (blocked_source_tombstones_v2 is empty until purge; the
    // per-redirect isTombstoned check lands with acquisition's Task-7 seam).
    const blocked = deps.db.read((tx) => tx.prepare(
      `SELECT 1 FROM remote_sources_v2 WHERE canonical_url = ? AND (governance = 'blocked' OR operation = 'paused') LIMIT 1`,
    ).get(batchKey))
    if (blocked) {
      deps.store.resolveVerificationBatch({ claim, outcome: { kind: 'operational_failure', category: 'blocked_target', diagnostic: null }, now })
      return
    }

    // Every redirect hop is tombstone-checked (spec §5.1) exactly like acquisition:
    // a hop landing on a tombstoned URL is never fetched. Read-through per hop.
    const isTombstonedHop = (url: string): boolean => deps.db.read((tx) => isTombstoned(tx, url))

    let outcome: FetchedOutcome
    const cached = cache.get(batchKey)
    if (cached && Date.parse(now) - cached.fetchedAt < VERIFICATION_RESPONSE_REUSE_MS) {
      outcome = cached.outcome // reuse within the 10-minute window: no refetch
    } else {
      outcome = await fetchAndParse(batchKey, fetchFn, deps.lookupFn, now, isTombstonedHop)
      if (outcome.kind === 'fetched') cache.set(batchKey, { fetchedAt: Date.parse(now), outcome })
    }
    // Hand off to Task 5's outcome handler (stub today — it terminalizes the job,
    // evaluates containment for every pending check, and persists verified evidence).
    deps.store.resolveVerificationBatch({ claim, outcome, now })
  }

  return { runVerificationBatch }
}

async function fetchAndParse(url: string, fetchFn: typeof fetch, lookupFn: LookupFn | undefined, now: string, isTombstonedHop: (url: string) => boolean): Promise<FetchedOutcome> {
  const deadlineMs = BOUNDS.totalDeadlineMs
  // Verification owns no aliases and sends no conditional validators (always a
  // fresh fetch when uncached); the per-hop SSRF/credential guard is inside
  // fetchBounded. A neutral batch-scoped sourceId disables alias-ownership
  // collisions (verification does not own any source's redirect chain).
  const ctx: FetchCtx = {
    fetchFn, lookupFn, signal: AbortSignal.timeout(deadlineMs),
    sourceId: `verify:${url}`, ownedAliases: new Set<string>(), validators: null, aliasOwner: () => null,
    isTombstoned: isTombstonedHop,
  }
  let result: FetchResult
  try {
    result = await raceDeadline(fetchBounded(url, ctx), deadlineMs)
  } catch (err) {
    const timeout = err instanceof DeadlineError || (err instanceof Error && err.name === 'TimeoutError')
    return { kind: 'operational_failure', category: timeout ? 'timeout' : 'network', diagnostic: err instanceof Error ? err.message : 'fetch failed' }
  }
  if (result.kind !== 'response') {
    return { kind: 'operational_failure', category: result.kind, diagnostic: null }
  }
  const { body, exceeded } = await readCappedBody(result.res)
  if (exceeded || body == null) return { kind: 'operational_failure', category: 'body_limit', diagnostic: null }

  let parsed
  try {
    parsed = await parseCandidates(body, result.effectiveUrl)
  } catch (err) {
    return { kind: 'operational_failure', category: 'feed_parse', diagnostic: err instanceof Error ? err.message : 'parse failed' }
  }

  // Map parsed candidates to the two convergence keys Task 5 matches on (exact
  // normalized permalink, or exact explicit opaque id). Evidence carries the
  // canonical material; Task 5 persists a direct-origin delivery under a
  // find-or-created source on a match.
  const parsedItems: VerificationFeedItem[] = parsed.candidates.map((c) => {
    const n = JSON.parse(c.normalizedJson) as { permalink: string | null }
    const evidence: NewObservationVersion = {
      id: randomUUID(), deliveryId: randomUUID(), wireOrdinal: c.wireOrdinal, arrivalAt: now,
      fingerprintVersion: BOUNDS.fingerprintVersion, fingerprint: c.fingerprint,
      canonicalMaterial: c.canonicalMaterial, rawEvidenceJson: c.rawEvidenceJson, normalizedJson: c.normalizedJson,
    }
    return { normalizedPermalink: n.permalink ?? null, opaqueId: c.keyKind === 'opaque' ? c.key : null, evidence }
  })
  // A proven permanent redirect of the publisher's own feed (spec §1.6) may
  // establish a publisher-feed alias in Task 5.
  const publisherRedirect = result.provenAliases.length > 0
    ? { fromUrl: url, toUrl: result.provenAliases[result.provenAliases.length - 1] }
    : null
  return { kind: 'fetched', parsedItems, publisherRedirect, redirects: result.redirects }
}

// ---- outcome handling (V3 Task 5, spec §4.2-4.3) ----------------------------
// Resolve a fetched verification batch into per-check verified/unverified outcomes
// inside the caller's ONE db.write() (store.resolveVerificationBatch wraps this).
// On a containment match: persist a direct-origin delivery + evidence under a
// find-or-created origin_verification source (governance INHERITED from the
// asserting aggregate — a verified origin of a quarantined aggregate is itself
// quarantined), a verified_origin publisher claim, one system-actor item-audit
// entry, and an inline hint recompute through the SHARED comparator. The §6
// journal upsert fires ONLY when the ordinary selection/author actually changed.
// A successful fetch with no match sets `unverified` — not terminal: the check
// is picked up again by a LATER batch fetch for the same URL (this function's
// own query below matches state IN ('pending', 'unverified')), and can
// transition to `verified` if that fetch's fresh evidence now contains a match.
// No fetch is triggered on the check's own behalf. An operational failure
// rides the SHARED drain backoff and exhausts to `unverified` at eight attempts.

const ANON_VIEWER: ProjectionViewer = { localAccountId: null, activeSourceIds: [] }
// A valid empty AdminAcquisitionCounters JSON for the synthetic verification run.
// Exported (Task 6 review, narrow exception to "no live-path edits" — same
// exception taken in Task 0 for the canary): migration/convert.ts's synthetic
// run row needs the identical shape and shares this definition instead of a
// byte-copy, so the two can never drift apart.
export const EMPTY_COUNTERS = JSON.stringify({ candidates: 0, seen: 0, observed: 0, unchanged: 0, skipped: 0, omitted: 0, itemsTruncated: false, bodyLimitExceeded: false, notModified: false, retentionFiltered: 0 })

export function resolveVerificationBatch(tx: WriteTx, input: ResolveVerificationInput, publicUrl: string | null = null): void {
  const { claim, outcome, now } = input
  const batchKey = claim.batchKey

  if (outcome.kind === 'operational_failure') {
    // Shared drain backoff + eight-attempt exhaustion (reused verbatim). Terminalising
    // the still-pending checks on exhaustion lives INSIDE recordReconciliationFailure —
    // the one point every exhaustion path converges on, including the drain's catch.
    recordReconciliationFailure(tx, { jobId: claim.jobId, now, category: 'operational_exhausted', diagnostic: outcome.diagnostic, retryAt: null })
    return
  }

  // The fetch checks the block list per hop, but a reused response never fetches and a
  // running one is past its check. Matching nothing settles the checks normally.
  const parsedItems = isTombstoned(tx, batchKey) ? [] : outcome.parsedItems
  const ownAnswer = outcome.redirects.every((hop) => sameHost(batchKey, hop.toEvidence))

  const checks = tx.prepare(`SELECT id, logical_item_id, source_id FROM verification_checks_v2 WHERE batch_key = ? AND state IN ('pending', 'unverified')`).all(batchKey) as { id: string; logical_item_id: string; source_id: string }[]
  let anyVerified = false
  let originSourceId: string | null = null
  let originPublisherId: string | null = null

  for (const check of checks) {
    const match = mayJoin(tx, check.logical_item_id, batchKey, check.source_id, ownAnswer) ? matchContainment(tx, check.logical_item_id, parsedItems) : null
    if (!match) {
      tx.prepare(`UPDATE verification_checks_v2 SET state = 'unverified', resolved_at = ? WHERE id = ?`).run(now, check.id)
      continue
    }
    if (originSourceId === null) {
      originSourceId = findOrCreateOriginSource(tx, batchKey, check.source_id, now)
      originPublisherId = getOrCreatePublisher(tx, batchKey, 'feed_anchored', now)
    }
    persistVerifiedDelivery(tx, { itemId: check.logical_item_id, sourceId: originSourceId, publisherId: originPublisherId!, match, commandId: `verify:${claim.jobId}:${check.id}`, batchKey, redirects: outcome.redirects, ownAnswer, publicUrl, now })
    tx.prepare(`UPDATE verification_checks_v2 SET state = 'verified', resolved_at = ? WHERE id = ?`).run(now, check.id)
    anyVerified = true
  }

  // A proven permanent redirect of the publisher's OWN feed (spec §1.6) may
  // establish a publisher-feed alias — only when a verified direct origin was
  // actually established (an aggregate redirect never merges publishers).
  if (anyVerified && outcome.publisherRedirect) writePublisherFeedAlias(tx, outcome.publisherRedirect, originPublisherId!, now)

  tx.prepare(`UPDATE reconciliation_jobs_v2 SET status = 'reconciled' WHERE id = ?`).run(claim.jobId)
}

// An author feed is joined only if it is of the post's own site, or if that site named it: a
// planet may say who wrote what it publishes under its own address. Otherwise any feed could
// name itself as author of another site's post and show its own text there. Accepted loss: an
// author feed on a third host (a feed service), named by a planet that links to the original
// post, looks just the same and is not joined; the planet's copy stays, without a verified
// author. An item without a permalink key is reached only by the source that names the feed.
// A feed that answered from another site is no feed of the site it was asked under.
function mayJoin(tx: WriteTx, itemId: string, feedUrl: string, claimingSourceId: string, ownAnswer: boolean): boolean {
  const site = ownAnswer ? feedUrl : '' // '' is of no site
  return isOfItsSite(tx, itemId, site, () => true) || (ownAnswer && namedByItsSite(tx, itemId, claimingSourceId))
}

// Whether the word of a source on an item is that of the post's own site: by its address,
// and by where its copy of the item was read last: an earlier reading lends no name.
function namedByItsSite(tx: WriteTx, itemId: string, sourceId: string): boolean {
  const sourceUrl = tx.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(sourceId) as string
  if (!isOfItsSite(tx, itemId, sourceUrl)) return false
  const run = tx.prepare(
    `SELECT v.last_seen_run_id FROM logical_identity_keys_v2 k JOIN deliveries_v2 d ON d.id = k.key JOIN observation_versions_v2 v ON v.delivery_id = d.id
     WHERE k.kind = 'delivery' AND k.logical_item_id = ? AND d.source_id = ? ORDER BY v.last_seen_at DESC LIMIT 1`,
  ).pluck().get(itemId, sourceId) as string | undefined
  return run !== undefined && answersItself(tx, sourceUrl, run)
}

// Containment holds ONLY by the two convergence keys (spec §4.2): exact normalized
// permalink, or resolved (origin) publisher + exact explicit opaque id — never by
// title/timestamp/similarity. The item's stored identity keys are already the
// normalized forms the origin feed's normalized_json produces, so compare directly.
function matchContainment(tx: WriteTx, itemId: string, parsedItems: VerificationFeedItem[]): VerificationFeedItem | null {
  const permalinks = new Set((tx.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND logical_item_id = ?`).all(itemId) as { key: string }[]).map((r) => r.key))
  const opaques = new Set((tx.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE logical_item_id = ? AND kind LIKE 'opaque:%'`).all(itemId) as { key: string }[]).map((r) => r.key))
  for (const p of parsedItems) {
    if (p.normalizedPermalink && permalinks.has(p.normalizedPermalink)) return p
    if (p.opaqueId && opaques.has(p.opaqueId)) return p
  }
  return null
}

// Find-or-create the direct-origin source keyed by the batch (origin feed) URL,
// with the foundation's verification defaults. Governance comes from an
// APPROVED federated instance whose prefix covers the origin's URL, when one
// exists (instance-governed members, spec 2026-07-25 — the instance's
// governance wins over the asserting aggregate's, e.g. a cross-instance echo
// through a quarantined aggregate still mints allowed under an allowed
// instance); otherwise INHERITED from the asserting aggregate source at
// creation time (today's behavior — found sources keep their state either way).
function findOrCreateOriginSource(tx: WriteTx, url: string, assertingSourceId: string, now: string): string {
  const existing = tx.prepare(`SELECT id FROM remote_sources_v2 WHERE canonical_url = ?`).get(url) as { id: string } | undefined
  if (existing) return existing.id
  const assertingGovernance = (tx.prepare(`SELECT governance FROM remote_sources_v2 WHERE id = ?`).get(assertingSourceId) as { governance: string } | undefined)?.governance ?? 'allowed'
  const inst = approvedInstanceFor(tx, url)
  const gov = inst ? inst.governance : assertingGovernance
  const id = randomUUID()
  tx.prepare(
    `INSERT INTO remote_sources_v2 (id, canonical_url, attribution_mode, operation, governance, provenance, provenance_note, admin_retained, overridden, created_at)
     VALUES (?, ?, 'single_publisher', 'enabled', ?, 'origin_verification', NULL, 0, 0, ?)`,
  ).run(id, url, gov, now)
  return id
}

// Persist a fully-reconciled direct-origin delivery so the verified evidence
// participates in BOTH ordinary comparators (while its source is ordinary-eligible)
// and can supply displayed content: a synthetic terminal acquisition run, the
// delivery + its observation version, a reconciled observation job (so the version
// is ordinary-eligible), the delivery identity key + a baseline presentation entry,
// and a verified_origin publisher claim. Then a system-actor audit + inline hint
// recompute + the §6 journal effect.
function persistVerifiedDelivery(tx: WriteTx, a: { itemId: string; sourceId: string; publisherId: string; match: VerificationFeedItem; commandId: string; batchKey: string; redirects: RedirectObservation[]; ownAnswer: boolean; publicUrl: string | null; now: string }): void {
  const { itemId, sourceId, publisherId, match, commandId, batchKey, now } = a
  const strangersOnly = ownDeliveries(tx, itemId).size === 0
  const ev = match.evidence
  const keyKind = match.opaqueId ? 'opaque' : 'permalink'
  const key = match.opaqueId ?? match.normalizedPermalink ?? ev.deliveryId

  // Resolve-or-create the delivery + its ONE version (mirrors acquisition's §2.2
  // classification, phase B/I4: overwrite-in-place, never a second row).
  // TWO logical items can match the SAME parsed origin entry — matchContainment
  // pools `opaque:%` across publisher scopes, which is what makes an origin match
  // possible at all — and a later batch can re-verify an entry already persisted.
  // Both must converge on the ONE row UNIQUE(source_id, key_kind, key) allows.
  //
  // This never needs the retention age-ingest gate (acquisition.ts's maxAgeDays
  // check): it only runs on a matchContainment hit, which requires `match`'s
  // permalink/opaqueId to already be a stored identity key of the (already-
  // existing) `itemId` above — this path re-records verified evidence for an
  // item that already passed the gate (or predates it); it never originates a
  // logical item from arbitrary origin-feed content. A trimmed item's
  // verification_checks_v2 row is deleted at trim time (threading.ts's
  // deleteLogicalNode/convertToStructuralTombstone), so there's no leftover
  // check for a later batch to resurrect it through here either.
  const existingDelivery = tx.prepare(`SELECT id FROM deliveries_v2 WHERE source_id = ? AND key_kind = ? AND key = ?`).get(sourceId, keyKind, key) as { id: string } | undefined
  const deliveryId = existingDelivery?.id ?? ev.deliveryId
  // By-DELIVERY lookup (I-A review), never by fingerprint: `presentation_entries_v2`
  // and `reconciliation_jobs_v2` are both UNIQUE on `observation_version_id` (C1),
  // so a second version row for an already-verified delivery collides downstream —
  // the fix is to never create one, not to catch the collision. And never an
  // unordered `WHERE delivery_id = ?` scan either (review fix): a cap-era or
  // not-yet-collapsed delivery can have several sibling version rows, and
  // resolving anything but the CURRENT-DISPLAY one silently overwrites a version
  // nobody reads (findCurrentDeliveryVersion — shared with acquisition.ts's
  // identical resolution, see its comment).
  const existingVersion = findCurrentDeliveryVersion(tx, deliveryId)
  const versionId = existingVersion?.id ?? ev.id

  // A synthetic terminal acquisition run backs every persist — first verification
  // or a later re-verify alike — so last_seen_run_id always references a real row.
  const runId = randomUUID()
  tx.prepare(
    `INSERT INTO acquisition_runs_v2 (id, source_id, reason, status, started_at, acquisition_committed_at, completed_at, outcome, counters_json, failure_category, diagnostic, push_capability_json)
     VALUES (?, ?, 'scheduled', 'terminal', ?, ?, ?, 'parsed', ?, NULL, NULL, NULL)`,
  ).run(runId, sourceId, now, now, now, EMPTY_COUNTERS)
  insertRedirects(tx, runId, a.redirects)

  if (existingDelivery) tx.prepare(`UPDATE deliveries_v2 SET last_seen_at = ?, last_seen_run_id = ?, seen_count = seen_count + 1 WHERE id = ?`).run(now, runId, deliveryId)
  else tx.prepare(`INSERT INTO deliveries_v2 (id, source_id, key_kind, key, first_seen_at, last_seen_at, last_seen_run_id, seen_count) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`).run(deliveryId, sourceId, keyKind, key, now, now, runId)

  if (existingVersion) {
    // Re-verification of an already-persisted delivery: overwrite the ONE
    // version row in place — same `id`; `arrival_at`/`run_id` (the version's OWN
    // first-arrival tuple) stay untouched (spec I2) — and re-pend its
    // observation job so the ordinary drain re-reconciles it. Literally the same
    // two writes acquisition's own changed-material branch makes (I4).
    overwriteObservationVersion(tx, { id: versionId, fingerprint: ev.fingerprint, canonicalMaterial: Buffer.from(ev.canonicalMaterial), rawEvidenceJson: ev.rawEvidenceJson, normalizedJson: ev.normalizedJson, now, runId })
    resetObservationJob(tx, versionId, now)
  } else {
    // First verification of this delivery: the one legitimate insert.
    tx.prepare(
      `INSERT INTO observation_versions_v2 (id, delivery_id, fingerprint_version, fingerprint, canonical_material, arrival_at, run_id, wire_ordinal, last_seen_at, last_seen_run_id, seen_count, raw_evidence_json, normalized_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(versionId, deliveryId, ev.fingerprintVersion, ev.fingerprint, Buffer.from(ev.canonicalMaterial), now, runId, ev.wireOrdinal, now, runId, ev.rawEvidenceJson, ev.normalizedJson)

    // reconciled observation job → the version is ordinary-eligible immediately.
    tx.prepare(
      `INSERT INTO reconciliation_jobs_v2 (id, kind, run_id, observation_version_id, verification_batch_key, status, attempts, next_attempt_at, failure_category, diagnostic, created_at)
       VALUES (?, 'observation', ?, ?, NULL, 'reconciled', 0, ?, NULL, NULL, ?)`,
    ).run(randomUUID(), runId, versionId, now, now)
  }

  // The presentation entry goes through the SHARED accepted-chain writer on
  // EVERY call — first verification and a re-verify alike — so a verified
  // delivery's entry carries the same effective_updated_at/provenance, the same
  // unchanged-material suppression and the same rollback watermark an
  // acquisition-written entry does. `now` is this delivery's arrival either way
  // (the synthetic run above commits at `now`).
  const mat = JSON.parse(Buffer.from(ev.canonicalMaterial).toString('utf8')) as { title: string | null; content: string | null; link: string | null; updated: string | null; inReplyTo: string | null }
  const norm = JSON.parse(ev.normalizedJson) as { permalink: string | null; enclosures: unknown[] }
  applyPresentation(tx, { version_id: versionId, delivery_id: deliveryId }, mat, norm, now, now)

  // link the delivery to the logical item (the first matching item owns the key).
  tx.prepare(`INSERT OR IGNORE INTO logical_identity_keys_v2 (kind, key, logical_item_id) VALUES ('delivery', ?, ?)`).run(deliveryId, itemId)

  // the verified_origin author claim — the new strongest rung (spec §4.3).
  // Idempotent on (item, publisher, version) — review I-A/C-B guard: with the
  // job now re-pended on every re-verify, this same triple can be reached again
  // (via this function directly, or via reconcileClaim once the drain picks the
  // re-pended job back up); update in place instead of accumulating a duplicate
  // row. Two DIFFERENT items converging on the same delivery still each get
  // their own row (keyed by logical_item_id).
  const existingClaim = tx.prepare(`SELECT id FROM publisher_claims_v2 WHERE logical_item_id = ? AND publisher_id = ? AND observation_version_id = ?`).get(itemId, publisherId, versionId) as { id: string } | undefined
  if (existingClaim) tx.prepare(`UPDATE publisher_claims_v2 SET evidence_level = 'verified_origin' WHERE id = ?`).run(existingClaim.id)
  else tx.prepare(`INSERT INTO publisher_claims_v2 (id, logical_item_id, publisher_id, source_id, observation_version_id, evidence_level, first_seen_at) VALUES (?, ?, ?, ?, ?, 'verified_origin', ?)`).run(randomUUID(), itemId, publisherId, sourceId, versionId, now)

  if (strangersOnly) placeAsItsSite(tx, { itemId, versionId, publisherId, rawEvidence: ev.rawEvidenceJson, inReplyTo: mat.inReplyTo, arrival: now, now })

  // ONE system-actor item-audit entry (Task 1's appendItemAudit, synthesized commandId).
  appendItemAudit(tx, { logicalItemId: itemId, commandId, actorId: null, actorKind: 'system', action: 'origin_verified', category: null, note: null, result: { kind: 'verified', sourceId, publisherId, batchKey }, now })

  // inline hint recompute through the SHARED comparator; §6 upsert only when the
  // ordinary selection/author actually changed AND the item is ordinarily visible
  // (a hidden/quarantined item emits no frame).
  const sel = applySelectionHints(tx, itemId, versionId)
  // A response reused within VERIFICATION_RESPONSE_REUSE_MS can bring back an older text, and
  // its mentions, until the feed is read again. Accepted.
  // Not `now`: that was before the request, and the member may have looked since.
  if (a.ownAnswer) recordIncomingMentions(tx, { itemId, sourceUrl: batchKey, content: mat.content, publicUrl: a.publicUrl, now: new Date().toISOString() })
  // The first thing read of the author's feed can be that the post is gone.
  const removed = a.ownAnswer && isRemovalNotice(mat.content) ? removeItems(tx, { itemId, versionId, sourceUrl: batchKey, permalink: norm.permalink, now }) : []
  for (const id of removed) appendJournal(tx, { kind: 'upsert', logicalItemId: id, changeMask: 'presentation' }, now)
  if ((sel.deliveryChanged || sel.publisherChanged) && projectItem(tx, itemId, ANON_VIEWER) !== undefined) {
    appendJournal(tx, { kind: 'upsert', logicalItemId: itemId, changeMask: sel.deliveryChanged ? 'presentation' : 'author' }, now)
  }
}

// A verified direct-origin permanent-chain proof establishes URL → origin publisher
// (spec §1.6/§4.3). A URL already mapped to a DIFFERENT publisher is a collision:
// record a conflict and merge nothing.
function writePublisherFeedAlias(tx: WriteTx, redirect: PermanentRedirectProof, publisherId: string, now: string): void {
  const url = redirect.toUrl
  const existing = tx.prepare(`SELECT publisher_id FROM publisher_feed_aliases_v2 WHERE url = ?`).get(url) as { publisher_id: string } | undefined
  if (existing) {
    if (existing.publisher_id !== publisherId) {
      tx.prepare(`INSERT INTO logical_conflicts_v2 (id, logical_item_id, observation_version_id, kind, evidence_json, created_at) VALUES (?, NULL, NULL, 'publisher_alias_collision', ?, ?)`)
        .run(randomUUID(), JSON.stringify({ url, existing: existing.publisher_id, attempted: publisherId }), now)
    }
    return
  }
  tx.prepare(`INSERT INTO publisher_feed_aliases_v2 (url, publisher_id, created_at) VALUES (?, ?, ?)`).run(url, publisherId, now)
}
