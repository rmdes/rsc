import { kindOf } from '@rsc/render/src/enclosure.ts'
import { readEvent, type EventDto } from '../domain/event.ts'
import { picturesOf } from '../storage/pictures-sqlite.ts'
import { createHash } from 'node:crypto'
import { keptQuery, type ReadTx } from './database.ts'
import type { LinkCardDto, ReplyContextDto,
  ActDto, Does, EnclosureDto, LogicalItemDto, PageCardDto, SelectedAuthor, StartDto, TimelineLens, TimelineQuery,
  LogicalTimelineEnvelope, LogicalHistoryEnvelope, ProjectionViewer,
  PublicLocalAccount, PublicPublisher,
} from './types.ts'
import { snapshotJournalCursor } from './journal.ts'
import { whoIs, type Publisher } from './person-of.ts'
import { contentsOf, type FollowKind } from './channels.ts'
import { decodeCursor, encodeCursor } from '../domain/cursor.ts'
import { normalizePermalink } from './roots.ts'
import { DomainError } from '../domain/types.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { bareLike, ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'
import { ELSEWHERE_OR_BEFORE, ITS_PICTURE, ONLY_ANSWER, OWN_WEBSITE, TOLD_BY_BRIDGE_AT, WORDS_TOLD_AT } from '../webmentions/seen-by-feed.ts'
import type { PublicResponse } from '../webmentions/store.ts'
import { cameBack, childIsNew, madeHere } from '../networks/own-site.ts'
import { shownSql } from '../networks/shown.ts'
import type { ThereAnswer } from '../networks/types.ts'
import { decodeEntities, plaintext } from '@rsc/render/src/plaintext.ts'
import { cardText, cut } from '@rsc/render/src/card-text.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import { cardDto } from '../storage/page-cards-sqlite.ts'
import { linkCardOf } from '../link-cards/store.ts'
import { isSmall, picturesIn } from '../domain/html-pictures.ts'
import { short } from '../domain/profile.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { itemsAt } from '../webmentions/store.ts'
import { eventInText } from './event-text.ts'
import { tagsOfItem } from './tags.ts'
import { ACT_LINES_SQL, since, WORDED_SQL } from './acts-for-you.ts'
import { isBare, postKindOf, storedAct, titleRepeats, withoutAct, type StoredAct } from './acts.ts'

// Pure effective-selection and presentation-chain comparators (spec §3.2, §3.3,
// §3.6, §4.4). NO database access — reconciliation calls these to write hints and
// ordinary reads (Task 8) call the SAME functions to re-derive effective state, so
// stored selected-delivery/author/name fields are never authority (spec §3.1).

export type EvidenceLevel =
  | 'verified_origin'
  | 'bound_single_publisher'
  | 'aggregate_assertion'
  | 'source_scoped_fallback'

// Strongest first (rank 0). Vertical 3 PREPENDS the verified_origin rung at rank 0
// — an intentional in-place supersession of V2's exact three-level enum (spec §4.3).
// Because the comparator is strongest-first, the addition is PURELY ADDITIVE: no
// item without verified evidence changes selection. The others shift down one rank.
export const LEVEL_RANK: Record<EvidenceLevel, number> = {
  verified_origin: 0,
  bound_single_publisher: 1,
  aggregate_assertion: 2,
  source_scoped_fallback: 3,
}

// The complete durable first-arrival tuple (spec §2.2). Every first/latest rule
// uses all four components in order.
export interface FirstArrival {
  acquisitionCommittedAt: string
  runId: string
  wireOrdinal: number
  observationVersionId: string
}

export function compareFirstArrival(a: FirstArrival, b: FirstArrival): number {
  if (a.acquisitionCommittedAt !== b.acquisitionCommittedAt) return a.acquisitionCommittedAt < b.acquisitionCommittedAt ? -1 : 1
  if (a.runId !== b.runId) return a.runId < b.runId ? -1 : 1
  if (a.wireOrdinal !== b.wireOrdinal) return a.wireOrdinal - b.wireOrdinal
  if (a.observationVersionId !== b.observationVersionId) return a.observationVersionId < b.observationVersionId ? -1 : 1
  return 0
}

// The strongest evidence level that contains at least one eligible candidate.
function strongestEligibleLevel(levels: EvidenceLevel[]): EvidenceLevel | null {
  let best: EvidenceLevel | null = null
  for (const l of levels) if (best === null || LEVEL_RANK[l] < LEVEL_RANK[best]) best = l
  return best
}

// Public alias (spec §4.3, plan Appendix D): the strongest of a set of levels,
// null when empty — the four-level comparator, verified_origin first.
export function rankAttribution(levels: EvidenceLevel[]): EvidenceLevel | null {
  return strongestEligibleLevel(levels)
}

// ---- display-delivery selection (spec §3.2) ---------------------------------

export interface DeliveryCandidate {
  deliveryId: string
  level: EvidenceLevel
  arrival: FirstArrival
}

export function selectDisplayDelivery(candidates: DeliveryCandidate[], current: string | null): string | null {
  const level = strongestEligibleLevel(candidates.map((c) => c.level))
  if (level === null) return null
  const atLevel = candidates.filter((c) => c.level === level)
  if (current !== null && atLevel.some((c) => c.deliveryId === current)) return current
  return atLevel.reduce((a, b) => {
    const byArrival = compareFirstArrival(a.arrival, b.arrival)
    if (byArrival !== 0) return byArrival < 0 ? a : b
    return a.deliveryId <= b.deliveryId ? a : b // stable lexical delivery-id tie-break
  }).deliveryId
}

// ---- author selection is independent (spec §3.2) ----------------------------

export interface AuthorCandidate {
  claimId: string
  publisherId: string
  level: EvidenceLevel
  arrival: FirstArrival
}

export function selectAuthor(candidates: AuthorCandidate[], current: string | null): { publisherId: string; level: EvidenceLevel; observationVersionId: string } | null {
  const level = strongestEligibleLevel(candidates.map((c) => c.level))
  if (level === null) return null
  const atLevel = candidates.filter((c) => c.level === level)
  const retained = current !== null ? atLevel.find((c) => c.publisherId === current) : undefined
  const chosen = retained ?? atLevel.reduce((a, b) => {
    const byArrival = compareFirstArrival(a.arrival, b.arrival)
    if (byArrival !== 0) return byArrival < 0 ? a : b
    return a.claimId <= b.claimId ? a : b
  })
  return { publisherId: chosen.publisherId, level: chosen.level, observationVersionId: chosen.arrival.observationVersionId }
}

// ---- publisher-name normalization + selection (spec §3.6) -------------------

// Versioned: NFC; strip C0/C1 and explicit bidi override/isolation controls; trim
// and collapse Unicode whitespace; cap 200 code points; empty is invalid. Other
// format characters are retained (do not damage emoji). Web HTML-escapes the result.
const BIDI = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/gu
const C0C1 = /[\u0000-\u001F\u007F-\u009F]/gu
export function normalizePublisherName(raw: string | null): string | null {
  if (raw == null) return null
  let s = raw.normalize('NFC').replace(C0C1, '').replace(BIDI, '')
  s = s.replace(/\s+/gu, ' ').trim()
  if (s === '') return null
  const cp = [...s]
  return cp.length > 200 ? cp.slice(0, 200).join('') : s
}

export interface NameCandidate {
  level: EvidenceLevel
  arrival: FirstArrival
  sourceId: string
  claimId: string
  name: string
}

export function selectPublisherName(candidates: NameCandidate[]): string | null {
  const level = strongestEligibleLevel(candidates.map((c) => c.level))
  if (level === null) return null
  // The asserting SOURCE: strongest level, first valid arrival tuple, source id (spec §3.6).
  const atLevel = candidates.filter((c) => c.level === level)
  const { sourceId } = atLevel.reduce((a, b) => {
    const cmp = compareFirstArrival(a.arrival, b.arrival)
    if (cmp !== 0) return cmp < 0 ? a : b
    return a.sourceId <= b.sourceId ? a : b
  })
  // Within the selected source, the latest valid full arrival tuple supplies the name.
  return atLevel.filter((c) => c.sourceId === sourceId).reduce((a, b) => {
    const cmp = compareFirstArrival(a.arrival, b.arrival)
    if (cmp !== 0) return cmp > 0 ? a : b
    return a.claimId >= b.claimId ? a : b
  }).name
}

// ---- presentation chain (spec §4.4) -----------------------------------------

export interface PresentationMaterial {
  title: string | null
  content: string | null
  contentMarkdown: string | null
  permalink: string | null
  sourceLink: string | null
  enclosures: EnclosureDto[]
  inReplyTo: string | null
  event?: EventDto | null
}

// Canonical presentation fingerprint: ONLY ordinary rendering material. Excludes
// attribution, ancestry ids, publication/update claims, parser diagnostics, and
// acquisition metadata (spec §4.4).
export function presentationFingerprint(m: PresentationMaterial): string {
  const material = {
    title: m.title,
    content: m.content,
    contentMarkdown: m.contentMarkdown,
    permalink: m.permalink,
    sourceLink: m.sourceLink,
    inReplyTo: m.inReplyTo,
    enclosures: m.enclosures.map((e) => [e.url, e.mimeType, e.title, e.sizeBytes, e.durationSeconds]),
    ...(m.event && { event: m.event }), // only where there is one, or every post would look edited
  }
  return createHash('sha256').update(JSON.stringify(material)).digest('hex')
}

export interface WatermarkState {
  sequence: number // the current top presentation sequence, -1 before any baseline
  explicitWatermark: string | null
  topFingerprint: string | null
}

export interface PresentationInput {
  materialFingerprint: string
  explicitUpdate: string | null // pre-validated: a normalized UTC instant <= arrival, else null
  arrivalAt: string
}

export type PresentationDecision = {
  entry?: { sequence: number; effectiveUpdatedAt: string | null; provenance: 'explicit' | 'arrival' | null }
  conflict?: 'rollback'
  watermark: string | null
}

// Decide the delivery's single current presentation entry (spec §4.4, phase B:
// one entry per delivery — always sequence 0, overwritten in place rather than
// appended).
export function nextPresentationEntry(state: WatermarkState, input: PresentationInput): PresentationDecision {
  // baseline: sequence zero.
  if (state.sequence < 0) {
    if (input.explicitUpdate) {
      return { entry: { sequence: 0, effectiveUpdatedAt: input.explicitUpdate, provenance: 'explicit' }, watermark: input.explicitUpdate }
    }
    return { entry: { sequence: 0, effectiveUpdatedAt: null, provenance: null }, watermark: null }
  }
  // unchanged presentation material creates no entry or watermark change.
  if (input.materialFingerprint === state.topFingerprint) return { watermark: state.explicitWatermark }
  // changed material with a valid explicit ts strictly above the watermark: accept.
  if (input.explicitUpdate) {
    if (state.explicitWatermark === null || input.explicitUpdate > state.explicitWatermark) {
      return { entry: { sequence: 0, effectiveUpdatedAt: input.explicitUpdate, provenance: 'explicit' }, watermark: input.explicitUpdate }
    }
    // older-or-equal explicit ts is rollback evidence, not accepted.
    return { conflict: 'rollback', watermark: state.explicitWatermark }
  }
  // changed material with absent/malformed/future ts: accept at arrival, leaving the watermark.
  return { entry: { sequence: 0, effectiveUpdatedAt: input.arrivalAt, provenance: 'arrival' }, watermark: state.explicitWatermark }
}

// ---- shared UTC normalization (spec §3.3) -----------------------------------

export function normalizeUtc(s: string | null): string | null {
  if (s == null || s === '') return null
  const t = Date.parse(s)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

// =============================================================================
// Read-time ordinary projection (spec §3.1-3.6, §4.3, §4.5) — Task 8
// =============================================================================
// The central projector. Every ordinary read, feed, history, and thread derives
// effective delivery/author/support/classification from the CURRENT snapshot
// (spec §3.1); the stored selected_delivery_id/selected_publisher_id are passed
// to the pure comparators only as `current` hints — a stale hint can never change
// the result. These functions take a ReadTx; the store's snapshot seam binds them.
//
// The candidate gathering (eligibleDeliveries, eligibleAuthorClaims) is shared with
// reconcile.ts's applySelectionHints, which writes those hints.

export function evidenceLevelFor(mode: string): EvidenceLevel {
  return mode === 'aggregate' ? 'aggregate_assertion' : 'bound_single_publisher'
}

// Gate for a reply ref, wherever it came from. Applied at BOTH ends: here, so
// the DTO (and the JSON API) is clean, and again in domain/feed.ts
// itemContentFields, which is the choke point every RSS render path shares —
// including the WebSub fat-ping bodies, which never touch the projector at all.
// The function is a pure predicate returning its input verbatim, so double-gating
// is idempotent. The value is
// attacker-controlled either way: the fallback is the origin's raw claim, and
// parentReplyRef's own answer for a REMOTE parent is that parent's `<guid>` off a
// remote feed. An earlier version gated only the fallback, which left the common
// path (a local user replying to a remote post) emitting whatever the origin put
// in its guid.
//
// Validates and passes through VERBATIM — it must not normalise, because this
// string exists to byte-match the parent's advertised <guid>; rewriting it is the
// #replyDoesntPointBack defect by another route.
//
// Measured against Node's URL parser, not assumed:
//   http(s)                  -> safeUrl decides (rejects embedded credentials)
//   tag: urn: yt: guid: …    -> inert opaque id families, kept. A two-scheme
//     ALLOW-list silently dropped `yt:video:…` (YouTube Atom <id>) and friends,
//     re-creating the very regression this exists to prevent, so it is a
//     DENY-list of the script-capable schemes instead.
//   the DANGEROUS_REF_SCHEMES set          -> rejected; a consuming reader may
//     linkify this ref. Case is normalised by the parser. (The set is the list —
//     do not re-enumerate it here, it drifted once already.)
//   //evil.com  /\evil.com  \\evil.com     -> rejected. A `startsWith('//')` test
//     is NOT enough: WHATWG treats `\` as `/` for special schemes, so both
//     backslash spellings resolve to an external host in any conformant resolver.
//     Detected by resolving against a sentinel base and comparing the host — EXCEPT
//     the shapes that throw instead (`//evil.com /x`, `//evil.com%2f..`), which the
//     fail-closed catch below is what actually stops.
//   KNOWN ACCEPTED LOSS: `at://did:plc:…` (AT Protocol) throws both standalone and
//     relatively, so fail-closed drops it. Every other generator family probed
//     survives (WordPress, Blogger tag:, Atom urn:uuid:, yt:, Mastodon, podcast
//     plaintext guids, IDN, fragments, IPv6, 4 KB URLs).
// Length: inReplyTo is inside canonicalMaterialFor, so acquisition's 1 MiB
// maxItemEvidenceBytes gate bounds it — generous, but bounded.
// Deny-list, not an allow-list: an allow-list silently dropped whole guid families
// (yt:, guid:, reddit:). intent:/ms-msdt:/search-ms:/smb: fire on ShellExecute in
// native and Electron readers (the Follina / UNC-credential-leak class).
const DANGEROUS_REF_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'view-source:', 'filesystem:', 'jar:', 'intent:', 'ms-msdt:', 'search-ms:', 'smb:'])
const REF_BASE_HOST = 'ref.invalid'
export function safeReplyRef(raw: string | null | undefined): string | null {
  if (!raw) return null
  // Reject anything outside XML 1.0's Char production, quoted exactly because an
  // earlier paraphrase of it ("only #x9/#xA/#xD and #x20+") was WRONG and the guard
  // implemented the paraphrase, missing U+FFFE/U+FFFF:
  //   Char ::= #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]
  // So interior C0 AND U+FFFE/U+FFFF are illegal; U+FDD0..U+FDEF are noncharacters
  // but ARE legal Chars and are deliberately kept (verified against expat). Lone
  // surrogates need no clause — SQLite coerces them to U+FFFD on round-trip.
  // feedsmith emits these raw, so one poisoned remote guid makes our OWN public feed
  // not-well-formed for every conformant reader — and via parentReplyRef it is stored
  // into a local reply, reaching that author's feed, the instance firehose, and every
  // signed WebSub body. This guard bounds the REF only; remote title/content/markdown
  // are still re-emitted unsanitised (separate, pre-existing).
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(raw)) return null
  let parsed: URL | null = null
  try { parsed = new URL(raw) } catch { parsed = null }
  if (parsed) {
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return safeUrl(raw) === null ? null : raw
    return DANGEROUS_REF_SCHEMES.has(parsed.protocol) ? null : raw
  }
  // No scheme: an opaque id, unless it resolves to a DIFFERENT host — i.e. it is
  // protocol-relative and would navigate off-site.
  // FAIL CLOSED. A throw is the UNCERTAIN case, not the safe one: `//evil.com /x`
  // and `//evil.com%2f..` both throw here, and a consumer that strips whitespace
  // before resolving navigates off-site. A ref that parses neither standalone nor
  // relatively is not a usable reference.
  try { if (new URL(raw, `https://${REF_BASE_HOST}/`).host !== REF_BASE_HOST) return null } catch { return null }
  return raw
}

// http(s) only, no credentials (spec §3.4 URL bounds). Web escapes. The # stays: scripting.com
// has one page a day, and each note is a # on it. Addresses are compared without it.
function safeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (u.username || u.password) return null
    return u.toString()
  } catch { return null }
}

function hostnameOf(raw: string | null): string | null {
  const s = safeUrl(raw)
  if (!s) return null
  try { return new URL(s).hostname } catch { return null }
}

interface ItemRow {
  id: string; origin: 'local' | 'remote'; timeline_sort_at: string
  parent_state: LogicalItemDto['parentResolutionState']; parent_logical_item_id: string | null
  selected_delivery_id: string | null; selected_publisher_id: string | null
  hidden_at: string | null; structural_tombstone: number
}

// THE ONE item-level ordinary-visibility gate (spec §1.3). Hidden moderation
// (Task 2) and structural tombstones (Task 6 — inert until then, always 0) join
// here and NOWHERE else: every surface — river, single-item, thread, publisher,
// feeds, SSE — composes projectItem/projectTimeline, so a hidden/tombstoned item
// vanishes from all of them with no per-surface copy. The SQL fragment (item-visible.ts,
// on the `li` alias) gates the timeline WHERE before ORDER/LIMIT so a hidden row never
// shorts a page; the JS twin gates projectItem. They must stay in lockstep.
function ordinaryItemVisible(row: { hidden_at: string | null; structural_tombstone: number }): boolean {
  return row.hidden_at == null && row.structural_tombstone === 0
}
const ITEM_COLUMNS = `id, origin, timeline_sort_at, parent_state, parent_logical_item_id, selected_delivery_id, selected_publisher_id, hidden_at, structural_tombstone`
interface PostRow {
  id: string; author_id: string; title: string | null; content: string; content_markdown: string | null
  url: string | null; published_at: string; edited_at: string | null
  in_reply_to: string | null; in_reply_to_post_id: string | null; thread_root_id: string | null
}

// The delivery's earliest ordinary-eligible version tuple: earliest by the durable
// first-arrival tuple among versions whose job is reconciled/conflicted (or
// currentVersionId, the one reconciliation is working on). One statement for all
// deliveries of an item: each holds memory until the event loop turns, which a drain does
// not allow, and a podcast can bring hundreds of deliveries under one link.
function earliestEligibleVersion(tx: ReadTx, currentVersionId?: string): (deliveryId: string) => FirstArrival | null {
  const versions = keptQuery(tx,
    `SELECT r.acquisition_committed_at AS committed_at, v.run_id, v.wire_ordinal, v.id AS vid, j.status
     FROM observation_versions_v2 v
     JOIN acquisition_runs_v2 r ON r.id = v.run_id
     JOIN reconciliation_jobs_v2 j ON j.observation_version_id = v.id AND j.kind = 'observation'
     WHERE v.delivery_id = ?`,
  )
  return (deliveryId) => {
    const rows = versions.all(deliveryId) as { committed_at: string; run_id: string; wire_ordinal: number; vid: string; status: string }[]
    const eligible = rows
      .filter((r) => r.status === 'reconciled' || r.status === 'conflicted' || r.vid === currentVersionId)
      .map((r): FirstArrival => ({ acquisitionCommittedAt: r.committed_at, runId: r.run_id, wireOrdinal: r.wire_ordinal, observationVersionId: r.vid }))
    if (eligible.length === 0) return null
    return eligible.reduce((a, b) => (compareFirstArrival(a, b) <= 0 ? a : b))
  }
}

interface EligibleDelivery extends DeliveryCandidate { sourceId: string }

// Ordinary-eligible deliveries of a remote item: identity keys kind='delivery'
// whose source is currently allowed and has a reconciled/conflicted version.
export function eligibleDeliveries(tx: ReadTx, itemId: string, currentVersionId?: string): EligibleDelivery[] {
  const keys = keptQuery(tx, `SELECT key FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND logical_item_id = ?`).all(itemId) as { key: string }[]
  const out: EligibleDelivery[] = []
  const metaOf = keptQuery(tx, `SELECT d.source_id, s.attribution_mode, s.governance FROM deliveries_v2 d JOIN remote_sources_v2 s ON s.id = d.source_id WHERE d.id = ?`)
  const earliestOf = earliestEligibleVersion(tx, currentVersionId)
  for (const { key: deliveryId } of keys) {
    const meta = metaOf.get(deliveryId) as { source_id: string; attribution_mode: string; governance: string } | undefined
    if (!meta || meta.governance !== 'allowed') continue
    const arrival = earliestOf(deliveryId)
    if (!arrival) continue
    out.push({ deliveryId, level: evidenceLevelFor(meta.attribution_mode), arrival, sourceId: meta.source_id })
  }
  return out
}

// The effective display delivery of a remote item, re-derived (never the raw hint).
function selectedDeliveryFor(tx: ReadTx, item: Pick<ItemRow, 'id' | 'selected_delivery_id'>): EligibleDelivery | null {
  const cands = eligibleDeliveries(tx, item.id)
  const chosen = selectDisplayDelivery(cands, item.selected_delivery_id)
  return cands.find((d) => d.deliveryId === chosen) ?? null
}

export function eligibleAuthorClaims(tx: ReadTx, itemId: string, currentVersionId?: string): AuthorCandidate[] {
  const rows = tx.prepare(
    `SELECT c.id AS claim_id, c.publisher_id, c.evidence_level,
            r.acquisition_committed_at AS committed_at, v.run_id, v.wire_ordinal, v.id AS vid, s.governance, j.status
     FROM publisher_claims_v2 c
     JOIN observation_versions_v2 v ON v.id = c.observation_version_id
     JOIN acquisition_runs_v2 r ON r.id = v.run_id
     JOIN reconciliation_jobs_v2 j ON j.observation_version_id = v.id AND j.kind = 'observation'
     JOIN remote_sources_v2 s ON s.id = c.source_id
     WHERE c.logical_item_id = ?`,
  ).all(itemId) as { claim_id: string; publisher_id: string; evidence_level: EvidenceLevel; committed_at: string; run_id: string; wire_ordinal: number; vid: string; governance: string; status: string }[]
  return rows
    .filter((a) => a.governance === 'allowed' && (a.status === 'reconciled' || a.status === 'conflicted' || a.vid === currentVersionId))
    .map((a) => ({ claimId: a.claim_id, publisherId: a.publisher_id, level: a.evidence_level, arrival: { acquisitionCommittedAt: a.committed_at, runId: a.run_id, wireOrdinal: a.wire_ordinal, observationVersionId: a.vid } }))
}

// The effective public name of a publisher (spec §3.6): reconciled names from
// currently-allowed sources only.
function publisherName(tx: ReadTx, publisherId: string): string | null {
  const rows = tx.prepare(
    `SELECT n.id AS claim_id, n.evidence_level, n.source_id, n.normalized_name,
            r.acquisition_committed_at AS committed_at, v.run_id, v.wire_ordinal, v.id AS vid, s.governance
     FROM publisher_names_v2 n
     JOIN observation_versions_v2 v ON v.id = n.observation_version_id
     JOIN acquisition_runs_v2 r ON r.id = v.run_id
     JOIN remote_sources_v2 s ON s.id = n.source_id
     WHERE n.publisher_id = ?`,
  ).all(publisherId) as { claim_id: string; evidence_level: EvidenceLevel; source_id: string; normalized_name: string | null; committed_at: string; run_id: string; wire_ordinal: number; vid: string; governance: string }[]
  const cands: NameCandidate[] = rows
    .filter((r) => r.governance === 'allowed' && r.normalized_name != null && r.normalized_name !== '')
    .map((r) => ({ level: r.evidence_level, arrival: { acquisitionCommittedAt: r.committed_at, runId: r.run_id, wireOrdinal: r.wire_ordinal, observationVersionId: r.vid }, sourceId: r.source_id, claimId: r.claim_id, name: r.normalized_name as string }))
  return selectPublisherName(cands)
}

function remoteVisible(tx: ReadTx, itemId: string): boolean {
  return eligibleDeliveries(tx, itemId).length > 0
}

// Whether a node is ordinary-visible (spec §3.4: retained unavailable evidence and
// placeholders never count). Two uses, one answer: what replyCounts counts, and
// what a LOCAL reply may target (exported as the reply-target gate).
export function itemOrdinaryVisible(tx: ReadTx, id: string): boolean {
  const post = keptQuery(tx, `SELECT 1 FROM posts WHERE id = ? AND source = 'local'`).get(id)
  if (post) return true
  const li = keptQuery(tx, `SELECT origin, hidden_at, structural_tombstone FROM logical_items_v2 WHERE id = ?`).get(id) as { origin: string; hidden_at: string | null; structural_tombstone: number } | undefined
  if (!li || li.origin !== 'remote' || !ordinaryItemVisible(li)) return false
  return remoteVisible(tx, id)
}

// Direct resolved children of a logical item. The logical edge covers remote items
// AND deleted local posts (no posts row left, but replies may hang below them);
// posts covers a local reply not materialized yet. May repeat an id: replyCounts
// dedupes.
function childIds(tx: ReadTx, id: string): string[] {
  const local = (keptQuery(tx, `SELECT id FROM posts WHERE source = 'local' AND in_reply_to_post_id = ?`).all(id) as { id: string }[]).map((r) => r.id)
  const logical = (keptQuery(tx, `SELECT id FROM logical_items_v2 WHERE parent_state = 'resolved' AND parent_logical_item_id = @id AND ${childIsNew(tx)}`).all({ id }) as { id: string }[]).map((r) => r.id)
  return [...local, ...logical]
}

const COUNT_NODE_BOUND = 5000
// ponytail: per-item O(subtree) BFS for reply counts — bounded at 5000 nodes. A
// materialized denormalized count is the upgrade path if a hot conversation slows.
function replyCounts(tx: ReadTx, id: string): { direct: number; conversation: number } {
  let direct = 0
  let conversation = 0
  const seen = new Set<string>([id])
  let level = childIds(tx, id)
  let depth = 0
  while (level.length && seen.size < COUNT_NODE_BOUND) {
    const next: string[] = []
    for (const cid of level) {
      if (seen.has(cid)) continue
      seen.add(cid)
      // Always descend: an invisible node (tombstoned, admin-hidden, or from a
      // non-allowed source) must not remove its visible descendants from the
      // count — the thread page renders them, so the card must count them.
      for (const gc of childIds(tx, cid)) next.push(gc)
      if (!itemOrdinaryVisible(tx, cid)) continue
      if (depth === 0) direct++
      conversation++
    }
    level = next
    depth++
  }
  return { direct, conversation }
}

export function remoteThreadRoot(tx: ReadTx, parentId: string): string {
  const q = keptQuery(tx, `SELECT parent_state, parent_logical_item_id FROM logical_items_v2 WHERE id = ?`)
  let root = parentId
  let cur: string | null = parentId
  for (let i = 0; i < 1000 && cur; i++) {
    const row = q.get(cur) as { parent_state: string; parent_logical_item_id: string | null } | undefined
    root = cur
    if (!row || row.parent_state !== 'resolved' || !row.parent_logical_item_id) break
    cur = row.parent_logical_item_id
  }
  return root
}

function personalLocal(tx: ReadTx, authorId: string, account: string | null): boolean {
  if (!account) return false
  if (authorId === account) return true
  return tx.prepare(`SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = ?`).get(account, authorId) !== undefined
}

function personalRemote(tx: ReadTx, itemId: string, account: string | null): boolean {
  if (!account) return false
  return tx.prepare(
    `SELECT 1 FROM logical_identity_keys_v2 ik
       JOIN deliveries_v2 d ON d.id = ik.key
       JOIN remote_sources_v2 s ON s.id = d.source_id
       JOIN source_subscriptions_v2 sub ON sub.source_id = s.id
     WHERE ik.kind = 'delivery' AND ik.logical_item_id = ? AND s.governance = 'allowed'
       AND sub.owner_id = ? AND sub.state = 'active' LIMIT 1`,
  ).get(itemId, account) !== undefined
}

function federatedRemote(tx: ReadTx, itemId: string): boolean {
  return tx.prepare(
    `SELECT 1 FROM logical_identity_keys_v2 ik
       JOIN deliveries_v2 d ON d.id = ik.key
       JOIN remote_sources_v2 s ON s.id = d.source_id
       JOIN federation_relationships_v2 f ON f.source_id = s.id
     WHERE ik.kind = 'delivery' AND ik.logical_item_id = ? AND s.governance = 'allowed'
       AND f.status = 'approved' LIMIT 1`,
  ).get(itemId) !== undefined
}

interface RemoteMaterial {
  title: string | null; content: string | null; link: string | null; inReplyTo: string | null
}
function materialOf(tx: ReadTx, versionId: string): { material: RemoteMaterial; normalized: { keyKind: string; key: string; permalink: string | null; enclosures: EnclosureDto[]; inReplyTo: string | null; contentMarkdown?: string | null; originFeedUrl?: string | null; replyContextAuthor?: string | null; replyContextSnippet?: string | null; event?: EventDto | null } } | null {
  const v = tx.prepare(`SELECT canonical_material, normalized_json FROM observation_versions_v2 WHERE id = ?`).get(versionId) as { canonical_material: Buffer; normalized_json: string } | undefined
  if (!v) return null
  const material = JSON.parse(v.canonical_material.toString('utf8')) as RemoteMaterial
  const normalized = JSON.parse(v.normalized_json) as { keyKind: string; key: string; permalink: string | null; enclosures: EnclosureDto[]; inReplyTo: string | null; contentMarkdown?: string | null; originFeedUrl?: string | null; replyContextAuthor?: string | null; replyContextSnippet?: string | null; event?: EventDto | null }
  return { material, normalized }
}

// The delivery key alone, without materialOf's JSON.parse of canonical_material
// (title + full HTML content) — remoteOriginGuid needs only normalized.key, and
// runs once per resolved remote reply projected (a 50-item firehose page pays
// whatever this costs 50×).
function normalizedKeyOf(tx: ReadTx, versionId: string): string | null {
  const v = tx.prepare(`SELECT normalized_json FROM observation_versions_v2 WHERE id = ?`).get(versionId) as { normalized_json: string } | undefined
  if (!v) return null
  return (JSON.parse(v.normalized_json) as { key: string }).key
}

// The presentation entry an item is CURRENTLY emitted from: its ordinary-eligible
// display delivery, then that delivery's latest entry. ONE definition, shared by
// projectRemote (which goes on to read the full material) and remoteOriginGuid
// (which needs only the delivery key) — if those two ever disagreed about which
// entry is "current", a reply would point at a guid its parent no longer emits,
// which is the #replyDoesntPointBack defect. Sharing it makes that unrepresentable
// rather than a hand-maintained invariant.
type PresentationRow = { observation_version_id: string; effective_updated_at: string | null; provenance: 'explicit' | 'arrival' | null }
function currentPresentation(tx: ReadTx, item: Pick<ItemRow, 'id' | 'selected_delivery_id'>): { delivery: EligibleDelivery; entry: PresentationRow } | null {
  const delivery = selectedDeliveryFor(tx, item)
  if (!delivery) return null // no ordinary-eligible delivery ⇒ the item is not emitted at all
  const entry = tx.prepare(`SELECT observation_version_id, effective_updated_at, provenance FROM presentation_entries_v2 WHERE delivery_id = ? ORDER BY sequence DESC LIMIT 1`).get(delivery.deliveryId) as PresentationRow | undefined
  return entry ? { delivery, entry } : null
}

// The guid an item's outbound feed advertises — projectRemote's `originGuid`,
// re-derived by the SAME path (selected delivery → its latest presentation entry →
// that version's normalized.key), because "what we emit" is the only definition a
// peer's string compare can agree with.
function remoteOriginGuid(tx: ReadTx, itemId: string): string | null {
  const row = tx.prepare(`SELECT id, selected_delivery_id FROM logical_items_v2 WHERE id = ? AND origin = 'remote'`).get(itemId) as Pick<ItemRow, 'id' | 'selected_delivery_id'> | undefined
  if (!row) return null
  const cur = currentPresentation(tx, row)
  if (!cur) return null
  return normalizedKeyOf(tx, cur.entry.observation_version_id)
}

// The parent's on-the-wire reply reference (v1 parity, service.ts): the string the
// outbound feed emits as <source:inReplyTo>, which a peer instance string-matches to
// the parent's own <guid>. It MUST equal what the parent's feed advertises as its
// guid: a LOCAL parent's guid is its absolute permalink (`url`) or, url-less, its own
// id (localGuid, domain/feed.ts, emits guid = dto.id in the null-permalink fallback —
// NOT the opaque posts.guid column); a REMOTE parent advertises `remoteOriginGuid`.
//
// Lives HERE, not in roots.ts (a dependency leaf that must not import this module),
// because the remote branch is only correct while it re-derives the very value
// projectRemote emits: an ordinary RSS parent bearing a <guid> AND a distinct <link>
// claims BOTH a `permalink` and an `opaque:publisher:<id>` identity key, so picking
// a key by precedence emitted the permalink at a parent advertising the guid
// (valid.rss.chat's replyDoesntPointBack).
export function parentReplyRef(tx: ReadTx, parentId: string): string | null {
  const local = tx.prepare(`SELECT url FROM posts WHERE id = ? AND source = 'local'`).get(parentId) as { url: string | null } | undefined
  if (local) return local.url ?? parentId
  const emitted = remoteOriginGuid(tx, parentId)
  if (emitted) return emitted
  // No ordinary-eligible delivery left (governance revoked after a local reply
  // resolved onto it, retained evidence): the parent is no longer emitted here, but
  // an already-threaded reply must still point at what its ORIGIN advertised. Fall
  // back to the claimed identity keys in acquisition's own delivery-key priority —
  // opaque <guid> first, permalink only when the item had no <guid> (acquisition.ts
  // §delivery key priority) — never the reverse, which is the bug above.
  //
  // opaque keys are publisher-scoped, so an item relayed by two sources can leave
  // two rows with two different values here — an unordered `LIMIT 1` picks whichever
  // SQLite happens to return, which isn't guaranteed stable. ORDER BY rowid pins it
  // to insertion order instead. Preferring the row whose kind matches
  // logical_items_v2.selected_publisher_id was considered, but that column is
  // recomputed from the SAME governance-eligible claims as the delivery selection
  // above (reconcile.ts applySelectionHints) — the one case that reaches this rung
  // (governance revoked) is exactly the case where selected_publisher_id has
  // already gone null too, so it wouldn't disambiguate the case that matters.
  const o = tx.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE kind LIKE 'opaque:%' AND logical_item_id = ? ORDER BY rowid LIMIT 1`).get(parentId) as { key: string } | undefined
  if (o) return o.key
  const k = tx.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE kind LIKE 'permalink%' AND logical_item_id = ? LIMIT 1`).get(parentId) as { key: string } | undefined
  return k ? k.key : null
}

// The permalink an item is shown with; without a presentation (its source was blocked) the
// one it had, so that the address of a reply to it stays the same.
export function permalinkOf(tx: ReadTx, id: string): string | null {
  const local = tx.prepare(`SELECT url FROM posts WHERE id = ? AND source = 'local'`).get(id) as { url: string | null } | undefined
  if (local) return safeUrl(local.url)
  const row = tx.prepare(`SELECT id, selected_delivery_id FROM logical_items_v2 WHERE id = ? AND origin = 'remote'`).get(id) as Pick<ItemRow, 'id' | 'selected_delivery_id'> | undefined
  if (!row) return null
  const cur = currentPresentation(tx, row)
  const mat = cur && materialOf(tx, cur.entry.observation_version_id)
  if (mat) return shownPermalink(mat)
  return safeUrl(tx.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE kind LIKE 'permalink%' AND logical_item_id = ? ORDER BY instr(key, '#') = 0, rowid LIMIT 1`).pluck().get(id) as string | undefined)
}
// normalized.permalink has no #, the feed's own link has.
const shownPermalink = ({ material: { link }, normalized: { permalink } }: NonNullable<ReturnType<typeof materialOf>>): string | null =>
  safeUrl(permalink !== null && normalizePermalink(link) !== permalink ? permalink : link)

const sameAsOf = (tx: ReadTx, permalink: string | null): { sameAs?: string } => {
  const id = permalink && keptQuery(tx, `SELECT ${madeHere('@url')}`).pluck().get({ url: permalink }) as string | null
  return id ? { sameAs: id } : {}
}

// LogicalItemDto.replyAddress of a local post.
function replyAddressOf(tx: ReadTx, post: PostRow): string | null {
  const stored = safeUrl(post.in_reply_to)
  if (!post.in_reply_to_post_id) return stored
  const local = tx.prepare(`SELECT url FROM posts WHERE id = ? AND source = 'local'`).get(post.in_reply_to_post_id) as { url: string | null } | undefined
  if (local) return stored ?? safeUrl(local.url) // another address than the parent's: it answers a response
  return permalinkOf(tx, post.in_reply_to_post_id) ?? stored
}

// Without the pictures that the text shows already. Anything else stays, also when the text links to it.
function notShownIn(text: string | null, encs: EnclosureDto[]): EnclosureDto[] {
  if (!text || !encs.some((e) => kindOf(e.mimeType, e.url) === 'image')) return encs
  const shown = new Set([...picturesIn(text).keys()].map((src) => safeUrl(src)))
  return encs.filter((e) => kindOf(e.mimeType, e.url) !== 'image' || !shown.has(e.url))
}

function projectEnclosures(encs: EnclosureDto[] | undefined): EnclosureDto[] {
  return (encs ?? [])
    .filter((e) => safeUrl(e.url) != null)
    .slice(0, 32)
    .map((e) => ({ url: safeUrl(e.url) as string, mimeType: e.mimeType ?? null, title: e.title ?? null, sizeBytes: e.sizeBytes ?? null, durationSeconds: e.durationSeconds ?? null }))
}

// Build the selectedAuthor DTO for a remote item's chosen publisher (or a
// source-scoped fallback when no eligible author claim supports it).
// originFeed: what the post names as its author's own feed.
function remoteAuthor(tx: ReadTx, item: ItemRow, display: EligibleDelivery, originFeed: string | null): SelectedAuthor {
  const claim = selectAuthor(eligibleAuthorClaims(tx, item.id), item.selected_publisher_id)
  if (!claim) {
    const src = tx.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).get(display.sourceId) as { canonical_url: string } | undefined
    return { kind: 'remote_publisher', id: display.sourceId, displayName: hostnameOf(src?.canonical_url ?? null) ?? 'Remote publisher', canonicalFeedUrl: null, profileAvailable: false, attributionLevel: 'source_scoped_fallback', person: null, logo: null }
  }
  const pub = tx.prepare(`SELECT canonical_feed_url, identity_level FROM remote_publishers_v2 WHERE id = ?`).get(claim.publisherId) as Publisher | undefined
  const url = safeUrl(pub?.canonical_feed_url ?? null)
  const navigable = pub?.identity_level === 'feed_anchored' && url != null
  // The byline is the ITEM'S OWN assertion first (v1's <source> byline rule):
  // on an aggregate every item claims the same shared publisher, so the
  // publisher-level name is some OTHER item's author (or nothing). Only when
  // this item's claims assert no name does the publisher-level name — and
  // then the hostname — speak for it.
  const displayName = itemAssertedName(tx, item.id, claim.observationVersionId) ?? publisherName(tx, claim.publisherId) ?? hostnameOf(pub?.canonical_feed_url ?? null) ?? 'Remote publisher'
  return {
    kind: 'remote_publisher',
    id: claim.publisherId,
    displayName,
    canonicalFeedUrl: navigable ? url : null,
    profileAvailable: navigable,
    attributionLevel: claim.level,
    ...whoIs(tx, pub, originFeed, displayName),
  }
}

// The name evidence written by THIS item's claims: the selected claim's own
// observation first, then the strongest-level assertion among the item's other
// eligible claims (covers a nameless just-minted verified publisher whose item
// still carries the aggregate's <source> assertion).
function itemAssertedName(tx: ReadTx, itemId: string, selectedVersionId: string): string | null {
  const rows = tx.prepare(
    `SELECT n.normalized_name, n.evidence_level, c.observation_version_id FROM publisher_names_v2 n
     JOIN publisher_claims_v2 c ON c.observation_version_id = n.observation_version_id AND c.publisher_id = n.publisher_id
     JOIN remote_sources_v2 s ON s.id = n.source_id
     WHERE c.logical_item_id = ? AND n.normalized_name IS NOT NULL AND s.governance = 'allowed'`,
  ).all(itemId) as { normalized_name: string; evidence_level: EvidenceLevel; observation_version_id: string }[]
  if (rows.length === 0) return null
  const own = rows.find((r) => r.observation_version_id === selectedVersionId)
  if (own) return own.normalized_name
  return rows.reduce((a, b) => (LEVEL_RANK[a.evidence_level] <= LEVEL_RANK[b.evidence_level] ? a : b)).normalized_name
}

function pageCardOf(tx: ReadTx, postId: string, mayShow: (url: string) => boolean): PageCardDto | null {
  const card = tx.prepare(`SELECT c.id, c.asked, c.url FROM post_page_cards p JOIN page_cards c ON c.id = p.card_id WHERE p.post_id = ?`).get(postId) as { id: string; asked: string; url: string } | undefined
  return card && mayShow(card.asked) && mayShow(card.url) ? cardDto(tx, card.id) : null
}

// Absolute on a site with a public address, as the post's own; else a path on this site.
const pictureUrl = (id: string, postUrl: string | null): string => {
  const path = `/pictures/${id}.jpg`
  return URL.parse(path, postUrl ?? undefined)?.href ?? path
}

// ---- what a post is about ---------------------------------------------------------------

// The post here that an address means, as a visitor may see it. gone: RSC has one but may not show
// it, or it is an address of this site that shows nothing. Never the post `self` itself.
// ponytail: found by the address on its own site, as itemsAt. A blog whose feed is on another host is not found.
export function postAt(tx: ReadTx, url: string, self: string, publicUrl: string | null): { id: string | null; gone: boolean } {
  const here = publicUrl !== null && siteOf(url) === siteOf(publicUrl) ? /^\/post\/([^/]+)\/?$/.exec(new URL(url).pathname)?.[1] : undefined
  if (here === self) return { id: null, gone: false }
  // With its # first, for a part of a page.
  const part = url.includes('#') ? itemsAt(tx, url) : []
  const ids = here !== undefined ? [here] : (part.length ? part : itemsAt(tx, webUrl(url)?.href ?? url)).filter((id) => id !== self)
  const id = ids.find((i) => itemOrdinaryVisible(tx, i)) ?? null
  return { id, gone: id === null && ids.length > 0 }
}

// The address a like, repost, bookmark or quote of this post is about: its own, or that of the page
// a bare one is about. Null: nobody may see it, or it has none. post: the post here with that address.
export function aboutOf(tx: ReadTx, id: string, publicUrl: string | null): { url: string; post: string | null } | null {
  if (!itemOrdinaryVisible(tx, id)) return null
  const act = storedAct(tx, id)
  const url = act && isBare(act) ? act.about : permalinkOf(tx, id)
  if (!webUrl(url)) return null
  const at = postAt(tx, url!, '', publicUrl)
  return at.gone ? null : { url: url!, post: at.id }
}

// The small card of a post, inside another one. Without its own act, or this could go on for ever.
export function sketch(tx: ReadTx, id: string, publicUrl: string | null): NonNullable<ActDto['item']> | null {
  const found = sketched(tx, id, publicUrl)
  return found && found.item
}

function sketched(tx: ReadTx, id: string, publicUrl: string | null): { item: NonNullable<ActDto['item']>; by: SelectedAuthor; page: StartDto | null; address: string | null } | null {
  const brief = (author: SelectedAuthor, person: boolean, title: string | null, html: string, picture: string | null, event: EventDto | null = null) => ({
    id, author: (author.kind === 'local' ? null : author.person?.name) ?? author.displayName, person,
    title: title && !titleRepeats(title, html) ? short(title, 200) : null, text: sketch.short(plaintext(html)), picture, event,
  })
  const post = keptQuery(tx, `SELECT p.title, p.content, p.content_markdown AS contentMarkdown, p.author_id AS authorId, p.url, p.in_reply_to AS answers, p.in_reply_to_post_id AS parent, u.handle, u.display_name AS name, (SELECT f.picture_version FROM profiles f WHERE f.user_id = u.id) AS avatar
    FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ? AND p.source = 'local'`)
    .get(id) as { title: string | null; content: string; contentMarkdown: string | null; authorId: string; url: string | null; answers: string | null; parent: string | null; handle: string; name: string; avatar: string | null } | undefined
  if (post) {
    const [picture] = picturesOf(tx, id)
    const by: SelectedAuthor = { kind: 'local', id: post.authorId, handle: post.handle, displayName: post.name, avatar: post.avatar }
    const to = post.parent === null ? safeUrl(post.answers) : null, card = to && pageCardOf(tx, id, notGone(tx, id, publicUrl))
    return {
      item: brief(by, true, post.title, renderPostHtml({ ...post, source: 'local' }), picture ? pictureUrl(picture.id, null) : null, ownEvent(tx, id)), by, address: safeUrl(post.url),
      page: to ? { name: card ? card.author?.name ?? card.site : siteOf(to), text: (card && (card.title ?? card.summary)) ?? '', url: to } : null,
    }
  }
  const li = keptQuery(tx, `SELECT ${ITEM_COLUMNS} FROM logical_items_v2 WHERE id = ?`).get(id) as ItemRow
  const cur = currentPresentation(tx, li), mat = cur && materialOf(tx, cur.entry.observation_version_id)
  if (!mat) return null
  const author = remoteAuthor(tx, li, cur.delivery, mat.normalized.originFeedUrl ?? null)
  // Its markdown is never rendered here, as in link-cards/pick.ts: that can take a second.
  const inText = eventInText(mat.material.content)
  const content = (inText?.content ?? mat.material.content ?? '').slice(0, 20_000).replace(/<img\b[^<>]*>/gi, (img) => (isSmall(img) ? '' : img))
  const html = renderPostHtml({ content: content || (inText ? '' : mat.normalized.contentMarkdown ?? '').slice(0, 1000), source: 'remote' })
  const { photo } = cardText({ title: '', author: '', siteName: '', html, enclosures: projectEnclosures(mat.normalized.enclosures) })
  const card = linkCardOf(tx, li.id, cur.delivery.sourceId, notGone(tx, li.id, publicUrl)), missing = li.parent_state === 'missing' || li.parent_state === 'ambiguous'
  return {
    item: brief(author, author.kind === 'remote_publisher' && author.person !== null, mat.material.title && decodeEntities(mat.material.title), html, photo, eventOfItem(mat, inText, card)), by: author, address: shownPermalink(mat),
    page: missing ? pageOf({ url: safeUrl(mat.material.inReplyTo), authorLabel: mat.normalized.replyContextAuthor ?? null, snippet: mat.normalized.replyContextSnippet ?? null }, card) : null,
  }
}

sketch.short = (text: string): string => short(text.slice(0, 1000), 300) ?? ''
// Of a stranger's HTML.
sketch.words = (html: string): string => sketch.short(plaintext(renderPostHtml({ content: html.slice(0, 20_000), source: 'remote' })))

// A feed names a page that RSC does not have: what the feed says of it, then what the page does.
export function pageOf(said: Pick<ReplyContextDto, 'url' | 'authorLabel' | 'snippet'> | null, linkCard: LinkCardDto | null): StartDto | null {
  if (!said?.url) return null
  const card = linkCard?.kind === 'link' ? linkCard : null
  return { name: said.authorLabel ?? siteOf(said.url), text: said.snippet ?? card?.title ?? card?.summary ?? '', url: said.url }
}

// The direct replies to these posts that came by feed and may be seen.
export function repliesByFeed(tx: ReadTx, postIds: string[]): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const r of keptQuery(tx, `SELECT id, parent_logical_item_id AS parent FROM logical_items_v2 WHERE parent_logical_item_id IN (SELECT value FROM json_each(?)) AND parent_state = 'resolved' AND origin = 'remote' ORDER BY id`).all(JSON.stringify(postIds)) as { id: string; parent: string }[]) {
    if (itemOrdinaryVisible(tx, r.id)) found.set(r.parent, [...(found.get(r.parent) ?? []), r.id])
  }
  return found
}

// A post as a small card names it, if everybody may see it. page: what it answers, when that is none of RSC's posts. Much cheaper than
// projectItem, which counts the replies.
export interface Gist { by: SelectedAuthor; text: string; page: StartDto | null; address: string | null }
export function gist(tx: ReadTx, id: string, publicUrl: string | null): Gist | null {
  const found = itemOrdinaryVisible(tx, id) ? sketched(tx, id, publicUrl) : null
  return found && { by: found.by, text: found.item.title ?? found.item.text, page: found.page, address: found.address }
}

// Of an event made here.
export const ownEvent = (tx: ReadTx, postId: string): EventDto | null =>
  readEvent((keptQuery(tx, `SELECT event FROM post_events WHERE post_id = ?`).pluck().get(postId) as string | undefined) ?? null)

// A followed list or the entry says it itself; else the post's own page, read for its card.
const eventOfItem = (mat: { normalized: { event?: EventDto | null } }, inText: { event: EventDto } | null, card: LinkCardDto | null): EventDto | null =>
  mat.normalized.event ?? inText?.event ?? (card?.kind === 'own' ? card.event : null)

function actOf(tx: ReadTx, id: string, act: StoredAct, publicUrl: string | null): ActDto {
  const post = postAt(tx, act.about, id, publicUrl), item = post.id && sketch(tx, post.id, publicUrl)
  const gone = post.gone || (post.id !== null && !item)
  return { does: act.does, url: gone ? null : act.about, words: act.words, answer: act.answer ?? null, gone, item: item || null }
}

// A card holds the words of a page, and that page can be a post here that was hidden since.
const notGone = (tx: ReadTx, id: string, publicUrl: string | null) => (url: string): boolean => !postAt(tx, url, id, publicUrl).gone

function feedOf(tx: ReadTx, id: string | null): LogicalItemDto['parentFeed'] {
  if (id === null) return null
  const member = keptQuery(tx, `SELECT u.handle, u.display_name AS title FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ? AND p.source = 'local' AND p.local_only = 0 AND ${personVisibleSql('u')}`).get(id) as { handle: string; title: string } | undefined
  if (member) return { ...member, url: null }
  const li = keptQuery(tx, `SELECT ${ITEM_COLUMNS} FROM logical_items_v2 WHERE id = ? AND origin = 'remote'`).get(id) as ItemRow | undefined
  const cur = li && ordinaryItemVisible(li) ? currentPresentation(tx, li) : null, mat = cur && materialOf(tx, cur.entry.observation_version_id)
  const by = mat && remoteAuthor(tx, li!, cur.delivery, mat.normalized.originFeedUrl ?? null)
  return by?.kind === 'remote_publisher' && by.canonicalFeedUrl ? { handle: null, url: by.canonicalFeedUrl, title: by.displayName } : null
}

// What follows from the rest, for every item alike.
function withKind(item: Omit<LogicalItemDto, 'postKind'>): LogicalItemDto {
  return { ...item, postKind: postKindOf(item) }
}

function projectLocal(tx: ReadTx, post: PostRow, viewer: ProjectionViewer, publicUrl: string | null): LogicalItemDto {
  const author = tx.prepare(
    `SELECT u.handle, u.display_name, p.picture_version AS avatar FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ?`,
  ).get(post.author_id) as { handle: string; display_name: string; avatar: string | null } | undefined
  const state: LogicalItemDto['parentResolutionState'] = post.in_reply_to_post_id ? 'resolved' : 'none'
  const counts = replyCounts(tx, post.id)
  const does = post.in_reply_to ? undefined : storedAct(tx, post.id)
  const act = does ? actOf(tx, post.id, does, publicUrl) : null
  const follows = personalLocal(tx, post.author_id, viewer.localAccountId), byTag = follows ? null : tagFor(tx, post.id, 'local', viewer.localAccountId)
  return withKind({
    kind: 'logical_item',
    id: post.id,
    origin: 'local',
    parentResolutionState: state,
    parentLogicalItemId: post.in_reply_to_post_id,
    threadRootId: post.in_reply_to_post_id ? post.thread_root_id : null,
    selectedAuthor: { kind: 'local', id: post.author_id, handle: author?.handle ?? '', displayName: author?.display_name ?? '', avatar: author?.avatar ?? null },
    title: post.title,
    content: post.content,
    contentMarkdown: post.content_markdown,
    permalink: safeUrl(post.url),
    originGuid: null, // local items derive their guid from permalink/id (localGuid)
    // Re-derived live, exactly as projectRemote does, NOT re-emitted from the stored
    // column: local.ts snapshots this ref at create time, so a reply written before
    // parentReplyRef was corrected still carries the old permalink-first value, and
    // even a fresh one goes stale when the parent's selected delivery changes (a
    // second source relays it, governance flips). Re-deriving heals both with no
    // migration. posts.in_reply_to stays the fallback: a v1-archive or seeded reply
    // whose parent has no identity keys left has nothing to re-derive from.
    inReplyToRef: safeReplyRef((post.in_reply_to_post_id ? parentReplyRef(tx, post.in_reply_to_post_id) : null) ?? post.in_reply_to),
    replyAddress: replyAddressOf(tx, post),
    pageCard: post.in_reply_to && !post.in_reply_to_post_id ? pageCardOf(tx, post.id, notGone(tx, post.id, publicUrl)) : null,
    linkCard: act?.item || act?.gone ? null : linkCardOf(tx, post.id, null, notGone(tx, post.id, publicUrl)),
    titleIsText: post.title !== null && ((act !== null && !act.words) || titleRepeats(post.title, post.content)),
    act,
    event: ownEvent(tx, post.id),
    tags: tagsOfItem(tx, post.id),
    sourceLink: null,
    replyContext: null,
    parentFeed: feedOf(tx, post.in_reply_to_post_id),
    enclosures: picturesOf(tx, post.id).map((p) => ({ url: pictureUrl(p.id, post.url), mimeType: 'image/jpeg', title: p.alt || null, sizeBytes: p.size, durationSeconds: null })),
    publishedAt: post.published_at,
    updatedAt: post.edited_at,
    updatedAtProvenance: post.edited_at ? 'explicit' : null,
    directReplyCount: counts.direct,
    conversationReplyCount: counts.conversation,
    classification: { personal: follows || byTag !== null, federated: false },
    ...(byTag !== null && { byTag }),
  })
}

function projectRemote(tx: ReadTx, item: ItemRow, viewer: ProjectionViewer, publicUrl: string | null): LogicalItemDto | undefined {
  const cur = currentPresentation(tx, item) // no ordinary-eligible delivery, or no presentation entry ⇒ unavailable
  if (!cur) return undefined
  const { delivery: display, entry: pres } = cur
  const mat = materialOf(tx, pres.observation_version_id)
  if (!mat) return undefined
  const counts = replyCounts(tx, item.id)
  const state = item.parent_state
  let replyContext: LogicalItemDto['replyContext'] = null
  if (state === 'missing' || state === 'ambiguous') {
    const url = safeUrl(mat.material.inReplyTo)
    // D4: fill the asserted author/snippet from the observation's normalizedJson
    // (an h-cite in-reply-to carries them; a bare ref leaves them null).
    if (url) replyContext = { kind: 'asserted_external', authorLabel: mat.normalized.replyContextAuthor ?? null, snippet: mat.normalized.replyContextSnippet ?? null, url }
  }
  const isAnswer = state === 'resolved' || safeReplyRef(mat.material.inReplyTo) !== null
  const does = isAnswer ? undefined : storedAct(tx, item.id)
  const act = does ? actOf(tx, item.id, does, publicUrl) : null
  // The act stands above the post, so the block of the text that only says it goes; and with it
  // the markdown, which would say it again. The stored text stays.
  const inText = does || isAnswer ? null : eventInText(mat.material.content)
  const content = inText ? inText.content : does && mat.material.content ? withoutAct(mat.material.content, does.about) : mat.material.content
  const contentMarkdown = content === mat.material.content ? mat.normalized.contentMarkdown ?? null : null
  // Some feeds escape titles twice (d&#x27;avoir). Decoded on read, never in storage: the stored
  // text is what an edit is told by.
  const title = mat.material.title && decodeEntities(mat.material.title)
  // The page it answers was read while RSC did not have that post; now the post itself says it.
  const answered = state === 'resolved' ? webUrl(mat.material.inReplyTo)?.href : undefined, mayShow = notGone(tx, item.id, publicUrl)
  const linkCard = act?.item || act?.gone ? null : linkCardOf(tx, item.id, display.sourceId, (url) => url !== answered && mayShow(url))
  const follows = personalRemote(tx, item.id, viewer.localAccountId), byTag = follows ? null : tagFor(tx, item.id, 'remote', viewer.localAccountId)
  return withKind({
    kind: 'logical_item',
    id: item.id,
    origin: 'remote',
    parentResolutionState: state,
    parentLogicalItemId: state === 'resolved' ? item.parent_logical_item_id : null,
    threadRootId: state === 'resolved' && item.parent_logical_item_id ? remoteThreadRoot(tx, item.parent_logical_item_id) : null,
    selectedAuthor: remoteAuthor(tx, item, display, mat.normalized.originFeedUrl ?? null),
    title,
    titleIsText: !!title && ((act !== null && !act.words) || titleRepeats(title, content) || titleRepeats(title, mat.material.content)),
    act,
    content,
    // Textcasting's point: the
    // writer's markdown is the original, the HTML is derived.
    contentMarkdown,
    permalink: shownPermalink(mat),
    // The delivery key IS the origin wire guid (v1 re-emitted posts.guid): the bare
    // <guid> for an opaque delivery, the normalized permalink for a permalink one
    // (both === normalized.key). Outbound re-emission (feed.ts) uses it so a peer
    // dedupes its own item back on the guid it minted.
    originGuid: mat.normalized.key,
    // A resolved parent's OWN advertised guid — replyDoesntPointBack is a string
    // compare against it, and an origin may cite a differently-formed URL that
    // still resolves (fragment, alias). Falls back to this item's OWN cited ref
    // (mat.material.inReplyTo, verbatim) both when unresolved AND when resolved
    // but parentReplyRef finds nothing to re-derive from — a structural tombstone
    // (threading.ts convertToStructuralTombstone) strips every identity key off
    // the parent while the child's parent edge survives, so without this fallback
    // a still-resolved reply would emit no source:inReplyTo at all.
    inReplyToRef: safeReplyRef((state === 'resolved' && item.parent_logical_item_id !== null
      ? parentReplyRef(tx, item.parent_logical_item_id)
      : null) ?? mat.material.inReplyTo),
    replyAddress: (state === 'resolved' && item.parent_logical_item_id !== null ? permalinkOf(tx, item.parent_logical_item_id) : null) ?? safeUrl(mat.material.inReplyTo),
    pageCard: null,
    linkCard,
    event: act || isAnswer ? null : eventOfItem(mat, inText, linkCard),
    tags: tagsOfItem(tx, item.id),
    sourceLink: safeUrl(mat.material.link),
    replyContext,
    parentFeed: state === 'resolved' ? feedOf(tx, item.parent_logical_item_id) : null,
    enclosures: notShownIn(contentMarkdown ?? content, projectEnclosures(mat.normalized.enclosures)),
    publishedAt: item.timeline_sort_at,
    updatedAt: pres.effective_updated_at,
    updatedAtProvenance: pres.provenance,
    directReplyCount: counts.direct,
    conversationReplyCount: counts.conversation,
    classification: { personal: follows || byTag !== null, federated: federatedRemote(tx, item.id) },
    ...(byTag !== null && { byTag }),
    ...sameAsOf(tx, shownPermalink(mat)),
  })
}

// A structural tombstone (spec §5.3): the terminal remote state retaining only
// logical ID, parent/root edges, and the immutable sort key. Shared read used by
// the reconciliation arrival guard and threading's adoption/parent guards so an
// arriving delivery or reply never resurrects or adopts one.
export function isStructuralTombstone(tx: ReadTx, id: string): boolean {
  const r = keptQuery(tx, `SELECT structural_tombstone FROM logical_items_v2 WHERE id = ?`).get(id) as { structural_tombstone: number } | undefined
  return r?.structural_tombstone === 1
}

// Project one logical item to its ordinary DTO, or undefined when it is not
// currently ordinary-visible (spec §3.4). Local id === post.id; a live local post
// projects directly (no logical row needed); a deleted one has no row ⇒ undefined.
// publicUrl: this site's address, by which a post that is about a post here knows it. Callers
// that only ask whether an item is visible leave it out.
export function projectItem(tx: ReadTx, id: string, viewer: ProjectionViewer, publicUrl: string | null = null): LogicalItemDto | undefined {
  const post = tx.prepare(
    `SELECT id, author_id, title, content, content_markdown, url, published_at, edited_at, in_reply_to, in_reply_to_post_id, thread_root_id
     FROM posts WHERE id = ? AND source = 'local'`,
  ).get(id) as PostRow | undefined
  if (post) return projectLocal(tx, post, viewer, publicUrl)
  const li = tx.prepare(`SELECT ${ITEM_COLUMNS} FROM logical_items_v2 WHERE id = ?`).get(id) as ItemRow | undefined
  if (!li || li.origin !== 'remote') return undefined
  if (!ordinaryItemVisible(li)) return undefined // hidden/tombstoned ⇒ not ordinary-visible (spec §1.3)
  return projectRemote(tx, li, viewer, publicUrl)
}

// --- lens resolution (spec §3.5-3.6) ----------------------------------------

// Public lookup of a local person. Someone waiting for approval answers as unknown to
// everyone but themselves (viewerId): their home page opens on their own lens.
export function resolveLocalAccount(tx: ReadTx, handle: string, viewerId: string | null = null): PublicLocalAccount | undefined {
  const u = tx.prepare(
    `SELECT u.id, u.handle, u.display_name FROM users u WHERE u.handle = ? AND u.kind = 'local' AND (u.id = ? OR ${personVisibleSql('u')})`,
  ).get(handle.toLowerCase(), viewerId) as { id: string; handle: string; display_name: string } | undefined
  return u ? { id: u.id, handle: u.handle, displayName: u.display_name } : undefined
}

// A publisher page exists only for a feed-anchored, ordinary-safe, evidence-backed
// publisher (spec §3.6). Everything else is the neutral ordinary 404.
export function resolvePublisher(tx: ReadTx, publisherId: string): PublicPublisher | undefined {
  const p = tx.prepare(`SELECT id, canonical_feed_url, identity_level FROM remote_publishers_v2 WHERE id = ?`).get(publisherId) as { id: string; canonical_feed_url: string | null; identity_level: string } | undefined
  if (!p || p.identity_level !== 'feed_anchored') return undefined
  const url = safeUrl(p.canonical_feed_url)
  if (!url) return undefined
  const supported = tx.prepare(`SELECT 1 FROM publisher_claims_v2 pc JOIN remote_sources_v2 s ON s.id = pc.source_id WHERE pc.publisher_id = ? AND s.governance = 'allowed' LIMIT 1`).get(publisherId)
  if (!supported) return undefined
  return { id: p.id, displayName: publisherName(tx, publisherId) ?? hostnameOf(url) ?? 'Remote publisher', canonicalFeedUrl: url, identityLevel: 'feed_anchored' }
}

// --- timeline (spec §3.3, §3.5) ---------------------------------------------

const REMOTE_SUBSCRIBED = `EXISTS (SELECT 1 FROM logical_identity_keys_v2 ik JOIN deliveries_v2 d ON d.id = ik.key JOIN remote_sources_v2 s ON s.id = d.source_id JOIN source_subscriptions_v2 sub ON sub.source_id = s.id WHERE ik.kind = 'delivery' AND ik.logical_item_id = li.id AND s.governance = 'allowed' AND sub.owner_id = ? AND sub.state = 'active')`
const REMOTE_FEDERATED = `EXISTS (SELECT 1 FROM logical_identity_keys_v2 ik JOIN deliveries_v2 d ON d.id = ik.key JOIN remote_sources_v2 s ON s.id = d.source_id JOIN federation_relationships_v2 f ON f.source_id = s.id WHERE ik.kind = 'delivery' AND ik.logical_item_id = li.id AND s.governance = 'allowed' AND f.status = 'approved')`

// Of a channel: a feed with a waiting subscription brings nothing.
const FROM_SOURCES = `EXISTS (SELECT 1 FROM logical_identity_keys_v2 ik JOIN deliveries_v2 d ON d.id = ik.key JOIN remote_sources_v2 s ON s.id = d.source_id WHERE ik.kind = 'delivery' AND ik.logical_item_id = li.id AND s.governance = 'allowed' AND d.source_id IN (SELECT value FROM json_each(?)))`
const IN_TAGS = `f.tag || ' ' || ifnull(f.author_id, '') || ' ' || ifnull(f.publisher_id, '') IN (SELECT value FROM json_each(?))` // as tagRef

// Conversation-entry (river) lenses include roots + unresolved replies and EXCLUDE
// resolved replies; activity lenses (local_author, publisher) include resolved
// replies (spec §3.5). The predicate is applied in SQL WITH visibility and lens
// membership BEFORE ordering, cursor, and LIMIT — never post-page.
function isRiverLens(kind: TimelineLens['kind']): boolean {
  return kind === 'public' || kind === 'local' || kind === 'personal' || kind === 'federated' || kind === 'channel'
}

const TAGGED = `SELECT logical_item_id FROM item_tags WHERE tag = ?`
// +: by the few claims of the item, never by all of a feed's.
const claimedBy = (item: string, publisher: string): string => `EXISTS (SELECT 1 FROM publisher_claims_v2 pc JOIN remote_sources_v2 s2 ON s2.id = pc.source_id WHERE pc.logical_item_id = ${item} AND +pc.publisher_id = ${publisher} AND s2.governance = 'allowed')`
// That somebody follows a tag of the post, of everybody or of whoever wrote this one.
const BY_TAG_HERE = `EXISTS (SELECT 1 FROM item_tags t JOIN tag_follows f ON f.tag = t.tag WHERE t.logical_item_id = p.id AND f.user_id = ? AND f.publisher_id IS NULL AND (f.author_id IS NULL OR f.author_id = p.author_id))`
const BY_TAG_THERE = `EXISTS (SELECT 1 FROM item_tags t JOIN tag_follows f ON f.tag = t.tag WHERE t.logical_item_id = li.id AND f.user_id = ? AND f.author_id IS NULL AND (f.publisher_id IS NULL OR ${claimedBy('li.id', 'f.publisher_id')}))`
const followsTags = (tx: ReadTx, userId: string): boolean => keptQuery(tx, `SELECT 1 FROM tag_follows WHERE user_id = ? LIMIT 1`).get(userId) !== undefined
// The tag by which a post comes to the viewer, if they do not follow its author anyway.
function tagFor(tx: ReadTx, itemId: string, origin: 'local' | 'remote', viewerId: string | null): string | null {
  if (viewerId === null || !followsTags(tx, viewerId)) return null
  const whose = origin === 'local' ? `f.publisher_id IS NULL AND (f.author_id IS NULL OR f.author_id = (SELECT author_id FROM posts WHERE id = @id))` : `f.author_id IS NULL AND (f.publisher_id IS NULL OR ${claimedBy('@id', 'f.publisher_id')})`
  return (keptQuery(tx, `SELECT t.name FROM item_tags t JOIN tag_follows f ON f.tag = t.tag AND f.user_id = @me WHERE t.logical_item_id = @id AND ${whose} ORDER BY t.place LIMIT 1`).pluck().get({ id: itemId, me: viewerId }) as string | undefined) ?? null
}

export function projectTimeline(tx: ReadTx, query: TimelineQuery, publicUrl: string | null = null): LogicalTimelineEnvelope {
  const { lens, before, limit, viewer } = query
  const river = isRiverLens(lens.kind)
  const parts: string[] = []
  const params: unknown[] = []

  const ofTag = lens.kind === 'tag' ? lens : null
  const inChannel = lens.kind === 'channel' ? contentsOf(tx, lens.account.id).filter((f) => !f.waiting && f.channels.includes(lens.channel)) : null
  const refs = (kind: FollowKind): string => JSON.stringify(inChannel!.filter((f) => f.kind === kind).map((f) => f.ref))
  const wantsLocal = lens.kind === 'public' || lens.kind === 'local' || lens.kind === 'personal' || lens.kind === 'local_author' || inChannel !== null || (ofTag !== null && !ofTag.publisher)
  const wantsRemote = lens.kind === 'public' || lens.kind === 'personal' || lens.kind === 'federated' || lens.kind === 'publisher' || inChannel !== null || (ofTag !== null && !ofTag.author)

  // Only the member themselves gets the posts of tags they follow: nobody else is to learn of those.
  const tagFollower = (lens.kind === 'personal' || lens.kind === 'channel') && lens.account.id === viewer.localAccountId && followsTags(tx, lens.account.id) ? lens.account.id : null

  if (wantsLocal) {
    let w = `p.source = 'local'`
    if (river) w += ` AND p.in_reply_to_post_id IS NULL`
    if (lens.kind === 'public' || lens.kind === 'local') w += ` AND NOT ${bareLike('p.id')}`
    if (lens.kind === 'personal') { w += ` AND (p.author_id = ? OR p.author_id IN (SELECT followed_id FROM follows WHERE follower_id = ?)${tagFollower ? ` OR ${BY_TAG_HERE}` : ''})`; params.push(lens.account.id, lens.account.id, ...(tagFollower ? [tagFollower] : [])) }
    if (lens.kind === 'channel') { w += ` AND p.author_id <> ? AND (p.author_id IN (SELECT value FROM json_each(?)) OR ${BY_TAG_HERE.replace('f.user_id = ?', `f.user_id = ? AND ${IN_TAGS}`)})`; params.push(lens.account.id, refs('person'), lens.account.id, refs('tag')) }
    if (lens.kind === 'local_author') { w += ` AND p.author_id = ?`; params.push(lens.account.id) }
    if (ofTag) { w += ` AND p.id IN (${TAGGED})${ofTag.forFeed ? ' AND p.local_only = 0' : ''}`; params.push(ofTag.tag) }
    if (ofTag?.author) { w += ` AND p.author_id = ?`; params.push(ofTag.author.id) }
    parts.push(`SELECT p.id AS id, p.published_at AS sort_at FROM posts p WHERE ${w}`)
  }
  if (wantsRemote) {
    let w = `li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL}`
    if (river) w += ` AND li.parent_state IN ('none','missing','ambiguous')`
    if (lens.kind === 'personal') { w += ` AND (${REMOTE_SUBSCRIBED}${tagFollower ? ` OR ${BY_TAG_THERE}` : ''})`; params.push(lens.account.id, ...(tagFollower ? [tagFollower] : [])) }
    if (lens.kind === 'channel') { w += ` AND (${FROM_SOURCES} OR ${BY_TAG_THERE.replace('f.user_id = ?', `f.user_id = ? AND ${IN_TAGS}`)})`; params.push(refs('feed'), lens.account.id, refs('tag')) }
    if (lens.kind === 'federated') { w += ` AND ${REMOTE_FEDERATED}` }
    if (lens.kind === 'public' || lens.kind === 'federated') w += ` AND NOT ${bareLike('li.id')}`
    // Made here too, and the post here stands in this same timeline.
    if (lens.kind === 'public') w += ` AND li.id NOT IN (${cameBack(`p.in_reply_to_post_id IS NULL AND NOT ${bareLike('p.id')}`)})`
    if (lens.kind === 'personal' || lens.kind === 'channel') { w += ` AND li.id NOT IN (${cameBack('p.in_reply_to_post_id IS NULL AND (p.author_id = ? OR p.author_id IN (SELECT followed_id FROM follows WHERE follower_id = ?)' + (tagFollower ? ` OR ${BY_TAG_HERE}` : '') + ')')})`; params.push(lens.account.id, lens.account.id, ...(tagFollower ? [tagFollower] : [])) }
    const publisher = lens.kind === 'publisher' ? lens.publisher : ofTag?.publisher
    if (ofTag) { w += ` AND li.id IN (${TAGGED}) AND li.id NOT IN (${cameBack('1')})`; params.push(ofTag.tag) }
    if (publisher) { w += ` AND ${claimedBy('li.id', '?')}`; params.push(publisher.id) }
    w += ` AND ${REMOTE_VISIBLE}` // last: it costs the most, and the lens leaves few rows
    parts.push(`SELECT li.id AS id, li.timeline_sort_at AS sort_at FROM logical_items_v2 li WHERE ${w}`)
  }

  let sql = `SELECT id, sort_at FROM (${parts.join(' UNION ALL ')}) u`
  if (before) { sql += ` WHERE (sort_at < ? OR (sort_at = ? AND id < ?))`; params.push(before.timelineSortAt, before.timelineSortAt, before.logicalItemId) }
  sql += ` ORDER BY sort_at DESC, id DESC LIMIT ?`
  params.push(limit + 1)

  const rows = tx.prepare(sql).all(...params) as { id: string; sort_at: string }[]
  const page = rows.slice(0, limit)
  const timeline: LogicalItemDto[] = []
  for (const r of page) {
    const dto = projectItem(tx, r.id, viewer, publicUrl)
    if (dto) timeline.push(dto) // aligned with the SQL visibility predicate; defensive
  }
  const last = page[page.length - 1]
  const nextCursor = rows.length > limit && last ? encodeCursor(1, [last.sort_at, last.id]) : null
  return { model: 'logical-v2', lens, timeline, nextCursor, journalCursor: snapshotJournalCursor(tx) }
}

// Local activity population for the central-projector feeds (spec §4.6): the
// firehose (`origin=local` WITHOUT the river predicate) and local-account feeds
// (local_author activity). Both transport local replies, so no river filter here.
// Bare likes and bookmarks are only in their author's feed, and take no other post's place there.
export function projectLocalActivity(tx: ReadTx, opts: { authorId: string | null; limit: number }, publicUrl: string | null = null): LogicalItemDto[] {
  // local_only excludes guest posts (migration 24). Safe to filter here: this
  // backs ONLY the firehose and the two per-user feeds; what readers see on
  // this instance comes from projectTimeline/projectItem.
  const newest = (which: string) => tx.prepare(
    `SELECT p.id, p.published_at AS at FROM posts p WHERE p.source = 'local' AND p.local_only = 0 AND ${which} ${opts.authorId ? 'AND p.author_id = @authorId' : ''}
     ORDER BY p.published_at DESC, p.id DESC LIMIT @limit`,
  ).all(opts) as { id: string; at: string }[]
  const rows = newest(`NOT ${bareLike('p.id')}`)
  if (opts.authorId) {
    rows.push(...newest(bareLike('p.id')))
    rows.sort((a, b) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : a.id < b.id ? 1 : -1))
  }
  const anon: ProjectionViewer = { localAccountId: null }
  const items = rows.map((r) => projectItem(tx, r.id, anon, publicUrl)).filter((d) => d !== undefined)
  // What such a post was about may not be shown any more, and it says nothing else.
  return [...items.filter((d) => !saysNothing(d)), ...localRemovals(tx, opts.authorId)]
}

export const saysNothing = (item: LogicalItemDto): boolean => !!item.act?.gone && isBare(item.act)

// Deletions still being announced to peers, newest first. RSS has no delete and
// peers never read absence as one, so for a while each feed re-emits a deleted
// post's guid with only its notice, which overwrites the peer's copy (and an RSC
// peer then drops it, reconcile.ts). Appended AFTER the live items and outside
// their limit, so a purge can neither push real posts out nor be cut off itself.
// ponytail: a peer offline for longer than the window keeps its copy, and a purge
// past the cap announces only its newest part (ingest reads 1000 items per feed).
const REMOVAL_WINDOW_MS = 7 * 86400_000
const REMOVAL_CAP = 800
const LIKE_REMOVAL_CAP = 100 // apart, or they would push out the notices of real posts
function localRemovals(tx: ReadTx, authorId: string | null): LogicalItemDto[] {
  const since = new Date(Date.now() - REMOVAL_WINDOW_MS).toISOString()
  const newest = (which: string, cap: number) => tx.prepare(
    `SELECT m.logical_item_id AS id, m.canonical_permalink AS permalink, m.deleted_at, m.notice, li.timeline_sort_at, m.author_id, u.handle, u.display_name
     FROM logical_deleted_local_v2 m JOIN logical_items_v2 li ON li.id = m.logical_item_id LEFT JOIN users u ON u.id = m.author_id AND ${personVisibleSql('u')}
     WHERE m.notice IS NOT NULL AND m.deleted_at >= ? AND (? IS NULL OR m.author_id = ?) AND ${which}
     ORDER BY m.deleted_at DESC, m.logical_item_id DESC LIMIT ?`,
  ).all(since, authorId, authorId, cap) as { id: string; permalink: string; deleted_at: string; notice: string; timeline_sort_at: string; author_id: string; handle: string | null; display_name: string | null }[]
  const rows = newest(`NOT ${bareLike('m.logical_item_id')}`, REMOVAL_CAP)
  // Those of an account that is gone are in the site's feed: its own answers no more.
  rows.push(...newest(`${bareLike('m.logical_item_id')} AND ${authorId ? '1' : 'u.id IS NULL'}`, LIKE_REMOVAL_CAP))
  return rows.map((r) => ({
    kind: 'logical_item', id: r.id, origin: 'local',
    parentResolutionState: 'none', parentLogicalItemId: null, threadRootId: null,
    selectedAuthor: { kind: 'local', id: r.author_id, handle: r.handle ?? '', displayName: r.display_name ?? '', avatar: null },
    title: null, content: r.notice, contentMarkdown: null,
    permalink: safeUrl(r.permalink), originGuid: null, inReplyToRef: null, replyAddress: null, pageCard: null, linkCard: null, postKind: 'note', titleIsText: false, event: null, tags: [], act: null, sourceLink: null, replyContext: null, enclosures: [],
    publishedAt: r.timeline_sort_at, updatedAt: r.deleted_at, updatedAtProvenance: 'explicit',
    directReplyCount: 0, conversationReplyCount: 0, classification: { personal: false, federated: false },
  }))
}

// --- "For you" (spec 2026-12-29-mentions, §5) --------------------------------

export interface ForYouEntry {
  why: 'reply' | 'mention' | 'event' | 'act' | 'acts'
  arrivedAt: string
  // One of the three: a post, what another website sent by webmention, or an answer to a copy. Of `acts` none.
  item: LogicalItemDto | null
  response: PublicResponse | null // `answers` stays empty
  there: (ThereAnswer & { postId: string }) | null
  yours: { id: string; text: string; start: StartDto | null } | null // the post that was answered: its title, or how it starts. start: added by store.ts
  act?: { does: Does } // what the post `item` does with one of the member's: of `act`, and of a `mention` that does it too
  acts?: { does: Exclude<Does, 'reply' | 'quote'>; newestId: string } // a line for all who did that without words; newestId: of the act that came last. Its people: api/for-you-routes.ts
}
export interface ForYou { entries: ForYouEntry[]; nextCursor: string | null; asOf: string | null; seenAt: string | null }

// What somebody wrote: for the number, the apps and the page, which adds the lines. Local posts
// are read from `posts`: a deleted one has left it, while its logical row stays and looks
// visible. With a lone MIN(), SQLite takes the other columns from the row that has it: an
// item that answers and mentions is a reply, with the reply's arrival. Kinds 2 and 3 are
// webmentions, by when they were last changed or approved: the only time that is stored. Kind 4 is
// an answer from Mastodon or Bluesky, by when it was shown. What a webmention told before keeps its time. Kind 5: a quote, or a like with words.
// CROSS JOIN keeps the order: from the member's own posts, never a scan of everybody's.
// -1: an event the member answered has another date or place, or is cancelled. Before all else, for it is the latest news of that post.
const WRITTEN = `
  SELECT id, MIN(kind) AS kind, arrived, sort_at FROM (
    SELECT p.id, -1 AS kind, e.changed_at AS arrived, p.published_at AS sort_at
      FROM post_events e JOIN posts p ON p.id = e.post_id JOIN users u ON u.id = p.author_id
      WHERE e.changed_at IS NOT NULL AND p.author_id <> @me AND ${personVisibleSql('u')}
        AND EXISTS (SELECT 1 FROM item_acts a CROSS JOIN posts mine ON mine.id = a.logical_item_id WHERE a.about_key = about_key(p.url) AND a.does = 'rsvp' AND mine.author_id = @me AND mine.source = 'local'
          AND ifnull(mine.edited_at, mine.published_at) < e.changed_at) -- who answered later has seen it
    UNION ALL
    SELECT p.id, 0 AS kind, COALESCE(li.created_at, p.published_at) AS arrived, p.published_at AS sort_at
      FROM posts mine CROSS JOIN posts p INDEXED BY posts_parent_idx ON p.in_reply_to_post_id = mine.id JOIN users u ON u.id = p.author_id LEFT JOIN logical_items_v2 li ON li.id = p.id
      WHERE mine.author_id = @me AND mine.source = 'local' AND p.source = 'local' AND p.author_id <> @me AND ${personVisibleSql('u')}
    UNION ALL
    SELECT li.id, 0, ${since('li.created_at', WORDS_TOLD_AT('mine.id'))}, li.timeline_sort_at
      FROM posts mine CROSS JOIN logical_items_v2 li ON li.parent_logical_item_id = mine.id AND li.parent_state = 'resolved'
      WHERE mine.author_id = @me AND mine.source = 'local' AND li.origin = 'remote' AND li.id NOT IN (${cameBack('1')}) AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE}
    UNION ALL
    SELECT m.logical_item_id, 1, m.created_at, p.published_at
      FROM mentions m JOIN posts p ON p.id = m.logical_item_id AND p.source = 'local' JOIN users u ON u.id = p.author_id
      WHERE m.user_id = @me AND m.gone = 0 AND p.author_id <> @me AND ${personVisibleSql('u')}
    UNION ALL
    SELECT m.logical_item_id, 1, m.created_at, li.timeline_sort_at
      FROM mentions m JOIN logical_items_v2 li ON li.id = m.logical_item_id
      WHERE m.user_id = @me AND m.gone = 0 AND li.origin = 'remote' AND li.id NOT IN (${cameBack('1')}) AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE}
    UNION ALL
    SELECT w.id, CASE w.kind WHEN 'reply' THEN 2 ELSE 3 END, w.changed_at, w.published_at
      FROM posts mine CROSS JOIN webmentions w ON w.post_id = mine.id
      WHERE mine.author_id = @me AND mine.source = 'local' AND w.kind IN ('reply', 'mention')
        AND w.state = 'shown' AND w.published_at <> '' AND NOT ${ONLY_ANSWER} AND NOT ${OWN_WEBSITE} AND NOT ${ELSEWHERE_OR_BEFORE}
    UNION ALL
    SELECT a.id, 4, ${since('a.changed_at', TOLD_BY_BRIDGE_AT)}, a.published_at
      FROM posts mine CROSS JOIN network_answers a ON a.post_id = mine.id
      WHERE mine.author_id = @me AND mine.source = 'local' AND a.kind = 'answer' AND ${shownSql('a', '@me')}
    UNION ALL ${WORDED_SQL}
  ) GROUP BY id`
// With the lines, kind 6.
const WITH_ACTS = `
  SELECT id, kind, arrived, sort_at, NULL AS post, NULL AS does, NULL AS newest FROM (${WRITTEN})
  UNION ALL SELECT id, kind, arrived, arrived, post, does, newest FROM (${ACT_LINES_SQL})`

function forYouSeenAt(tx: ReadTx, userId: string): string | null {
  return (tx.prepare(`SELECT seen_at FROM for_you_seen WHERE user_id = ?`).pluck().get(userId) as string | undefined) ?? null
}

// Newest arrival first, then by date. `asOf` is the newest arrival on this page. acts: with the lines, which apps do not know.
export function projectForYou(tx: ReadTx, input: { userId: string; before: string | null; limit: number; acts?: boolean }, publicUrl: string | null = null): ForYou {
  const { userId, limit } = input
  const cursor = input.before === null ? null : decodeCursor(input.before)?.tuple
  if (cursor !== null && cursor?.length !== 3) throw new DomainError('invalid cursor')
  const [arrived, sortAt, id] = cursor ?? []
  const rows = tx.prepare(
    `SELECT * FROM (${input.acts ? WITH_ACTS : WRITTEN}) ${cursor ? 'WHERE (arrived, sort_at, id) < (@arrived, @sortAt, @id)' : ''}
     ORDER BY arrived DESC, sort_at DESC, id DESC LIMIT @limit`,
  ).all({ me: userId, limit: limit + 1, ...(cursor && { arrived, sortAt, id }) }) as ({ id: string; arrived: string; sort_at: string } & ({ kind: -1 | 0 | 1 | 2 | 3 | 4 | 5 } | { kind: 6; post: string; does: NonNullable<ForYouEntry['acts']>['does']; newest: string }))[]
  const page = rows.slice(0, limit)
  const entries: ForYouEntry[] = []
  for (const r of page) {
    if (r.kind === 6) {
      entries.push({ why: 'acts', arrivedAt: r.arrived, item: null, response: null, there: null, yours: startOf(tx, r.post), acts: { does: r.does, newestId: r.newest } })
      continue
    }
    if (r.kind === 4) {
      const there = tx.prepare(
        `SELECT a.id AS key, a.network, a.name, a.handle, a.profile, (SELECT picture FROM network_pictures WHERE answer_id = a.id) AS picture, a.text, a.url, a.published_at AS publishedAt, a.post_id AS postId,
           (SELECT b.id FROM network_answers b WHERE b.post_id = a.post_id AND b.network = a.network AND b.kind = 'answer' AND b.remote_id = a.parent_id AND b.state = 'shown' AND b.by_admin = 0) AS parentKey
         FROM network_answers a WHERE a.id = ?`,
      ).get(r.id) as NonNullable<ForYouEntry['there']>
      entries.push({ why: 'reply', arrivedAt: r.arrived, item: null, response: null, there, yours: startOf(tx, there.postId) })
      continue
    }
    if (r.kind === 2 || r.kind === 3) {
      const response = tx.prepare(
        `SELECT id, post_id AS postId, page, site, author_name AS authorName, nullif(author_url, '') AS authorUrl, content, published_at AS publishedAt, ${ITS_PICTURE} FROM webmentions w WHERE id = ?`,
      ).get(r.id) as Omit<PublicResponse, 'answers'>
      entries.push({ why: r.kind === 2 ? 'reply' : 'mention', arrivedAt: r.arrived, item: null, response: { ...response, answers: [] }, there: null, yours: startOf(tx, response.postId) })
      continue
    }
    const item = projectItem(tx, r.id, { localAccountId: userId }, publicUrl)
    if (!item) continue // aligned with the SQL, as in projectTimeline; defensive
    if (r.kind === 5) {
      entries.push({ why: 'act', arrivedAt: r.arrived, item, response: null, there: null, yours: null, act: { does: storedAct(tx, r.id)!.does } })
      continue
    }
    const mine = r.kind === 1 && !!item.act?.item && !!tx.prepare(`SELECT 1 FROM posts WHERE id = ? AND author_id = ? AND source = 'local'`).get(item.act.item.id, userId)
    entries.push({ why: r.kind === -1 ? 'event' : r.kind === 0 ? 'reply' : 'mention', arrivedAt: r.arrived, item, response: null, there: null, yours: r.kind === 0 ? startOf(tx, item.parentLogicalItemId) : null, ...(mine && { act: { does: item.act!.does } }) })
  }
  const last = page[page.length - 1]
  return {
    entries,
    nextCursor: rows.length > limit && last ? encodeCursor(1, [last.arrived, last.sort_at, last.id]) : null,
    asOf: page[0]?.arrived ?? null,
    seenAt: forYouSeenAt(tx, userId),
  }
}

function startOf(tx: ReadTx, postId: string | null): ForYouEntry['yours'] {
  const post = tx.prepare(`SELECT id, title, content, content_markdown AS contentMarkdown FROM posts WHERE id = ?`).get(postId) as { id: string; title: string | null; content: string; contentMarkdown: string | null } | undefined
  if (!post) return null
  const html = renderPostHtml({ ...post, source: 'local' })
  return { id: post.id, start: null, text: cut(post.title && !titleRepeats(post.title, html) ? post.title : plaintext(html), 140) }
}

// How many entries are new, at most 100.
// ponytail: reads all entries of the member, new or not: 25 ms for one with 3,000 of them.
// If that is ever felt, keep the number and count again only when something arrived.
export function countForYou(tx: ReadTx, userId: string): number {
  return tx.prepare(`SELECT COUNT(*) FROM (SELECT 1 FROM (${WRITTEN}) WHERE arrived > @seen LIMIT 100)`)
    .pluck().get({ me: userId, seen: forYouSeenAt(tx, userId) ?? '' }) as number
}

// --- history (spec §4.5) -----------------------------------------------------

export function projectHistory(tx: ReadTx, id: string, viewer: ProjectionViewer): LogicalHistoryEnvelope | undefined {
  if (!projectItem(tx, id, viewer)) return undefined
  const post = tx.prepare(
    `SELECT id, author_id, title, content, content_markdown, url, published_at, edited_at, in_reply_to, in_reply_to_post_id, thread_root_id FROM posts WHERE id = ? AND source = 'local'`,
  ).get(id) as PostRow | undefined
  if (post) {
    const revs = tx.prepare(`SELECT title, content, content_markdown FROM post_revisions WHERE post_id = ? ORDER BY seen_at ASC`).all(id) as { title: string | null; content: string; content_markdown: string | null }[]
    const chain = [
      ...revs.map((r) => ({ title: r.title, content: r.content, markdown: r.content_markdown, updatedAt: null as string | null, provenance: null as 'explicit' | 'arrival' | null })),
      { title: post.title, content: post.content, markdown: post.content_markdown, updatedAt: post.edited_at, provenance: (post.edited_at ? 'explicit' : null) as 'explicit' | 'arrival' | null },
    ]
    return {
      model: 'logical-v2', logicalItemId: id, origin: 'local',
      entries: chain.map((e, i) => ({ sequence: i, title: e.title, content: e.content, markdown: e.markdown, permalink: safeUrl(post.url), enclosures: [], updatedAt: e.updatedAt, updatedAtProvenance: e.provenance, current: i === chain.length - 1 })),
      currentSequence: chain.length - 1,
      journalCursor: snapshotJournalCursor(tx),
    }
  }
  // Remote items no longer expose a version-history read surface (Phase B: the
  // remote observation-version chain this used to render is gone) — 404 at the
  // route. LOCAL post_revisions history above is untouched.
  return undefined
}
