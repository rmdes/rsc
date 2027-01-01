// The tags of posts: the hashtags in their text, and what a feed sends apart from it. One row for each; the
// texts stay the authority, so this can always be made again.
import { renderPostHtml, sanitize } from '@rsc/render/src/render.ts'
import { MAX_TAGS, splitTags, tagKey, tagOf, tagsIn } from '@rsc/render/src/hashtags.ts'
import { keptQuery, type ReadTx, type WriteTx } from './database.ts'

export interface TagDto { name: string; inText: boolean } // name: as it was written first, without the #

// As one list, for the table and for migration 52.
export function tagsOfPost(post: { content: string; source: 'local' | 'remote'; categories?: unknown }): (TagDto & { tag: string })[] {
  // Rendering costs. No finer than this: what stands before a hashtag in the source (** or &nbsp;) says nothing of the text.
  const html = !/#|&num;/i.test(post.content) ? '' : post.source === 'local' ? renderPostHtml(post) : sanitize(post.content)
  const tags = new Map(tagsIn(html).map((name) => [tagKey(name), { name, inText: true }]))
  for (const c of Array.isArray(post.categories) ? post.categories : []) {
    const name = tagOf(c)
    if (name && !tags.has(tagKey(name))) tags.set(tagKey(name), { name, inText: false })
  }
  return [...tags].slice(0, MAX_TAGS).map(([tag, t]) => ({ tag, ...t }))
}

// For migration 52: of the text of a post here, or of the stored material of a feed's. Nothing stored may stop the start.
export function storedTags(stored: string, source: 'local' | 'remote'): ReturnType<typeof tagsOfPost> {
  try {
    if (source === 'remote' && !stored.includes('#')) return []
    return tagsOfPost({ content: source === 'local' ? stored : String((JSON.parse(stored) as { content?: unknown }).content ?? ''), source })
  } catch {
    return []
  }
}

export function forgetTags(tx: WriteTx, itemId: string): void {
  keptQuery(tx, `DELETE FROM item_tags WHERE logical_item_id = ?`).run(itemId)
}

export function settleTags(tx: WriteTx, itemId: string, post: Parameters<typeof tagsOfPost>[0]): void {
  forgetTags(tx, itemId)
  const insert = keptQuery(tx, `INSERT INTO item_tags (logical_item_id, place, tag, name, in_text) VALUES (?, ?, ?, ?, ?)`)
  tagsOfPost(post).forEach((t, place) => insert.run(itemId, place, t.tag, t.name, Number(t.inText)))
}

// Of a post from a feed: by the copy that is shown.
export function settleShownTags(tx: WriteTx, itemId: string, deliveryId: string): void {
  const v = keptQuery(tx,
    `SELECT json_extract(CAST(v.canonical_material AS TEXT), '$.content') AS content, json_extract(v.normalized_json, '$.categories') AS categories
     FROM presentation_entries_v2 p JOIN observation_versions_v2 v ON v.id = p.observation_version_id WHERE p.delivery_id = ? ORDER BY p.sequence DESC LIMIT 1`,
  ).get(deliveryId) as { content: string | null; categories: string | null } | undefined
  if (v) settleTags(tx, itemId, { content: v.content ?? '', source: 'remote', categories: v.categories === null ? [] : JSON.parse(v.categories) })
}

export function tagsOfItem(tx: ReadTx, itemId: string): TagDto[] {
  return (keptQuery(tx, `SELECT name, in_text AS inText FROM item_tags WHERE logical_item_id = ? ORDER BY place`).all(itemId) as { name: string; inText: 0 | 1 }[])
    .map((t) => ({ name: t.name, inText: t.inText === 1 }))
}

// Those of a member's own posts, as they wrote them last; the most used first.
export function tagsOfMember(tx: ReadTx, userId: string): string[] {
  return (tx.prepare(
    `SELECT t.name, max(p.created_at) FROM item_tags t JOIN posts p ON p.id = t.logical_item_id WHERE p.author_id = ? AND p.source = 'local' GROUP BY t.tag ORDER BY count(*) DESC, t.tag`,
  ).all(userId) as { name: string }[]).map((t) => t.name)
}

// What an app sends as categories, at the end of the text. Not again what the text has.
export function withTags(text: string, names: unknown[]): string {
  const have = new Set(tagsIn(renderPostHtml({ content: text, source: 'local' })).map(tagKey)), more: string[] = []
  for (const name of names.flatMap((n) => tagOf(n) ?? [])) {
    if (have.has(tagKey(name))) continue
    have.add(tagKey(name))
    more.push(`#${name}`)
  }
  const { body, tags } = splitTags(text)
  return more.length === 0 ? text : [body, [...tags.map((t) => `#${t}`), ...more].join(' ')].filter(Boolean).join('\n\n')
}

// ---- following ----

// author or publisher: only their posts with the tag. At most one of them.
export interface TagFollow { tag: string; author: { id: string; handle: string; displayName: string } | null; publisher: { id: string; displayName: string } | null }
export interface FollowInput { userId: string; tag: string; authorId: string | null; publisherId: string | null }

export function followTag(tx: WriteTx, { userId, tag, authorId, publisherId }: FollowInput, now: string): boolean {
  return tx.prepare(`INSERT OR IGNORE INTO tag_follows (user_id, tag, author_id, publisher_id, created_at) VALUES (?, ?, ?, ?, ?)`).run(userId, tag, authorId, publisherId, now).changes > 0
}
export function unfollowTag(tx: WriteTx, { userId, tag, authorId, publisherId }: FollowInput): boolean {
  return tx.prepare(`DELETE FROM tag_follows WHERE user_id = ? AND tag = ? AND author_id IS ? AND publisher_id IS ?`).run(userId, tag, authorId, publisherId).changes > 0
}
// Only for the member themselves. nameOf: what a feed is called now.
export function followedTags(tx: ReadTx, userId: string, nameOf: (publisherId: string) => string | undefined): TagFollow[] {
  const rows = tx.prepare(
    `SELECT f.tag, f.author_id AS authorId, u.handle, u.display_name AS displayName, f.publisher_id AS publisherId FROM tag_follows f LEFT JOIN users u ON u.id = f.author_id WHERE f.user_id = ? ORDER BY f.tag, f.created_at`,
  ).all(userId) as { tag: string; authorId: string | null; handle: string; displayName: string; publisherId: string | null }[]
  return rows.map((r) => ({
    tag: r.tag, author: r.authorId === null ? null : { id: r.authorId, handle: r.handle, displayName: r.displayName },
    publisher: r.publisherId === null ? null : { id: r.publisherId, displayName: nameOf(r.publisherId) ?? 'a feed that is gone' },
  }))
}
