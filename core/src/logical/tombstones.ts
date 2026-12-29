import { randomUUID } from 'node:crypto'
import type { ReadTx, WriteTx } from './database.ts'
import type { CommandEnvelope, AuditCategory } from '../domain/types.ts'
import { checkCommand, storeCommand } from '../domain/source-repository.ts'
import { ownCopySql, projectItem } from './projector.ts'
import { findCurrentDeliveryVersion, resetObservationJob } from './acquisition.ts'
import { applySelectionHints } from './reconcile.ts'
import { deleteLogicalNode, convertToStructuralTombstone, hasChildEdge, sweepStructuralTombstones } from './threading.ts'
import type { ProjectionViewer } from './types.ts'

// Removing a source for good, and structural tombstones (spec §5). removeSourceEvidence
// deletes a source's evidence in FK order (the inventory below) and converts
// descendant-referenced remote ancestors into structural tombstones;
// writePurgeTombstone keeps the address blocked. The admin's Delete
// (delete-source.ts) and the automatic cleanup both build on them.
//
// ponytail: one transaction, no chunking; 5,000 posts take about a second.

// Unblock command types. The success result carries the audit
// facts (action + tombstone identity + category + note): the command_ledger_v2
// row IS the audit, so result_json is where those live.
// ponytail: the ledger row is the audit; a standalone FK-less audit table adds nothing.
export interface UnblockCommandInput { command: CommandEnvelope; tombstoneId: string; category: AuditCategory; note: string | null; now: string }
export type UnblockResult =
  | { kind: 'unblocked'; action: 'unblock'; tombstoneId: string; canonicalUrl: string; category: AuditCategory; note: string | null }
  | { kind: 'unknown' | 'conflict' }

// --- the FK-graph deletion inventory (spec §5.2, plan rev 2 RC2) -------------
// The purge inventory is DERIVED from the FK graph: every blocking (RESTRICT or
// NO ACTION) child of a row purge deletes must be deleted first, else the parent
// DELETE FK-throws. PURGE_ROOT_TABLES are the five tables purge deletes rows from;
// PURGE_INVENTORY is the exact set of their blocking children — every table
// removeSourceEvidence/deleteLogicalNode issues a DELETE against. The
// `logical-purge` walking test asserts PURGE_INVENTORY names EVERY blocking edge
// pointing at a root table, so a future child table breaks THAT test instead of a
// production purge.
export const PURGE_ROOT_TABLES: ReadonlySet<string> = new Set([
  'remote_sources_v2', 'deliveries_v2', 'observation_versions_v2', 'remote_publishers_v2', 'logical_items_v2',
])
export const PURGE_INVENTORY: ReadonlySet<string> = new Set([
  // children of remote_sources_v2
  'acquisition_runs_v2', 'deliveries_v2', 'publisher_claims_v2', 'publisher_names_v2',
  'source_health_v2', 'source_validators_v2', 'policy_fanout_v2', 'verification_checks_v2',
  // children of deliveries_v2 / observation_versions_v2
  'observation_versions_v2', 'presentation_entries_v2', 'logical_conflicts_v2', 'reconciliation_jobs_v2',
  // children of remote_publishers_v2
  'publisher_feed_aliases_v2',
  // logical_items_v2 itself: a purged item row is a child of remote_publishers_v2
  // (selected_publisher_id) and of logical_items_v2 (the parent self-edge); per-item
  // deletion/conversion handles it (leaves before parents).
  'logical_items_v2',
  // children of logical_items_v2 (deleted per node; local-only children never
  // present on a remote node but named so the inventory is FK-complete)
  'item_audit_v2', 'logical_identity_keys_v2', 'logical_deleted_local_v2', 'logical_local_origins_v2',
])

const ANON: ProjectionViewer = { localAccountId: null, activeSourceIds: [] }

// Write the terminal block+purge tombstone and copy the source's aliases into
// tombstone_aliases_v2 BEFORE the source-row deletion cascades source_aliases_v2
// away (spec §5.1-5.2). Column-named INSERTs. Returns the tombstone id.
export function writePurgeTombstone(
  tx: WriteTx,
  input: { sourceId: string; canonicalUrl: string; category: AuditCategory; note: string | null; actorId: string | null; now: string },
): string {
  // An address can already be on record: a fetch in flight can add an alias late.
  const id = tx.prepare(
    `INSERT INTO blocked_source_tombstones_v2 (id, canonical_url, action, category, actor_id, note, created_at, updated_at)
     VALUES (?, ?, 'purge', ?, ?, ?, ?, ?)
     ON CONFLICT (canonical_url) DO UPDATE SET updated_at = excluded.updated_at RETURNING id`,
  ).pluck().get(randomUUID(), input.canonicalUrl, input.category, input.actorId, input.note, input.now, input.now) as string
  const aliases = tx.prepare(`SELECT url FROM source_aliases_v2 WHERE source_id = ?`).all(input.sourceId) as { url: string }[]
  for (const a of aliases) {
    tx.prepare(`INSERT INTO tombstone_aliases_v2 (url, tombstone_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(a.url, id, input.now)
  }
  return id
}

// The shared step-4 helper (spec §5.2 step 2-4): delete a source's evidence in FK
// order, apply the per-item reselect/delete/tombstone rules, delete fully
// unreferenced publishers, then the source row (its aliases/subscriptions/
// federation/audit cascade). Task 7's last-subscription cleanup reuses this
// VERBATIM (it writes no tombstone and appends the reset conditionally on the
// returned `ordinaryAffected`). Writes NO journal effect — the caller owns that.
export function removeSourceEvidence(tx: WriteTx, input: { sourceId: string; now: string }): { ordinaryAffected: boolean } {
  const { sourceId, now } = input

  // ---- capture the affected set + pre-state BEFORE any deletion -----------
  const affected = new Set<string>()
  for (const r of tx.prepare(
    `SELECT DISTINCT logical_item_id AS id FROM logical_identity_keys_v2
     WHERE kind = 'delivery' AND key IN (SELECT id FROM deliveries_v2 WHERE source_id = ?)`,
  ).all(sourceId) as { id: string }[]) affected.add(r.id)
  for (const r of tx.prepare(`SELECT DISTINCT logical_item_id AS id FROM publisher_claims_v2 WHERE source_id = ?`).all(sourceId) as { id: string }[]) affected.add(r.id)

  // an affected item was ordinarily visible ⇒ its removal/reselection changes
  // ordinary state (drives the caller's conditional reset in cleanup)
  let ordinaryAffected = false
  for (const id of affected) if (projectItem(tx, id, ANON) !== undefined) { ordinaryAffected = true; break }

  // candidate publishers: those this source's names/claims reference (checked for
  // full unreferencedness AFTER the deletions)
  const candidatePublishers = new Set<string>()
  for (const r of tx.prepare(`SELECT DISTINCT publisher_id AS id FROM publisher_claims_v2 WHERE source_id = ?`).all(sourceId) as { id: string }[]) candidatePublishers.add(r.id)
  for (const r of tx.prepare(`SELECT DISTINCT publisher_id AS id FROM publisher_names_v2 WHERE source_id = ?`).all(sourceId) as { id: string }[]) candidatePublishers.add(r.id)

  const own = new Set([...affected].filter((id) => hasOwnCopy(tx, id)))

  // ---- delete the source's evidence, children before parents (FK order) ---
  const runs = `(SELECT id FROM acquisition_runs_v2 WHERE source_id = @s)`
  const dels = `(SELECT id FROM deliveries_v2 WHERE source_id = @s)`
  const vers = `(SELECT v.id FROM observation_versions_v2 v JOIN deliveries_v2 d ON d.id = v.delivery_id WHERE d.source_id = @s)`
  const bind = { s: sourceId }
  tx.prepare(`DELETE FROM reconciliation_jobs_v2 WHERE run_id IN ${runs} OR observation_version_id IN ${vers}`).run(bind)
  tx.prepare(`DELETE FROM redirect_observations_v2 WHERE run_id IN ${runs}`).run(bind)
  tx.prepare(`DELETE FROM acquisition_findings_v2 WHERE run_id IN ${runs}`).run(bind)
  tx.prepare(`DELETE FROM acquisition_commands_v2 WHERE run_id IN ${runs}`).run(bind)
  tx.prepare(`DELETE FROM presentation_entries_v2 WHERE delivery_id IN ${dels}`).run(bind)
  tx.prepare(`DELETE FROM publisher_claims_v2 WHERE source_id = @s OR observation_version_id IN ${vers}`).run(bind)
  tx.prepare(`DELETE FROM logical_conflicts_v2 WHERE observation_version_id IN ${vers}`).run(bind)
  tx.prepare(`DELETE FROM verification_checks_v2 WHERE source_id = @s`).run(bind)
  // verification jobs whose every check has now been removed (they FK-reference
  // nothing being deleted; a dangling job would keep re-fetching an origin URL)
  tx.prepare(`DELETE FROM reconciliation_jobs_v2 WHERE kind = 'verification' AND verification_batch_key NOT IN (SELECT DISTINCT batch_key FROM verification_checks_v2)`).run()
  tx.prepare(`DELETE FROM observation_versions_v2 WHERE delivery_id IN ${dels}`).run(bind)
  tx.prepare(`DELETE FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND key IN ${dels}`).run(bind)
  tx.prepare(`DELETE FROM deliveries_v2 WHERE source_id = @s`).run(bind)
  tx.prepare(`DELETE FROM publisher_names_v2 WHERE source_id = @s`).run(bind)
  tx.prepare(`DELETE FROM source_health_v2 WHERE source_id = @s`).run(bind)
  tx.prepare(`DELETE FROM source_validators_v2 WHERE source_id = @s`).run(bind)
  tx.prepare(`DELETE FROM acquisition_runs_v2 WHERE source_id = @s`).run(bind)
  tx.prepare(`DELETE FROM policy_fanout_v2 WHERE source_id = @s`).run(bind)

  // ---- per-item effects (spec §5.2 step 4) --------------------------------
  const hasDelivery = (id: string): boolean =>
    tx.prepare(`SELECT 1 FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND logical_item_id = ? LIMIT 1`).get(id) !== undefined
  // A LOCAL item is supported by its own posts row, never by a delivery. It can
  // still ACQUIRE one: our post federates to a peer, that peer's feed carries it
  // back, and the returning copy converges onto the same logical item. Removing
  // that source then leaves the item delivery-less — and treating it as
  // unsupported DELETED the local post (its posts row survived, so the text was
  // intact but invisible everywhere). Observed on six posts across four
  // instances, 2026-08-18, when the dead-source sweep first removed such sources
  // in bulk; latent long before that, since any unsubscribe or account deletion
  // reaches the same line.
  const isLocal = (id: string): boolean =>
    tx.prepare(`SELECT 1 FROM logical_items_v2 WHERE id = ? AND origin = 'local' LIMIT 1`).get(id) !== undefined
  const unsupported = new Set<string>()
  for (const id of affected) {
    if (isLocal(id) || (hasDelivery(id) && !startOver(tx, id, own, now))) applySelectionHints(tx, id, '') // reselect; a local item simply drops back to having no delivery
    else unsupported.add(id)
  }
  // delete unsupported leaves to a fixpoint; a surviving descendant edge blocks a
  // node (RESTRICT), so it is left for tombstone conversion. Deleting a leaf can
  // free its parent, so iterate until nothing more deletes.
  const deletedParents: Array<string | null> = []
  let changed = true
  while (changed) {
    changed = false
    for (const id of [...unsupported]) {
      if (hasChildEdge(tx, id)) continue
      const row = tx.prepare(`SELECT parent_logical_item_id AS p FROM logical_items_v2 WHERE id = ?`).get(id) as { p: string | null } | undefined
      deleteLogicalNode(tx, id)
      unsupported.delete(id)
      deletedParents.push(row ? row.p : null)
      changed = true
    }
  }
  // remaining unsupported items still have a surviving descendant → tombstone
  for (const id of unsupported) convertToStructuralTombstone(tx, id)
  // sweep any PRE-EXISTING structural tombstone left childless by the deletions
  sweepStructuralTombstones(tx, deletedParents, now)

  // ---- delete fully-unreferenced publishers (spec §5.2 step 4) ------------
  for (const p of candidatePublishers) {
    const referenced = tx.prepare(`SELECT 1 FROM publisher_claims_v2 WHERE publisher_id = ? LIMIT 1`).get(p)
      || tx.prepare(`SELECT 1 FROM publisher_names_v2 WHERE publisher_id = ? LIMIT 1`).get(p)
      || tx.prepare(`SELECT 1 FROM logical_items_v2 WHERE selected_publisher_id = ? LIMIT 1`).get(p)
    if (referenced) continue
    tx.prepare(`DELETE FROM publisher_feed_aliases_v2 WHERE publisher_id = ?`).run(p)
    tx.prepare(`DELETE FROM remote_publishers_v2 WHERE id = ?`).run(p)
  }

  // ---- delete the source row (aliases/subscriptions/federation/audit cascade)
  tx.prepare(`DELETE FROM remote_sources_v2 WHERE id = ?`).run(sourceId)
  return { ordinaryAffected }
}

// Whether delivery `d` is the last copy of the item's own site while another source has one
// too. Such a copy is kept: without it a stranger's would take the post's place.
const LAST_OWN_COPY_SQL = `(EXISTS (SELECT 1 FROM logical_identity_keys_v2 k1 JOIN deliveries_v2 d1 ON d1.id = k1.key WHERE k1.kind = 'delivery' AND k1.logical_item_id = li.id AND d1.source_id <> d.source_id)
  AND ${ownCopySql('d', 's', 'li')}
  AND NOT EXISTS (SELECT 1 FROM logical_identity_keys_v2 k2 JOIN deliveries_v2 d2 ON d2.id = k2.key JOIN remote_sources_v2 s2 ON s2.id = d2.source_id
    WHERE k2.kind = 'delivery' AND k2.logical_item_id = li.id AND d2.source_id <> d.source_id AND s2.governance = 'allowed' AND ${ownCopySql('d2', 's2', 'li')}))`

export function holdsLastOwnCopy(tx: ReadTx, sourceId: string): boolean {
  return tx.prepare(
    `SELECT 1 FROM deliveries_v2 d JOIN remote_sources_v2 s ON s.id = d.source_id
     JOIN logical_identity_keys_v2 k ON k.kind = 'delivery' AND k.key = d.id JOIN logical_items_v2 li ON li.id = k.logical_item_id
     WHERE d.source_id = ? AND li.origin = 'remote' AND ${LAST_OWN_COPY_SQL} LIMIT 1`,
  ).get(sourceId) !== undefined
}

// An admin deletes a site: its posts go, with their threads, and no other feed's copy takes
// their place. Those copies start over, as if the site had never been read here: the next
// drain makes them posts of their own, with their own date and thread.
// A hidden post stays as it is, or it would be back in somebody else's words. A copy that
// waited for approval was never shown, so nothing hangs on it.
const hasOwnCopy = (tx: ReadTx, id: string): boolean => tx.prepare(
  `SELECT 1 FROM logical_items_v2 li JOIN logical_identity_keys_v2 k ON k.logical_item_id = li.id AND k.kind = 'delivery'
   JOIN deliveries_v2 d ON d.id = k.key JOIN remote_sources_v2 s ON s.id = d.source_id
   WHERE li.id = ? AND s.governance <> 'quarantined' AND ${ownCopySql('d', 's', 'li')} LIMIT 1`,
).get(id) !== undefined
function startOver(tx: WriteTx, id: string, hadOwnCopy: Set<string>, now: string): boolean {
  if (!hadOwnCopy.has(id) || hasOwnCopy(tx, id)) return false
  if (tx.prepare(`SELECT 1 FROM logical_items_v2 WHERE id = ? AND hidden_at IS NOT NULL`).get(id)) return false
  for (const delivery of tx.prepare(`SELECT key FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND logical_item_id = ?`).pluck().all(id) as string[]) {
    const version = findCurrentDeliveryVersion(tx, delivery)
    if (version) resetObservationJob(tx, version.id, now)
  }
  tx.prepare(`DELETE FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND logical_item_id = ?`).run(id)
  return true
}

// Splits an id list into <=500-element pieces, safely under better-sqlite3's
// real bound-parameter ceiling (32766; probed directly, not documented). Every
// dynamic IN (...) trimSourceToCap builds below scales with result-set size,
// so each must chunk -- an unbounded list here is exactly how one runaway feed
// (see docs/superpowers/ideas.md, "Observation-version churn") turns the very
// first trim after a cap is set into a permanent, silently-failing poll.
const IN_CHUNK_SIZE = 500
function chunk<T>(ids: T[], size = IN_CHUNK_SIZE): T[][] {
  const out: T[][] = []
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size))
  return out
}

// Single source of truth for deleting a set of observation versions and every
// row that FK-references them — children before parent (RESTRICT), chunked under
// the SQL variable ceiling. Shared by the version-cap eviction (acquisition.ts)
// and trimSourceToCap below; the full-source purge (removeSourceEvidence) deletes
// the same set source-scoped and is guarded by the PURGE_INVENTORY walking test.
// Centralising it means a new FK child of observation_versions_v2 is added in ONE
// place, not silently missed at one of the three delete sites.
export function deleteObservationVersions(tx: WriteTx, versionIds: string[]): void {
  for (const ids of chunk(versionIds)) {
    const ph = ids.map(() => '?').join(',')
    tx.prepare(`DELETE FROM reconciliation_jobs_v2 WHERE observation_version_id IN (${ph})`).run(...ids)
    tx.prepare(`DELETE FROM presentation_entries_v2 WHERE observation_version_id IN (${ph})`).run(...ids)
    tx.prepare(`DELETE FROM publisher_claims_v2 WHERE observation_version_id IN (${ph})`).run(...ids)
    tx.prepare(`DELETE FROM logical_conflicts_v2 WHERE observation_version_id IN (${ph})`).run(...ids)
    tx.prepare(`DELETE FROM publisher_names_v2 WHERE observation_version_id IN (${ph})`).run(...ids)
    tx.prepare(`DELETE FROM observation_versions_v2 WHERE id IN (${ph})`).run(...ids)
  }
}

// Remote content retention (spec 2026-07-29, rev 4): trims a source's OLDEST
// remote items once it exceeds an admin-configured count and/or age cap.
// Deliberately standalone -- NOT a generalization of removeSourceEvidence.
// Most of that function's FK deletes are source-scoped (acquisition_runs_v2,
// source_health_v2, source_validators_v2, verification_checks_v2,
// policy_fanout_v2, publisher_names_v2) and must NEVER run here: a trim keeps
// the source polling, only removing some of its old items, so this owns only
// the delivery/observation-version-scoped tables a partial removal needs.
// Local items are never candidates (origin='remote' only); the source row,
// its health/validator/run history, and unreferenced-publisher cleanup are
// untouched -- those belong only to a full source removal (delete or cleanup).
// Returns removedItemIds -- every id fully deleted or converted to a
// structural tombstone (i.e. no longer ordinarily visible); the CALLER
// (runtime.ts) appends one 'remove' journal effect per id in the same write
// transaction, since this module writes no journal effects itself.
export function trimSourceToCap(tx: WriteTx, input: { sourceId: string; maxCount: number; maxAgeDays: number; now: string }): { trimmedCount: number; removedItemIds: string[] } {
  const { sourceId, maxCount, maxAgeDays, now } = input
  if (maxCount <= 0 && maxAgeDays <= 0) return { trimmedCount: 0, removedItemIds: [] }

  // ponytail: a post outlives the cap while another source's copy of it is stored here too.
  // That one is not shown, so it is not trimmed either: a real limit has to trim both.
  const rows = tx.prepare(
    `SELECT li.id AS id, li.selected_delivery_id AS deliveryId, li.timeline_sort_at AS timelineSortAt
     FROM logical_items_v2 li JOIN deliveries_v2 d ON d.id = li.selected_delivery_id JOIN remote_sources_v2 s ON s.id = d.source_id
     WHERE d.source_id = ? AND li.origin = 'remote' AND NOT ${LAST_OWN_COPY_SQL}
     ORDER BY li.timeline_sort_at DESC`,
  ).all(sourceId) as { id: string; deliveryId: string; timelineSortAt: string }[]

  const excess = new Set<string>()
  if (maxAgeDays > 0) {
    const cutoff = new Date(Date.parse(now) - maxAgeDays * 86400000).toISOString()
    for (const r of rows) if (r.timelineSortAt < cutoff) excess.add(r.id)
  }
  if (maxCount > 0) {
    for (const r of rows.slice(maxCount)) excess.add(r.id)
  }
  if (excess.size === 0) return { trimmedCount: 0, removedItemIds: [] }

  // Every delivery FROM this source backing an excess item -- not just each
  // item's currently-selected delivery. A feed that re-issues a GUID for the
  // same permalink can leave an excess item with two same-source deliveries;
  // collecting only the selected one would leave the other's identity key
  // intact, and the hasDelivery check below would wrongly reselect the item
  // onto its own trimmed source instead of removing/tombstoning it.
  const excessIds = [...excess]
  const deliveryIds: string[] = []
  for (const idsChunk of chunk(excessIds)) {
    const eph = idsChunk.map(() => '?').join(',')
    const deliveryRows = tx.prepare(
      `SELECT DISTINCT d.id AS id FROM deliveries_v2 d
       JOIN logical_identity_keys_v2 lik ON lik.kind = 'delivery' AND lik.key = d.id
       WHERE d.source_id = ? AND lik.logical_item_id IN (${eph})`,
    ).all(sourceId, ...idsChunk) as { id: string }[]
    for (const r of deliveryRows) deliveryIds.push(r.id)
  }

  // ---- delete delivery/observation-scoped rows FIRST, so the per-item
  // hasDelivery check below (which relies on these rows already being gone)
  // correctly reflects whether a surviving delivery remains -- same ordering
  // constraint removeSourceEvidence's own equivalent step observes. ----
  if (deliveryIds.length > 0) {
    const versionIds: string[] = []
    for (const idsChunk of chunk(deliveryIds)) {
      const dph = idsChunk.map(() => '?').join(',')
      const versionRows = tx.prepare(`SELECT id FROM observation_versions_v2 WHERE delivery_id IN (${dph})`).all(...idsChunk) as { id: string }[]
      for (const r of versionRows) versionIds.push(r.id)
    }
    // version-scoped children + the versions via the shared helper — this also
    // deletes publisher_names, which the hand-rolled block used to omit (leaving
    // dangling name-evidence rows). presentation_entries + observation_versions
    // were previously deleted by delivery_id here; the helper deletes them by
    // observation_version_id, and versionIds covers every version of these
    // deliveries, so the effect is identical.
    if (versionIds.length > 0) deleteObservationVersions(tx, versionIds)
    for (const idsChunk of chunk(deliveryIds)) {
      const dph = idsChunk.map(() => '?').join(',')
      tx.prepare(`DELETE FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND key IN (${dph})`).run(...idsChunk)
      tx.prepare(`DELETE FROM deliveries_v2 WHERE id IN (${dph})`).run(...idsChunk)
    }
  }

  // ---- per-item reselect/delete/tombstone -- identical sequence to
  // removeSourceEvidence's own loop, scoped to just the excess ids ----
  const hasDelivery = (id: string): boolean =>
    tx.prepare(`SELECT 1 FROM logical_identity_keys_v2 WHERE kind = 'delivery' AND logical_item_id = ? LIMIT 1`).get(id) !== undefined
  const unsupported = new Set<string>()
  for (const id of excess) {
    if (hasDelivery(id)) applySelectionHints(tx, id, '') // a different source's delivery still backs it
    else unsupported.add(id)
  }
  // Every id landing in `unsupported` ends up either deleted or converted to a
  // structural tombstone below -- never left ordinarily visible -- so this
  // snapshot (taken before the loop below mutates the set) is exactly the
  // caller's journal-effect list (finding 2: reselected ids are NOT removed).
  const removedItemIds = [...unsupported]
  const deletedParents: Array<string | null> = []
  let changed = true
  while (changed) {
    changed = false
    for (const id of [...unsupported]) {
      if (hasChildEdge(tx, id)) continue
      const row = tx.prepare(`SELECT parent_logical_item_id AS p FROM logical_items_v2 WHERE id = ?`).get(id) as { p: string | null } | undefined
      deleteLogicalNode(tx, id)
      unsupported.delete(id)
      deletedParents.push(row ? row.p : null)
      changed = true
    }
  }
  for (const id of unsupported) convertToStructuralTombstone(tx, id)
  sweepStructuralTombstones(tx, deletedParents, now)

  return { trimmedCount: excess.size, removedItemIds }
}

// Source resolution (subscribe, OPML, federation, every redirect hop) checks
// tombstones AND tombstone aliases and returns the generic unavailable result
// (spec §5.1). Task 7 is the first caller. A tombstoned URL is indistinguishable
// from any other unavailable URL — no oracle.
export function isTombstoned(tx: ReadTx, url: string): boolean {
  if (tx.prepare(`SELECT 1 FROM blocked_source_tombstones_v2 WHERE canonical_url = ? LIMIT 1`).get(url)) return true
  if (tx.prepare(`SELECT 1 FROM tombstone_aliases_v2 WHERE url = ? LIMIT 1`).get(url)) return true
  return false
}

// The unblock command (spec §5): ONE ledger-backed transaction. It deletes the
// tombstone and its alias rows (tombstone_aliases_v2 also cascade via ON DELETE
// CASCADE — deleted explicitly for clarity), creating NO source; the next
// resolution of that URL is an ordinary fresh creation. Requires a category
// (remediated is its first emitter). No item/source audit row — the ledger row
// (with result_json carrying action + note + tombstone identity) is the audit.
export function unblockTombstone(tx: WriteTx, input: UnblockCommandInput): UnblockResult {
  const check = checkCommand<UnblockResult>(tx, input.command)
  if (check.kind === 'replay') return check.result
  if (check.kind === 'conflict') return { kind: 'conflict' }

  const result = decideUnblock(tx, input)
  storeCommand(tx, input.command, result, input.now) // durable: an identical retry replays this
  return result
}

function decideUnblock(tx: WriteTx, input: UnblockCommandInput): UnblockResult {
  const row = tx.prepare(`SELECT canonical_url FROM blocked_source_tombstones_v2 WHERE id = ?`).get(input.tombstoneId) as { canonical_url: string } | undefined
  if (!row) return { kind: 'unknown' }
  tx.prepare(`DELETE FROM tombstone_aliases_v2 WHERE tombstone_id = ?`).run(input.tombstoneId)
  tx.prepare(`DELETE FROM blocked_source_tombstones_v2 WHERE id = ?`).run(input.tombstoneId)
  return { kind: 'unblocked', action: 'unblock', tombstoneId: input.tombstoneId, canonicalUrl: row.canonical_url, category: input.category, note: input.note }
}
