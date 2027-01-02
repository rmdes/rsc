// What a member has not read yet of what they follow (plan 2027-01-01-channels). Read in one channel is read in all.
import { cameBack } from '../networks/own-site.ts'
import { channelsOf, type Followed, type FollowKind } from './channels.ts'
import { keptQuery, type ReadTx, type WriteTx } from './database.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'
import { normalizeUtc } from './projector.ts'

export const ALL = 'all'
const HOUR_MS = 3_600_000, SAME_MS = 60_000

// arrived: when it came here. at: its own date.
interface Row { id: string; kind: FollowKind; ref: string; arrived: string; at: string }

// Hidden people's posts are hidden themselves. ONLY: for the posts of one page.
const NEW = `li.created_at > @until AND NOT EXISTS (SELECT 1 FROM item_reads r WHERE r.user_id = @me AND r.logical_item_id = li.id) AND ${ORDINARY_ITEM_VISIBLE_SQL}`
const HERE = `FROM logical_items_v2 li JOIN posts p ON p.id = li.id AND p.source = 'local'`
const IN_FOLLOWING = `p.in_reply_to_post_id IS NULL AND (p.author_id = @me OR p.author_id IN (SELECT followed_id FROM follows WHERE follower_id = @me)
  OR EXISTS (SELECT 1 FROM item_tags t JOIN tag_follows f ON f.tag = t.tag WHERE t.logical_item_id = p.id AND f.user_id = @me AND f.publisher_id IS NULL AND (f.author_id IS NULL OR f.author_id = p.author_id)))`
const REMOTE = `li.origin = 'remote' AND li.parent_state IN ('none','missing','ambiguous') AND li.id NOT IN (${cameBack(IN_FOLLOWING)}) AND ${REMOTE_VISIBLE}`
const sql = (only: string): string => `
  SELECT li.id, 'person' AS kind, p.author_id AS ref, li.created_at AS arrived, p.published_at AS at ${HERE} JOIN follows f ON f.followed_id = p.author_id AND f.follower_id = @me
    WHERE ${NEW} ${only} AND p.in_reply_to_post_id IS NULL AND p.author_id <> @me
  UNION ALL
  SELECT li.id, 'tag', f.tag || ' ' || ifnull(f.author_id, '') || ' ' || ifnull(f.publisher_id, ''), li.created_at, p.published_at ${HERE} JOIN item_tags t ON t.logical_item_id = li.id JOIN tag_follows f ON f.tag = t.tag AND f.user_id = @me
    WHERE ${NEW} ${only} AND p.in_reply_to_post_id IS NULL AND p.author_id <> @me AND f.publisher_id IS NULL AND (f.author_id IS NULL OR f.author_id = p.author_id)
  UNION ALL
  SELECT DISTINCT li.id, 'feed', d.source_id, li.created_at, li.timeline_sort_at FROM logical_items_v2 li JOIN logical_identity_keys_v2 ik ON ik.logical_item_id = li.id AND ik.kind = 'delivery' JOIN deliveries_v2 d ON d.id = ik.key
      JOIN remote_sources_v2 s ON s.id = d.source_id AND s.governance = 'allowed' JOIN source_subscriptions_v2 sub ON sub.source_id = d.source_id AND sub.owner_id = @me AND sub.state = 'active'
    WHERE ${NEW} ${only} AND ${REMOTE}
  UNION ALL
  SELECT li.id, 'tag', f.tag || ' ' || ifnull(f.author_id, '') || ' ' || ifnull(f.publisher_id, ''), li.created_at, li.timeline_sort_at FROM logical_items_v2 li JOIN item_tags t ON t.logical_item_id = li.id JOIN tag_follows f ON f.tag = t.tag AND f.user_id = @me
    WHERE ${NEW} ${only} AND f.author_id IS NULL AND (f.publisher_id IS NULL OR EXISTS (SELECT 1 FROM publisher_claims_v2 pc JOIN remote_sources_v2 s2 ON s2.id = pc.source_id WHERE pc.logical_item_id = li.id AND +pc.publisher_id = f.publisher_id AND s2.governance = 'allowed')) AND ${REMOTE}`
const EVERY = sql(''), OF_A_PAGE = sql('AND li.id IN (SELECT value FROM json_each(@ids))')

// ponytail: all unread posts of a member are read for a number, 120 ms at 20,000; the sites keep about 2,000. A count kept up to date if that grows.
function unread(tx: ReadTx, userId: string, contents: Followed[], ids?: string[]): (Row & { channels: string[] })[] {
  const until = (tx.prepare(`SELECT at FROM read_until WHERE user_id = ?`).pluck().get(userId) as string | undefined) ?? ''
  const rows = tx.prepare(ids ? OF_A_PAGE : EVERY).all({ me: userId, until, ...(ids && { ids: JSON.stringify(ids) }) }) as Row[]
  const followed = new Map(contents.map((f) => [`${f.kind} ${f.ref}`, f]))
  return rows.flatMap((r) => {
    const by = followed.get(`${r.kind} ${r.ref}`)
    return by && isNew(tx, r, by.since) ? { ...r, channels: by.channels } : []
  })
}

// Not the past of what was followed just now.
function isNew(tx: ReadTx, { id, kind, arrived, at }: Row, since: string): boolean {
  if (arrived <= since) return false
  if (kind === 'person') return true
  if (at <= since) return false
  // Without a date of its own it has the time it came: in the first hour that is a feed's whole past.
  return !(Date.parse(arrived) - Date.parse(since) < HOUR_MS && Math.abs(Date.parse(arrived) - Date.parse(at)) < SAME_MS && !isDated(tx, id))
}
// A post written here has a date, and no entries.
function isDated(tx: ReadTx, id: string): boolean {
  const entries = keptQuery(tx, `SELECT json_extract(v.raw_evidence_json, '$.published') FROM logical_identity_keys_v2 ik JOIN observation_versions_v2 v ON v.delivery_id = ik.key WHERE ik.logical_item_id = ? AND ik.kind = 'delivery'`).pluck().all(id) as (string | null)[]
  return !entries.length || entries.some((published) => normalizeUtc(published) !== null)
}

// For each channel, and ALL.
export function countUnread(tx: ReadTx, userId: string, contents: Followed[]): Record<string, number> {
  const found = new Map<string, Set<string>>([[ALL, new Set()], ...channelsOf(tx, userId).map((c): [string, Set<string>] => [c.id, new Set()])])
  for (const r of unread(tx, userId, contents)) for (const id of [ALL, ...r.channels]) found.get(id)?.add(r.id)
  return Object.fromEntries([...found].map(([id, posts]) => [id, posts.size]))
}

// Of one channel, newest first, in the order of its timeline.
export const unreadIn = (tx: ReadTx, userId: string, contents: Followed[], channel: string): { id: string; at: string }[] => {
  const posts = new Map(unread(tx, userId, contents).filter((r) => r.channels.includes(channel)).map((r) => [r.id, { id: r.id, at: r.at }]))
  return [...posts.values()].sort((a, b) => (a.at < b.at || (a.at === b.at && a.id < b.id) ? 1 : -1))
}
// Where a post stands in timelines.
export const placeOf = (tx: ReadTx, id: string): { id: string; at: string } | null =>
  (keptQuery(tx, `SELECT li.id, ifnull((SELECT p.published_at FROM posts p WHERE p.id = li.id AND p.source = 'local'), li.timeline_sort_at) AS at FROM logical_items_v2 li WHERE li.id = ?`).get(id) as { id: string; at: string } | undefined) ?? null
// Whether a place is above another one.
export const isNewer = (a: { at: string; id: string }, b: { at: string; id: string }): boolean => a.at > b.at || (a.at === b.at && a.id > b.id)

export const unreadAmong = (tx: ReadTx, userId: string, contents: Followed[], ids: string[]): Set<string> =>
  new Set(ids.length ? unread(tx, userId, contents, ids).map((r) => r.id) : [])

// The newest arrival there is: whoever reads a page now has been offered all up to it.
export const newestArrival = (tx: ReadTx): string => (tx.prepare(`SELECT max(created_at) FROM logical_items_v2`).pluck().get() as string | null) ?? ''

const keep = (tx: WriteTx, userId: string, ids: string[]): void => {
  tx.prepare(`INSERT OR IGNORE INTO item_reads (user_id, logical_item_id) SELECT ?, li.id FROM json_each(?) j JOIN logical_items_v2 li ON li.id = j.value`).run(userId, JSON.stringify(ids))
}
export const markRead = keep
// This post of a channel, and all below it.
export function markReadFrom(tx: WriteTx, userId: string, contents: Followed[], channel: string, id: string): void {
  const from = placeOf(tx, id)
  if (from) keep(tx, userId, unreadIn(tx, userId, contents, channel).filter((r) => !isNewer(r, from)).map((r) => r.id))
}
// Only what was read by itself: "Mark all as read" in All is one point in time. Answers how many.
export const markUnread = (tx: WriteTx, userId: string, ids: string[]): number =>
  tx.prepare(`DELETE FROM item_reads WHERE user_id = ? AND logical_item_id IN (SELECT value FROM json_each(?))`).run(userId, JSON.stringify(ids)).changes

// asOf: as the page said it. What came since stays unread.
export function markAllRead(tx: WriteTx, userId: string, contents: Followed[], channel: string, asOf: string): void {
  if (channel !== ALL) return keep(tx, userId, unread(tx, userId, contents).filter((r) => r.arrived <= asOf && r.channels.includes(channel)).map((r) => r.id))
  tx.prepare(`INSERT INTO read_until (user_id, at) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET at = max(at, excluded.at)`).run(userId, asOf)
  tx.prepare(`DELETE FROM item_reads WHERE user_id = ? AND logical_item_id IN (SELECT id FROM logical_items_v2 WHERE created_at <= ?)`).run(userId, asOf)
}
