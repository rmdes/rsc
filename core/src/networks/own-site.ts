// "Nothing twice" (plan 2026-12-31-own-site): a post made here can also be made on its author's own website,
// and comes back by that site's feed or webmention. Only the address the site gave for it tells; no
// link, title or text ever does. Conditions for SQL, apart from store.ts, as shown.ts. Imports nothing that loads the projector.
import { keptQuery, type ReadTx } from '../logical/database.ts'
import { personVisibleSql } from '../storage/person-visible.ts'

// An address as it may be spelt by a feed: http or https, www., a slash at the end. Each is a key to look up.
const spellings = (url: string): string => {
  const rest = `rtrim(substr(${url}, instr(${url}, '://') + 3), '/')`
  const naked = `CASE WHEN ${rest} LIKE 'www.%' THEN substr(${rest}, 5) ELSE ${rest} END`
  return ['https://', 'http://', 'https://www.', 'http://www.'].flatMap((start) => ['', '/'].map((end) => `'${start}' || ${naked} || '${end}'`)).join(', ')
}
// `s`: every address it has had there: a feed read before keeps the old one.
const MADE = `site_addresses s JOIN post_copies c ON c.post_id = s.post_id AND c.network = 'site' AND c.state = 'sent' JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = p.author_id AND ${personVisibleSql('u')}`

// The items from feeds that are such a post, as long as the post here (`p`) fits `where`.
export const cameBack = (where: string): string =>
  `SELECT k.logical_item_id FROM ${MADE}
     JOIN logical_identity_keys_v2 k ON k.kind = 'permalink' AND k.key IN (${spellings('s.url')})
   WHERE ${where}`

// In a conversation: below the same post (`@id`) stands the one made here. One that others answered stays, or
// their answers would hang in the air.
// CROSS JOIN: from the replies here, never from all addresses.
const REPLIES_THERE = `SELECT k.logical_item_id FROM posts p CROSS JOIN post_copies c ON c.post_id = p.id AND c.network = 'site' AND c.state = 'sent'
     CROSS JOIN site_addresses s ON s.post_id = p.id CROSS JOIN users u ON u.id = p.author_id AND ${personVisibleSql('u')}
     CROSS JOIN logical_identity_keys_v2 k ON k.kind = 'permalink' AND k.key IN (${spellings('s.url')})
   WHERE p.in_reply_to_post_id = @id`
const CHILD_IS_NEW = `(id NOT IN (${REPLIES_THERE}) OR EXISTS (SELECT 1 FROM logical_items_v2 below WHERE below.parent_logical_item_id = logical_items_v2.id))`
// Asked for every reply of a conversation, so it costs nothing where nobody has such a site.
export const childIsNew = (tx: ReadTx): string => (keptQuery(tx, `SELECT 1 FROM site_addresses LIMIT 1`).get() === undefined ? '1' : CHILD_IS_NEW)

// Whether RSC has seen the page `url` before: then it is not what a site has just made, whatever the site says.
export const seenBefore = (url: string): string =>
  `(EXISTS (SELECT 1 FROM logical_identity_keys_v2 WHERE kind = 'permalink' AND key IN (${spellings(url)})) OR EXISTS (SELECT 1 FROM webmentions WHERE page IN (${spellings(url)})))`

// The post made here that the page `url` is the copy of.
export const madeHere = (url: string): string =>
  `(SELECT s.post_id FROM ${MADE} WHERE s.url IN (${spellings(url)}) LIMIT 1)`
