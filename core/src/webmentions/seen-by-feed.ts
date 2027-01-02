// Imports nothing that builds queries itself: store.ts and logical/projector.ts both use this
// while the modules are still loading.
import { madeHere } from '../networks/own-site.ts'
import { takesAnswers } from '../networks/shown.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from '../logical/item-visible.ts'

// SQL about the response `w`: its page is the address of an item `li` of which `cond` holds.
// Only a post from the address's own site has that key (claimAddress in reconcile.ts).
// Both write an address the same way (webUrl, normalizePermalink), but one may say http or
// www. and the other not: four keys to look up, each in the index.
const spellings = (url: string): string => {
  const rest = `substr(${url}, instr(${url}, '://') + 3)`, naked = `CASE WHEN ${rest} LIKE 'www.%' THEN substr(${rest}, 5) ELSE ${rest} END`
  return ['https://', 'http://', 'https://www.', 'http://www.'].map((start) => `'${start}' || ${naked}`).join(', ')
}
export const SPELLINGS = spellings('w.page')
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

// The same doing is here already: made here, or come by feed. A webmention knows no quotes, and calls one a mention. What is no entry or line
// of the post's author does not count: words that only the webmention has, and an answer to what is no event.
const ACT_BY_FEED = copyWhere(`li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE}
  AND EXISTS (SELECT 1 FROM item_acts o WHERE o.logical_item_id = li.id AND o.about_key = about_key((SELECT url FROM posts WHERE id = w.post_id))
    AND o.does = CASE w.kind WHEN 'reply' THEN 'rsvp' WHEN 'mention' THEN 'quote' ELSE w.kind END
    AND (o.does <> 'rsvp' OR ((o.words = 1 OR w.content = '') AND EXISTS (SELECT 1 FROM post_events WHERE post_id = w.post_id))))`)
export const CAME_BEFORE = `(${madeHere('w.page')} IS NOT NULL OR ${ACT_BY_FEED})`

// What a bridge sent of Mastodon or Bluesky (bridged.ts) and RSC read there itself, or the copy there of a post made here,
// which is no news. What was removed or blocked there stays away here as well, also when its member shows nothing from there; what only waits there
// leaves this one. Numbers on Mastodon belong to one server, and a member's own server could give any: so the copy has to be on the server
// the bridge read, and on Bluesky in its member's account. A like by the account of the copy is the member's own, which RSC does not take from
// there either.
const IS_THAT = `a.post_id = w.post_id AND a.network = b.network AND a.kind = CASE w.kind WHEN 'like' THEN 'like' WHEN 'repost' THEN 'share' ELSE 'answer' END
     AND (a.remote_id = b.there_id OR (a.kind <> 'answer' AND a.profile = w.author_url))`
const SAME_THERE = (cond: string): string => `EXISTS (SELECT 1 FROM network_answers a JOIN posts o ON o.id = a.post_id WHERE ${IS_THAT} AND (${cond}))`
const ON_ITS_SERVER = `instr(w.page, '@' || substr(c.server, 9) || '/') > 0`
export const ALSO_THERE = `EXISTS (SELECT 1 FROM webmention_bridged b WHERE b.webmention_id = w.id AND (
  ${SAME_THERE(`a.state = 'removed' OR a.by_admin = 1 OR (a.state = 'shown' AND ${takesAnswers('o.author_id')})`)}
  OR (w.kind NOT IN ('like', 'repost') AND EXISTS (SELECT 1 FROM post_copies c JOIN posts q ON q.id = c.post_id WHERE c.network = b.network AND c.remote_id = b.there_id
     AND CASE b.network WHEN 'bluesky' THEN instr(c.remote_id, 'at://' || c.account_id || '/') = 1 ELSE ${ON_ITS_SERVER} END))
  OR (w.kind IN ('like', 'repost') AND EXISTS (SELECT 1 FROM post_copies c WHERE c.post_id = w.post_id AND c.network = b.network AND c.account_id = b.there_id AND (b.network = 'bluesky' OR ${ON_ITS_SERVER})))))`
// Of a webmention `w`: its picture, and the network that a bridge sent it from.
export const ITS_PICTURE = `(SELECT picture FROM webmention_pictures WHERE webmention_id = w.id) AS picture, (SELECT network FROM webmention_bridged WHERE webmention_id = w.id) AS network`
// For every list and number of webmentions.
export const STANDS_ELSEWHERE = `(${SEEN_BY_FEED} OR ${ALSO_THERE})`
// Both, in one: the number in the menu asks it with every page.
export const ELSEWHERE_OR_BEFORE = `(${STANDS_ELSEWHERE} OR ${ACT_BY_FEED})`
// It waits among those of the networks.
export const WAITS_THERE = `EXISTS (SELECT 1 FROM webmention_bridged b WHERE b.webmention_id = w.id AND ${SAME_THERE(`a.state = 'waiting' AND ${takesAnswers('o.author_id')}`)})`
// What waits for its member's OK: each thing once.
export const WAITS_ELSEWHERE = `(${ELSEWHERE_OR_BEFORE} OR ${WAITS_THERE})`
// Of the shown webmentions of the item `li`'s own page to `post`.
const OF_ITS_PAGE = (what: string, post: string, cond: string): string => `(SELECT ${what} FROM logical_identity_keys_v2 k CROSS JOIN webmentions w ON w.post_id = ${post} AND w.page IN (${spellings('k.key')}) AND w.state = 'shown'
  WHERE k.logical_item_id = li.id AND k.kind = 'permalink' AND ${cond})`
// When the webmention came that told the same before the item `li` or the network's `a` did, or null: what came first is the news.
export const TOLD_AT = (post: string): string => OF_ITS_PAGE('min(w.changed_at)', post, '1')
// The same for an entry: a webmention that only made a line has told no words.
export const WORDS_TOLD_AT = (post: string): string => OF_ITS_PAGE('min(w.changed_at)', post, `w.kind IN ('reply', 'mention') AND NOT ${ONLY_ANSWER}`)
// When it gave another answer: saveAnswer (store.ts) then notes the time of the change, at first the page's date.
export const ANSWER_CHANGED_AT = (post: string): string =>
  OF_ITS_PAGE('max(w.changed_at)', post, `EXISTS (SELECT 1 FROM webmention_answers n WHERE n.webmention_id = w.id AND n.said_at = w.changed_at AND n.said_at <> w.published_at)`)
export const TOLD_BY_BRIDGE_AT = `(SELECT min(w.changed_at) FROM webmentions w JOIN webmention_bridged b ON b.webmention_id = w.id WHERE ${IS_THAT} AND w.state = 'shown')`
// @me's own website: its front page carries the verified mark, as in ownSites (store.ts).
export const OWN_WEBSITE = `EXISTS (SELECT 1 FROM profile_links l WHERE l.user_id = @me AND l.verified_at IS NOT NULL
  AND l.url IN ('https://' || w.site || '/', 'https://www.' || w.site || '/', 'http://' || w.site || '/', 'http://www.' || w.site || '/'))`
