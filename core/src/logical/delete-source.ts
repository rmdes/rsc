import type { ReadTx, WriteTx } from './database.ts'
import { approvedInstanceFor, instancePrefix, instanceSql, memberRows, prefixUpperBound, sourceGroup } from './membership.ts'
import { removeSourceEvidence, writePurgeTombstone } from './tombstones.ts'

export interface DeleteCounts { posts: number; followers: number; authors: number; keptAuthors: number }
// Both answers to "Also block": blocking an instance takes its followed authors too.
export interface DeletePreview extends DeleteCounts { ifBlocked: DeleteCounts }
export type DeleteSourceResult =
  | ({ kind: 'deleted'; canonicalUrl: string; blocked: boolean } & DeleteCounts)
  | { kind: 'unknown' | 'connected_author' | 'conflict' }

interface Target { id: string; canonical_url: string; governance: string }

// What a delete takes with it, sub-feeds first. An instance takes its author feeds,
// except those someone here follows (unless blocking), and none at all while another
// instance on the same host still accounts for them.
function targetsOf(tx: ReadTx, source: Target, block: boolean): { remove: Target[]; keptAuthors: number } {
  if (sourceGroup(tx, source.id) !== 'instance') return { remove: [source], keptAuthors: 0 }
  const prefix = instancePrefix(source.canonical_url)
  const shared = prefix !== null && tx.prepare(
    `SELECT 1 FROM remote_sources_v2 s WHERE s.id <> ? AND s.canonical_url >= ? AND s.canonical_url < ? AND ${instanceSql('s')} LIMIT 1`,
  ).get(source.id, prefix, prefixUpperBound(prefix)) !== undefined
  if (shared) return { remove: [source], keptAuthors: 0 }
  const followed = tx.prepare(`SELECT 1 FROM source_subscriptions_v2 WHERE source_id = ? LIMIT 1`)
  const authors = memberRows(tx, source)
  const going = block ? authors : authors.filter((a) => followed.get(a.id) === undefined)
  return { remove: [...going, source], keptAuthors: authors.length - going.length }
}

function countsOf(tx: ReadTx, targets: { remove: Target[]; keptAuthors: number }): DeleteCounts {
  const ids = JSON.stringify(targets.remove.map((t) => t.id))
  // A post also delivered by a source that stays is not lost, so it is not counted.
  const posts = tx.prepare(
    `SELECT COUNT(DISTINCT li.id) FROM deliveries_v2 d
     JOIN logical_identity_keys_v2 ik ON ik.kind = 'delivery' AND ik.key = d.id
     JOIN logical_items_v2 li ON li.id = ik.logical_item_id AND li.origin = 'remote'
     WHERE d.source_id IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM logical_identity_keys_v2 k2 JOIN deliveries_v2 d2 ON d2.id = k2.key
                       WHERE k2.kind = 'delivery' AND k2.logical_item_id = li.id AND d2.source_id NOT IN (SELECT value FROM json_each(?)))`,
  ).pluck().get(ids, ids) as number
  const followers = tx.prepare(
    `SELECT COUNT(DISTINCT owner_id) FROM source_subscriptions_v2 WHERE source_id IN (SELECT value FROM json_each(?))`,
  ).pluck().get(ids) as number
  return { posts, followers, authors: targets.remove.length - 1, keptAuthors: targets.keptAuthors }
}

const load = (tx: ReadTx, id: string) =>
  tx.prepare(`SELECT id, canonical_url, governance FROM remote_sources_v2 WHERE id = ?`).get(id) as Target | undefined

// The author feed of a CONNECTED instance: its posts also arrive through the instance,
// so deleting it hides nothing and verification would create it again.
export function isConnectedAuthor(tx: ReadTx, source: Target): boolean {
  return sourceGroup(tx, source.id) === 'author' && approvedInstanceFor(tx, source.canonical_url) !== null
}

export function previewDelete(tx: ReadTx, id: string): DeletePreview | null {
  const source = load(tx, id)
  if (!source || isConnectedAuthor(tx, source)) return null
  return { ...countsOf(tx, targetsOf(tx, source, false)), ifBlocked: countsOf(tx, targetsOf(tx, source, true)) }
}

// Runs inside the caller's transaction and writes no journal effect: one caller
// deletes a single source, another a whole account's feeds.
export function deleteSource(tx: WriteTx, input: { sourceId: string; block: boolean; actorId: string; now: string }): DeleteSourceResult {
  const source = load(tx, input.sourceId)
  if (!source) return { kind: 'unknown' }
  if (isConnectedAuthor(tx, source)) return { kind: 'connected_author' }
  const targets = targetsOf(tx, source, input.block)
  const counts = countsOf(tx, targets)
  for (const t of targets.remove) {
    // An author the admin had blocked by itself stays blocked when its instance goes.
    const block = input.block || (t.id !== source.id && t.governance === 'blocked' && source.governance !== 'blocked')
    // Before the removal: it copies the aliases, which go with the source row.
    if (block) writePurgeTombstone(tx, { sourceId: t.id, canonicalUrl: t.canonical_url, category: 'operator_policy', note: null, actorId: input.actorId, now: input.now })
    removeSourceEvidence(tx, { sourceId: t.id, now: input.now })
  }
  return { kind: 'deleted', canonicalUrl: source.canonical_url, blocked: input.block, ...counts }
}
