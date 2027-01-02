// Who liked, reposted or bookmarked a post of the member @me without words, or answered their event: one row for each, for For you and the
// notifications. via: where it came from, which says what `id` is of. What may be seen is decided by the conditions that the rows under
// a post have (numbers.ts, going.ts, networks/shown.ts). Loaded by projector.ts, so it must not import that.
import { cameBack } from '../networks/own-site.ts'
import { shownSql } from '../networks/shown.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { ALSO_THERE, ANSWER_CHANGED_AT, CAME_BEFORE, HIDDEN_BY_ADMIN, ONLY_ANSWER, OWN_WEBSITE, STANDS_ELSEWHERE, TOLD_AT, TOLD_BY_BRIDGE_AT, WORDS_TOLD_AT } from '../webmentions/seen-by-feed.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'

// Without words it is no post to like.
const MINE = `mine.author_id = @me AND mine.source = 'local' AND mine.url IS NOT NULL AND NOT EXISTS (SELECT 1 FROM item_acts x WHERE x.logical_item_id = mine.id AND x.words = 0)`
const IS_EVENT = `EXISTS (SELECT 1 FROM post_events e WHERE e.post_id = mine.id)`
const ABOUT = `a.does IN ('like', 'repost', 'quote', 'bookmark', 'rsvp') AND (a.does <> 'rsvp' OR ${IS_EVENT})`
// From the member's posts, never through all acts: where few posts have most of them SQLite would choose that.
const ACTS_ON_MINE = `posts mine CROSS JOIN item_acts a INDEXED BY item_acts_about_idx ON a.about_key = about_key(mine.url)`
// A quote is an entry also when its feed has no words of it.
const BARE = `a.words = 0 AND a.does <> 'quote'`
export const since = (arrived: string, told: string): string => `min(${arrived}, ifnull(${told}, ${arrived}))`
// That is an entry of its own.
const NAMES_ME = (id: string): string => `EXISTS (SELECT 1 FROM mentions m WHERE m.logical_item_id = ${id} AND m.user_id = @me AND m.gone = 0)`
const naked = (url: string): string => `replace(replace(replace(${url}, 'https://', ''), 'http://', ''), 'www.', '')`
// By feed from the member's own website, or from there through another feed: a link to its front page is proven, and the address begins with it.
const FROM_OWN_SITE = `EXISTS (SELECT 1 FROM logical_identity_keys_v2 k JOIN profile_links l ON l.user_id = @me AND l.verified_at IS NOT NULL AND length(l.url) - length(replace(l.url, '/', '')) = 3
  WHERE k.logical_item_id = li.id AND k.kind LIKE 'permalink%' AND instr(${naked('k.key')}, ${naked('l.url')}) = 1)`

// address: what came twice has the same one, as in numbers.ts.
export const ACTS_SQL = `
  SELECT mine.id AS post, a.does AS does, 'here' AS via, p.id AS id, CASE a.does WHEN 'rsvp' THEN ifnull(p.edited_at, p.created_at) ELSE p.created_at END AS arrived, about_key(ifnull(p.url, p.id)) AS address
    FROM ${ACTS_ON_MINE} CROSS JOIN posts p ON p.id = a.logical_item_id AND p.source = 'local' JOIN users u ON u.id = p.author_id
    WHERE ${MINE} AND ${ABOUT} AND ${BARE} AND p.author_id <> @me AND ${personVisibleSql('u')} AND NOT ${NAMES_ME('p.id')}
  UNION ALL
  SELECT mine.id, a.does, 'feed', li.id, ifnull(CASE a.does WHEN 'rsvp' THEN ${ANSWER_CHANGED_AT('mine.id')} END, ${since('li.created_at', TOLD_AT('mine.id'))}),
      about_key(ifnull((SELECT k.key FROM logical_identity_keys_v2 k WHERE k.logical_item_id = li.id AND k.kind LIKE 'permalink%' LIMIT 1), li.id))
    FROM ${ACTS_ON_MINE} CROSS JOIN logical_items_v2 li ON li.id = a.logical_item_id
    WHERE ${MINE} AND ${ABOUT} AND ${BARE} AND li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE} AND li.parent_logical_item_id IS NOT mine.id
      AND NOT ${NAMES_ME('li.id')} AND NOT ${FROM_OWN_SITE} AND li.id NOT IN (${cameBack('1')})
  UNION ALL
  SELECT mine.id, CASE w.kind WHEN 'reply' THEN 'rsvp' ELSE w.kind END, 'web', w.id, w.changed_at, about_key(w.page)
    FROM posts mine CROSS JOIN webmentions w ON w.post_id = mine.id
    WHERE ${MINE} AND w.state = 'shown' AND w.published_at <> '' AND NOT ${OWN_WEBSITE} AND (
      w.kind IN ('like', 'repost') AND NOT ${HIDDEN_BY_ADMIN} AND NOT ${ALSO_THERE}
      OR w.kind = 'bookmark' AND NOT ${STANDS_ELSEWHERE}
      OR w.kind = 'reply' AND ${ONLY_ANSWER} AND ${IS_EVENT} AND NOT ${HIDDEN_BY_ADMIN}) AND NOT ${CAME_BEFORE}
  UNION ALL
  SELECT mine.id, CASE a.kind WHEN 'share' THEN 'repost' ELSE 'like' END, 'there', a.id, ${since('a.changed_at', TOLD_BY_BRIDGE_AT)}, a.id
    FROM posts mine CROSS JOIN network_answers a ON a.post_id = mine.id
    WHERE ${MINE} AND a.kind IN ('like', 'share') AND ${shownSql('a', '@me')}`

// One line for each post and kind, by when the newest first came. With a lone MAX() or MIN(), SQLite takes the other columns from its row.
export const ACT_LINES_SQL = `SELECT post || ':' || does AS id, 6 AS kind, MAX(arrived) AS arrived, post, does, id AS newest
  FROM (SELECT post, does, id, MIN(arrived) AS arrived FROM (${ACTS_SQL}) GROUP BY post, does, address) GROUP BY post, does`

// What has words is an entry of its own, a part of WRITTEN in projector.ts. A like can get its words later: then it arrives with them.
// A changed answer is news: who makes the event must hear that somebody does not come after all.
// Gone through once, for it is asked with every page.
export const WORDED_SQL = `
  SELECT id, kind, arrived, sort_at FROM (
    WITH worded AS MATERIALIZED (SELECT a.logical_item_id AS id, a.does AS does, mine.id AS post FROM ${ACTS_ON_MINE} WHERE ${MINE} AND ${ABOUT} AND NOT (${BARE}))
    SELECT p.id AS id, 5 AS kind, ifnull(CASE worded.does WHEN 'rsvp' THEN p.edited_at ELSE (SELECT max(v.seen_at) FROM post_revisions v WHERE v.post_id = p.id AND v.content = '') END, p.created_at) AS arrived, p.published_at AS sort_at
      FROM worded CROSS JOIN posts p ON p.id = worded.id AND p.source = 'local' JOIN users u ON u.id = p.author_id
      WHERE p.author_id <> @me AND ${personVisibleSql('u')}
    UNION ALL
    SELECT li.id, 5, ${since('li.created_at', WORDS_TOLD_AT('worded.post'))}, li.timeline_sort_at
      FROM worded CROSS JOIN logical_items_v2 li ON li.id = worded.id
      WHERE li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE} AND NOT ${FROM_OWN_SITE} AND li.id NOT IN (${cameBack('1')}))`
