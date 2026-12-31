// "Nothing twice" (plan 2026-12-31-own-site): a post made here can also be made on its author's own website,
// and comes back by that site's feed or webmention. Only the address the site gave for it tells; no
// link, title or text ever does. Conditions for SQL, apart from store.ts, as shown.ts. Imports nothing that loads the projector.
import { personVisibleSql } from '../storage/person-visible.ts'

// An address as it may be spelt by a feed: http or https, www., a slash at the end. Each is a key to look up.
const spellings = (url: string): string => {
  const rest = `rtrim(substr(${url}, instr(${url}, '://') + 3), '/')`
  const naked = `CASE WHEN ${rest} LIKE 'www.%' THEN substr(${rest}, 5) ELSE ${rest} END`
  return ['https://', 'http://', 'https://www.', 'http://www.'].flatMap((start) => ['', '/'].map((end) => `'${start}' || ${naked} || '${end}'`)).join(', ')
}
const MADE = `c.network = 'site' AND c.state = 'sent' AND c.url IS NOT NULL`

// The items from feeds that are such a post, as long as the post here (`p`) fits `where`.
export const cameBack = (where: string): string =>
  `SELECT k.logical_item_id FROM post_copies c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = p.author_id
     JOIN logical_identity_keys_v2 k ON k.kind = 'permalink' AND k.key IN (${spellings('c.url')})
   WHERE ${MADE} AND ${personVisibleSql('u')} AND (${where})`

// In a conversation: below the same post stands the one made here. One that others answered stays, or
// their answers would hang in the air. Takes the parent's id twice.
export const CHILD_IS_NEW = `NOT EXISTS (SELECT 1 FROM post_copies LIMIT 1) OR id NOT IN (${cameBack('p.in_reply_to_post_id = ?')}) OR EXISTS (SELECT 1 FROM logical_items_v2 below WHERE below.parent_logical_item_id = logical_items_v2.id)`

// The post made here that the page `url` is the copy of.
export const madeHere = (url: string): string =>
  `(SELECT c.post_id FROM post_copies c JOIN posts p ON p.id = c.post_id WHERE ${MADE} AND c.url IN (${spellings(url)}) LIMIT 1)`
