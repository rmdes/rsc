// The numbers below a post: who liked and reposted it, here, by feed and by webmention. Counted when
// asked, never stored. Each rule for what may be seen is the one its own list goes by.
import { HIDDEN_BY_ADMIN } from '../webmentions/seen-by-feed.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { aboutKey } from './acts.ts'
import { keptQuery, type ReadTx } from './database.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'
import { aboutOf } from './projector.ts'

type Counted = 'like' | 'repost'
export type Mine = Record<Counted | 'bookmark', string | null>
// written: those of `mine` that have words, which one press must not delete.
// post: the post here that the numbers are of, for what came back to it from other networks.
export interface Numbers { likes: number; reposts: number; mine: Mine | null; written: (keyof Mine)[]; post: string | null }

// Everybody's bookmarks are read as well, for the reader's own; their number is told to nobody.
const HERE = `SELECT a.does, a.words, p.id, ifnull(p.url, p.id) AS address, p.author_id AS authorId, (SELECT json_group_array(s.url) FROM site_addresses s WHERE s.post_id = p.id) AS onSite, ${personVisibleSql('u')} AS visible
  FROM item_acts a CROSS JOIN posts p ON p.id = a.logical_item_id AND p.source = 'local' JOIN users u ON u.id = p.author_id
  WHERE a.about_key = ? AND a.does IN ('like', 'repost', 'bookmark')`
const BY_FEED = `SELECT a.does, ifnull((SELECT k.key FROM logical_identity_keys_v2 k WHERE k.logical_item_id = li.id AND k.kind LIKE 'permalink%' LIMIT 1), li.id) AS address
  FROM item_acts a CROSS JOIN logical_items_v2 li ON li.id = a.logical_item_id
  WHERE a.about_key = ? AND a.does IN ('like', 'repost') AND li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE}`
const BY_WEBMENTION = `SELECT w.kind AS does, w.page AS address FROM webmentions w
  WHERE w.post_id = ? AND w.kind IN ('like', 'repost') AND w.state = 'shown' AND w.published_at <> '' AND NOT ${HIDDEN_BY_ADMIN}`

// Without the posts that nobody can like: unknown, hidden, gone or without an address. A bare like,
// repost or bookmark has the numbers of what it is about. One like counts once, whatever ways it
// came: its own address tells.
export function numbersOf(tx: ReadTx, ids: string[], viewerId: string | null, publicUrl: string | null): Map<string, Numbers> {
  const found = new Map<string, Numbers>(), known = new Map<string, Numbers>()
  for (const id of ids) {
    const about = aboutOf(tx, id, publicUrl)
    if (!about) continue
    const key = aboutKey(about.url)
    let numbers = known.get(key)
    if (!numbers) known.set(key, numbers = count(tx, key, about.post, viewerId))
    found.set(id, numbers)
  }
  return found
}

function count(tx: ReadTx, key: string, post: string | null, viewerId: string | null): Numbers {
  const seen: Record<Counted, Set<string>> = { like: new Set(), repost: new Set() }
  // By its address on the author's own site: the address here.
  const same = new Map<string, string>()
  const written: (keyof Mine)[] = []
  const mine: Mine = { repost: null, like: null, bookmark: null }
  for (const a of keptQuery(tx, HERE).all(key) as { does: keyof Mine; words: number; id: string; address: string; authorId: string; onSite: string; visible: number }[]) {
    if (a.authorId === viewerId) {
      mine[a.does] = a.id
      if (a.words) written.push(a.does)
    }
    if (!a.visible || a.does === 'bookmark') continue
    seen[a.does].add(aboutKey(a.address))
    for (const url of JSON.parse(a.onSite) as string[]) same.set(aboutKey(url), aboutKey(a.address))
  }
  const elsewhere = [...keptQuery(tx, BY_FEED).all(key), ...(post ? keptQuery(tx, BY_WEBMENTION).all(post) : [])] as { does: Counted; address: string }[]
  for (const a of elsewhere) seen[a.does].add(same.get(aboutKey(a.address)) ?? aboutKey(a.address))
  return { likes: seen.like.size, reposts: seen.repost.size, mine: viewerId === null ? null : mine, written, post }
}
