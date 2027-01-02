// Imports nothing that builds queries itself: store.ts and logical/projector.ts both use this
// while the modules are still loading.
import { madeHere } from '../networks/own-site.ts'
import { takesAnswers } from '../networks/shown.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from '../logical/item-visible.ts'

// SQL about the response `w`: its page is the address of an item `li` of which `cond` holds.
// Only a post from the address's own site has that key (claimAddress in reconcile.ts).
// Both write an address the same way (webUrl, normalizePermalink), but one may say http or
// www. and the other not: four keys to look up, each in the index.
const REST = `substr(w.page, instr(w.page, '://') + 3)`
const NAKED = `CASE WHEN ${REST} LIKE 'www.%' THEN substr(${REST}, 5) ELSE ${REST} END`
export const SPELLINGS = ['https://', 'http://', 'https://www.', 'http://www.'].map((start) => `'${start}' || ${NAKED}`).join(', ')
const copyWhere = (cond: string): string =>
  `EXISTS (SELECT 1 FROM logical_identity_keys_v2 k JOIN logical_items_v2 li ON li.id = k.logical_item_id
           WHERE k.kind = 'permalink' AND k.key IN (${SPELLINGS}) AND (${cond}))`
// `id` hangs somewhere below `from`: as far as a thread goes (threading.ts, MAX_DEPTH).
const under = (id: string, from: string): string =>
  `EXISTS (WITH RECURSIVE up(id) AS (
             SELECT ${id} UNION
             SELECT i.parent_logical_item_id FROM up JOIN logical_items_v2 i ON i.id = up.id
             WHERE i.parent_state = 'resolved' AND i.parent_logical_item_id IS NOT NULL LIMIT 65)
           SELECT 1 FROM up WHERE id = ${from})`
export const HIDDEN_BY_ADMIN = copyWhere(`li.hidden_at IS NOT NULL`)
// Left out wherever responses are listed or counted: a feed's item that people see below the
// post, or that the post answers, says the same; one that an admin hid, or that its own site
// removed, stays away. Asked each time, because either copy may come first, and when the
// feed's goes the response is back.
// An RSVP without words: it stands with those who go (logical/going.ts), and is no reply to read.
export const ONLY_ANSWER = `(w.content = '' AND EXISTS (SELECT 1 FROM webmention_answers WHERE webmention_id = w.id))`
// The copy of a post made here, on its author's own site, is not news either.
export const SEEN_BY_FEED = `(${madeHere('w.page')} IS NOT NULL OR ${copyWhere(
  `li.hidden_at IS NOT NULL OR (li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE}
     AND (${under('li.id', 'w.post_id')} OR ${under('w.post_id', 'li.id')}))`)})`

// What a bridge sent of Mastodon or Bluesky (bridged.ts) and RSC read there itself, or the copy there of a post made here,
// which is no news. What was removed or blocked there stays away here as well, also when its member shows nothing from there; what only waits there
// leaves this one. Numbers on Mastodon belong to one server, and a member's own server could give any: so the copy has to be on the server
// the bridge read, and on Bluesky in its member's account.
export const ALSO_THERE = `EXISTS (SELECT 1 FROM webmention_bridged b WHERE b.webmention_id = w.id AND (
  EXISTS (SELECT 1 FROM network_answers a JOIN posts o ON o.id = a.post_id WHERE a.post_id = w.post_id AND a.network = b.network
     AND a.kind = CASE w.kind WHEN 'like' THEN 'like' WHEN 'repost' THEN 'share' ELSE 'answer' END
     AND (a.remote_id = b.there_id OR (a.kind <> 'answer' AND a.profile = w.author_url)) AND (a.state = 'removed' OR a.by_admin = 1 OR (a.state = 'shown' AND ${takesAnswers('o.author_id')})))
  OR (w.kind NOT IN ('like', 'repost') AND EXISTS (SELECT 1 FROM post_copies c JOIN posts q ON q.id = c.post_id WHERE c.network = b.network AND c.remote_id = b.there_id
     AND CASE b.network WHEN 'bluesky' THEN instr(c.remote_id, 'at://' || c.account_id || '/') = 1 ELSE instr(w.page, '@' || substr(c.server, 9) || '/') > 0 END))))`
// Of a webmention `w`: its picture, and the network that a bridge sent it from.
export const ITS_PICTURE = `(SELECT picture FROM webmention_pictures WHERE webmention_id = w.id) AS picture, (SELECT network FROM webmention_bridged WHERE webmention_id = w.id) AS network`
// For every list and number of webmentions.
export const STANDS_ELSEWHERE = `(${SEEN_BY_FEED} OR ${ALSO_THERE})`
