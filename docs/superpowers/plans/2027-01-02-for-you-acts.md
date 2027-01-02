# For you, the one place for interactions: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For you has one line for each post and kind of who liked, reposted or bookmarked it, or answered the event, an entry with its text for what has words, and members' bookmarks have a name under the post.

**Architecture:** a second list of SQL parts, `ACTS_SQL`, beside what For you reads today; the page reads both, the number in the menu and the apps only the first. Who it was comes from the code that makes the rows under a post.

**Tech stack:** core: SQLite, Hono. web: Svelte 5. No new package, no migration.

**Spec:** `docs/superpowers/specs/2027-01-02-for-you-acts-design.md` (rev 4). It wins over this plan where they differ; say so if you find that.

## Global constraints

- The number in the menu and the apps' Notifications count and show what somebody wrote: replies, mentions, changed events as today, and now what has words (a quote, a like with a few words). Never the lines. `countForYou` must not get slower.
- What may be seen is decided by the conditions that exist (`personVisibleSql`, `ORDINARY_ITEM_VISIBLE_SQL`, `REMOTE_VISIBLE`, `HIDDEN_BY_ADMIN`, `ALSO_THERE`, `STANDS_ELSEWHERE`, `ONLY_ANSWER`, `shownSql`, `cameBack`). Use them, write none anew.
- Never one's own: not by the member, not from their website, by webmention or feed.
- Nothing is told twice: what is a reply or a mention of the member in For you is not in a line too.
- How many bookmarked a post is still told nowhere at the button.
- `projectItem` is never called for a long list: it counts replies (5 s and 1.9 GB were measured elsewhere). For words and names use `gist`.
- Joins on `item_acts` from the member's posts say `INDEXED BY item_acts_about_idx`. Without it SQLite reads the whole table for each post where a few posts have most of the acts: 25 s were measured, in which core stands still.
- A GET changes nothing.
- Names and texts are strangers': plain text only.
- Core: no parameter properties, no enums, `.ts` in imports; routes by `.claude/skills/hono/SKILL.md`. Web: `design-system/rsc/MASTER.md`, no raw colours, 44px to press, works without JavaScript. Invoke `ui-ux-pro-max:ui-ux-pro-max` before UI work and `svelte-skills:svelte-runes` before Svelte.
- A page's `load` never returns a name that the layout's load has.
- Comments short, why and not what. Stage explicit paths. Commit messages end with "developed with the help of AI tools". No push.

## Files

| File | For |
|---|---|
| `core/src/logical/acts-for-you.ts` (new) | `ACTS_SQL`: one row for each doing |
| `core/src/logical/projector.ts` | `WRITTEN` (today's `FOR_YOU_SQL`), the page reads both |
| `core/src/logical/numbers.ts`, `going.ts` | bookmarks in the rows; whom to leave out |
| `core/src/api/rows-below.ts` (new) | the rows under a post with what networks add, for `/thread` and For you |
| `core/src/api/for-you-routes.ts` | the people of each line |
| `web/src/lib/{Faces,ActsLine}.svelte` (new), `Responders.svelte`, `logical-types.ts`, `logical-api.ts`, `routes/for-you/+page.svelte` | the line |

---

### Task 1: bookmarks under a post, and rows that leave somebody out

**Files:** modify `core/src/logical/numbers.ts`, `core/src/logical/going.ts`, `core/src/logical/store.ts`, `core/src/api/logical-routes/read.ts`; create `core/src/api/rows-below.ts`; tests: those that cover `rowsOf` and `goersOf` today (find them with `grep -rln "rowsOf\|goersOf\|rows:" core/test`).

**Produces:**
- `rowsOf(tx, id, publicUrl, only?: { kind: RowKind; leave: string; most: number }): Row[]` and `store.rowsOf(id, only?)`
- `goersOf(tx, id, publicUrl, leave?: string): Goer[]` and `store.goersOf(id, leave?)`
- `rows-below.ts`: `createRows({ store, networks }): { below(id: string, there: FromNetworks | null): Row[]; one(id: string, kind: RowKind, leave: string, newest: string): Row | null }`

- [ ] **Step 1: failing tests**
  - A member bookmarks a post of another: the row `bookmark` under the post has their name and `count: 1`; one who waits for approval is not in it; `POST /numbers` still has no number of bookmarks. A bookmark by feed is in the row too.
  - `rowsOf(id, { kind: 'like', leave: 'paul', most: 20 })`, liked by paul, ann, and by webmention from paul's own verified site and from another: only ann and the other, `count: 2`. Without `only` all four, as today.
  - A like by feed from paul's own site is left out too, and with `only` whoever is an entry already: with words, or naming the member.
  - 600 likes by feed: `gist` is used and not `projectItem`.
  - `interactions.test.ts`, "…members' bookmarks are told to nobody", changes on purpose: the names stand there now, and no number at the button.
  - `goersOf(id, 'paul')`: the event's author is not in it, nor an answer from their site.
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** In `numbers.ts`:

```ts
// What not to tell a member of: their own, by who wrote it and by the websites that are proven theirs, and what For you has as an entry already.
export interface Leave { id: string; sites: Set<string>; named: Set<string> }
export function leaving(tx: ReadTx, id: string): Leave {
  const links = tx.prepare(`SELECT url FROM profile_links WHERE user_id = ? AND verified_at IS NOT NULL`).pluck().all(id) as string[]
  const named = tx.prepare(`SELECT logical_item_id FROM mentions WHERE user_id = ? AND gone = 0`).pluck().all(id) as string[]
  return { id, sites: new Set(links.filter(isFront).map(siteOf)), named: new Set(named) }
}
```

  `isFront` moves from `going.ts` to `webmentions/rules.ts` beside `siteOf` (check first that no cycle comes of it), for both. `BY_FEED` gets `'bookmark'`. `gather(tx, key, post, leave?: Leave)`: in the loop over `rows` only `a.does === 'rsvp'` is skipped, no longer bookmarks, and with `leave` one of their own, with words, or in `named`;
  `BY_FEED` rows (which select `a.words` too) in the same way or with an `address` on one of `leave.sites`, and webmentions whose `site` is one, are skipped. `ByFeed.does` is then `Counted | 'quote' | 'bookmark'`. `count` reads `rows`, not `seen`, for `mine`, so it stays as it is: check that `numbersOf` gives the same as before.
  `rowsOf` with `only`: gathers with `leaving(tx, only.leave)`, keeps that one kind, and cuts to `most` **before** `somebody` is called. In its branch for feeds `somebody` reads `gist` (`by`, `address`) in place of `projectItem`, for the rows under a post too.
  The comment "Members' bookmarks are not in it" and that of `HERE` change: the number is told to nobody, the names stand under the post.
  In `going.ts` the same `Leave` takes out members by id (`HERE` selects `p.author_id`), feed items and webmentions by site, what is `named` or has words, and webmentions with `content <> ''`, which are replies.
  `rows-below.ts` gets `rowsBelow` from `read.ts` as `below`, unchanged, and:

```ts
  // newest: kept among them, for the sentence names them.
  one(id, kind, leave, newest) {
    const there = kind === 'like' || kind === 'repost' ? networks?.fromNetworks(id) ?? null : null
    const row = merge(store.rowsOf(id, { kind, leave, most: 20 }), there).find((r) => r.kind === kind && r.people.length)
    if (!row) return null
    const first = row.people.slice(0, 20), named = row.people.find((p) => p.name === newest)
    return { ...row, people: !named || first.includes(named) ? first : [...first.slice(0, 19), named] }
  }
```
  where `merge` is the part of `rowsBelow` that adds the networks' lines; lines of another kind than asked must not come in.
- [ ] **Step 4:** the tests, all tests that name `rowsOf`, `numbersOf`, `goersOf`, `/thread`, and `npx tsc --noEmit`.
- [ ] **Step 5:** commit: `feat(core): who bookmarked a post stands under it`

---

### Task 2: the lines in For you

**Files:** create `core/src/logical/acts-for-you.ts`; modify `core/src/logical/projector.ts`, `core/src/logical/store.ts`, `core/src/api/for-you-routes.ts`, `core/src/api/app.ts`; tests `core/test/for-you.test.ts`, `core/test/for-you-acts.test.ts` (new), the test of Microsub.

**Consumes:** `rows.one`, `goersOf(id, leave)` of Task 1.
**Produces:** in `GET /me/for-you` the entry

```ts
{ why: 'acts', arrivedAt, item: null, response: null, there: null, yours,
  acts: { does: 'like' | 'repost' | 'bookmark' | 'rsvp', newest: string, count: number, people: Somebody[], said?: { yes: number; maybe: number; no: number } } }
```
the entry `{ why: 'act', item, yours: null, act: { does } }` for what has words, and for the worker of notifications, later: `ACTS_SQL` with the columns `post, does, via, id, arrived`.

- [ ] **Step 1: failing tests** in `for-you-acts.test.ts`, with the helpers of `for-you.test.ts` (move them to `core/test/for-you-helper.ts` if both need them):
  - Each source gives its line: a member; a feed; a webmention; Mastodon and Bluesky (as the test "answers from other networks" there sets them up). For each of like, repost, bookmark, and `rsvp` on an event of one's own.
  - Three likes at minutes 1, 9 and 5: one line, `arrivedAt` minute 9, `newest` its person. A fourth one brings it above a reply of minute 10.
  - Not there: one's own; from one's own site by webmention and by feed; somebody who waits; a hidden or blocked one; a webmention that waits; a taken back one; an `rsvp` to a post that is no event; a like of one's own like without words.
  - **With words**, from here and by feed: a quote, an answer to an event, a like: an entry `act` with its item, in the number, in Microsub, and in no line, also when somebody else then does the same without words. A quote that names the member is a mention only. By webmention an answer with words is a reply, as today, and in no line, also when another person answers after it.
  - A quote by feed plus its webmention, and an answer with words by feed plus its webmention: one entry, number 1.
  - What is there by feed already does not wait as a webmention, neither in the list nor in the number; when the feed's is gone it waits. `webmention-both-ends.test.ts`, "likes, reposts, bookmarks and quotes… feed first", changes on purpose.
  - **One doing by two ways:** ann likes here and her website's copy comes by webmention 28 minutes later: one line, `newest` Ann, `arrivedAt` of the first. By feed and by webmention with another name: the name and the picture are of the same person.
  - An item hidden by an admin, and one of a blocked source: in neither.
  - An error while the people of one line are read: the page comes without that line.
  - `countForYou` is the same with and without them. `asOf` is that of the newest entry also if that is a line; after `markForYouSeen` with it nothing is new.
  - 31 entries of both sorts over two pages: no gap, none twice, as the test there does it.
  - Microsub's Notifications for a member with likes: 200, no line in it, `unread` and the paging as without them.
  - `events-making.test.ts`, "an answer from elsewhere waits…" and "another date…", change on purpose: the author now has news of the answer.
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** `acts-for-you.ts`:

```ts
// Who liked, reposted or bookmarked a post of the member @me without words, or answered their event: one row for each, for For you and the
// notifications. via: where it came from, which says what `id` is of. What may be seen is decided by the conditions that the rows under
// a post have (numbers.ts, going.ts, networks/shown.ts).
import { cameBack } from '../networks/own-site.ts'
import { shownSql } from '../networks/shown.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { ALSO_THERE, CAME_BEFORE, HIDDEN_BY_ADMIN, ONLY_ANSWER, OWN_WEBSITE, STANDS_ELSEWHERE } from '../webmentions/seen-by-feed.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'

// Without words it is no post to like.
const MINE = `mine.author_id = @me AND mine.source = 'local' AND mine.url IS NOT NULL AND NOT EXISTS (SELECT 1 FROM item_acts x WHERE x.logical_item_id = mine.id AND x.words = 0)`
const IS_EVENT = `EXISTS (SELECT 1 FROM post_events e WHERE e.post_id = mine.id)`
const ABOUT = `a.does IN ('like', 'repost', 'quote', 'bookmark', 'rsvp') AND (a.does <> 'rsvp' OR ${IS_EVENT})`
// From the member's posts, never through all acts: where few posts have most of them SQLite would choose that.
const ACTS_ON_MINE = `posts mine CROSS JOIN item_acts a INDEXED BY item_acts_about_idx ON a.about_key = about_key(mine.url)`
// That is an entry of its own.
const NAMES_ME = (id: string): string => `EXISTS (SELECT 1 FROM mentions m WHERE m.logical_item_id = ${id} AND m.user_id = @me AND m.gone = 0)`
const naked = (url: string): string => `replace(replace(replace(${url}, 'https://', ''), 'http://', ''), 'www.', '')`
// By feed from the member's own website: a link to its front page is proven, and the address begins with it.
const FROM_OWN_SITE = `EXISTS (SELECT 1 FROM logical_identity_keys_v2 k JOIN profile_links l ON l.user_id = @me AND l.verified_at IS NOT NULL AND length(l.url) - length(replace(l.url, '/', '')) = 3
  WHERE k.logical_item_id = li.id AND k.kind = 'permalink' AND instr(${naked('k.key')}, ${naked('l.url')}) = 1)`

export const ACTS_SQL = `
  SELECT mine.id AS post, a.does AS does, 'here' AS via, p.id AS id, CASE a.does WHEN 'rsvp' THEN ifnull(p.edited_at, p.created_at) ELSE p.created_at END AS arrived
    FROM ${ACTS_ON_MINE} CROSS JOIN posts p ON p.id = a.logical_item_id AND p.source = 'local' JOIN users u ON u.id = p.author_id
    WHERE ${MINE} AND ${ABOUT} AND a.words = 0 AND p.author_id <> @me AND ${personVisibleSql('u')} AND NOT ${NAMES_ME('p.id')}
  UNION ALL
  SELECT mine.id, a.does, 'feed', li.id, li.created_at
    FROM ${ACTS_ON_MINE} CROSS JOIN logical_items_v2 li ON li.id = a.logical_item_id
    WHERE ${MINE} AND ${ABOUT} AND a.words = 0 AND li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE} AND li.parent_logical_item_id IS NOT mine.id
      AND NOT ${NAMES_ME('li.id')} AND NOT ${FROM_OWN_SITE} AND li.id NOT IN (${cameBack('1')})
  UNION ALL
  SELECT mine.id, CASE w.kind WHEN 'reply' THEN 'rsvp' ELSE w.kind END, 'web', w.id, w.changed_at
    FROM posts mine CROSS JOIN webmentions w ON w.post_id = mine.id
    WHERE ${MINE} AND w.state = 'shown' AND w.published_at <> '' AND NOT ${OWN_WEBSITE} AND (
      w.kind IN ('like', 'repost') AND NOT ${HIDDEN_BY_ADMIN} AND NOT ${ALSO_THERE}
      OR w.kind = 'bookmark' AND NOT ${STANDS_ELSEWHERE}
      OR w.kind = 'reply' AND ${ONLY_ANSWER} AND ${IS_EVENT} AND NOT ${HIDDEN_BY_ADMIN}) AND NOT ${CAME_BEFORE}
  UNION ALL
  SELECT mine.id, CASE n.kind WHEN 'share' THEN 'repost' ELSE 'like' END, 'there', n.id, n.changed_at
    FROM posts mine CROSS JOIN network_answers n ON n.post_id = mine.id
    WHERE ${MINE} AND n.kind IN ('like', 'share') AND ${shownSql('n', '@me')}`

// One line for each post and kind. With a lone MAX(), SQLite takes via and id from its row: the newest.
export const ACT_LINES_SQL = `SELECT post || ':' || does AS id, 6 AS kind, MAX(arrived) AS arrived, post, does, via, id AS newest FROM (${ACTS_SQL}) GROUP BY post, does`
```

  and, for `WRITTEN`, what has words (kind 5):

```ts
export const WORDED_SQL = `
  SELECT p.id AS id, 5 AS kind, p.created_at AS arrived, p.published_at AS sort_at
    FROM ${ACTS_ON_MINE} CROSS JOIN posts p ON p.id = a.logical_item_id AND p.source = 'local' JOIN users u ON u.id = p.author_id
    WHERE ${MINE} AND ${ABOUT} AND a.words = 1 AND p.author_id <> @me AND ${personVisibleSql('u')}
  UNION ALL
  SELECT li.id, 5, li.created_at, li.timeline_sort_at
    FROM ${ACTS_ON_MINE} CROSS JOIN logical_items_v2 li ON li.id = a.logical_item_id
    WHERE ${MINE} AND ${ABOUT} AND a.words = 1 AND li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE} AND NOT ${FROM_OWN_SITE} AND li.id NOT IN (${cameBack('1')})`
```
  It is one more part inside `WRITTEN`, whose `MIN(kind)` leaves one that is a reply or a mention too as that. Its `yours` is null: `Post.svelte` draws the post it is about by itself (`AboutCard`).

  In `seen-by-feed.ts`, beside `SEEN_BY_FEED`, which knows only what hangs in the same conversation:

```ts
// The same doing is here already: made here, or come by feed. A webmention knows no quotes, and calls one a mention.
export const CAME_BEFORE = `(${madeHere('w.page')} IS NOT NULL OR ${copyWhere(`li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE}
  AND EXISTS (SELECT 1 FROM item_acts o WHERE o.logical_item_id = li.id AND o.about_key = about_key((SELECT url FROM posts WHERE id = w.post_id))
    AND o.does = CASE w.kind WHEN 'reply' THEN 'rsvp' WHEN 'mention' THEN 'quote' ELSE w.kind END)`)})`
```
  It is also in the webmention part of `WRITTEN`, and in `webmentions/store.ts` for the state `waiting` of `list`, `countWaiting` and `roomToWait`. In those three a webmention from a bridge is left out too while the same one waits in `network_answers` (the condition of `ALSO_THERE` with `a.state = 'waiting'`, if the member's mode is not `off`).
  `OWN_WEBSITE` moves there from `projector.ts`.

  `projector.ts`: `FOR_YOU_SQL` is renamed `WRITTEN` (its two parts on posts of members, replies and mentions, get `JOIN users u` and `personVisibleSql('u')`; the one on replies says `posts p INDEXED BY posts_parent_idx`, since with statistics of all tables SQLite read all posts for each of one's own: 2.4 s, then 0.8 s); `countForYou` reads it alone. `projectForYou` gets `acts?: boolean` in its input; with it the rows are

```sql
SELECT id, kind, arrived, sort_at, NULL AS post, NULL AS does, NULL AS via, NULL AS newest FROM (WRITTEN)
UNION ALL SELECT id, kind, arrived, arrived, post, does, via, newest FROM (ACT_LINES_SQL)
```
  with the same cursor and order around it. A row of kind 6 becomes `{ why: 'acts', …, yours: startOf(tx, r.post), acts: { does: r.does, newest: nameOf(tx, r.via, r.newest) } }`, where `nameOf` reads `users.display_name`, `gist`, `webmentions.author_name` (else `site`) or `network_answers.name` (else `handle`).
  `store.ts`: `start` is added to these entries as to the others that have `yours`.
  `for-you-routes.ts` asks with `acts: true` and adds the people, outside of the snapshot as `/thread` does: for `rsvp` from `goersOf(post, me)` as `Somebody` (a member's picture is their avatar's address, as `somebody` makes it) with `said` (an answer "interested" counts as maybe), for the others `rows.one(post, does, me, newest)`. A line without people is left out, and one whose people could not be read, with the error in the log: it must not take the page down.
  Microsub asks without `acts`; an entry `act` has an `item` and needs nothing new there.
- [ ] **Step 4:** the tests, all of `for-you`, `microsub`, `webmention*`, `network*`, `events*`, `interactions`, `npx tsc --noEmit`.
- [ ] **Step 5: measure**, in a script outside the repo: a member with 2,000 posts, 20,000 acts of members and 2,000 webmentions: `countForYou` before (commit before this plan) and after; `projectForYou` first page; the route. Three times: evenly spread; **all 20,000 acts on 2 posts**; 600 likes by feed and an event with 200 answers by feed. With `PRAGMA optimize` run before, as core does when it opens.
  Known from trials: spread evenly the lines take 36 to 91 ms, and the number 8 ms; with all acts on 2 posts the lines 211 to 257 ms and the number 263 to 314 ms, against 237 to 354 ms today. So the last case may come to 500 ms for the page, which opens seldom; that is accepted, the number must not get slower. Measure on a copy made by the script, never on a live site. Write the numbers into the report. Over 300 ms for the page with acts spread evenly, or over 600 ms with all on 2 posts: say so before going on.
- [ ] **Step 6:** commit: `feat(core): likes, reposts, bookmarks and answers to events in For you`

---

### Task 3: the line on the page

**Files:** create `web/src/lib/Faces.svelte`, `web/src/lib/ActsLine.svelte`; modify `web/src/lib/Responders.svelte`, `web/src/lib/types.ts`, `web/src/lib/logical-types.ts`, `web/src/lib/logical-api.ts`, `web/src/routes/for-you/+page.svelte`, `web/src/routes/for-you/for-you.test.ts`, the test of Responders.

**Consumes:** the entry of Task 2.

- [ ] **Step 1: failing tests** in `for-you.test.ts`: an entry `why: 'acts'` shows
  - "**Jane** liked", "**Jane** and 1 other liked", "**Jane** and 4 others liked" for count 1, 2, 5; the words reposted, bookmarked; for `rsvp` "**Jane** and 2 others answered" and "2 go, 1 perhaps"; parts that are 0 are left out, "1 does not go";
  - the pictures with their links, one's own post with "You" and its link, "new" only if it arrived after `since`, the same in each of the five views;
  - an entry `why: 'act'`: the post with its words, and "Quoted your post", "Answered your event", "Liked your post", "Reposted your post", "Bookmarked your post"; one's own post is there once;
  - "Your post" and not "In reply to You" for screen readers, in a line and in an entry `act`;
  - a name `<b>x</b>` as text; an entry whose `acts` has another shape is a contract error, as others are;
  - the sentence for an empty page: "Nothing here yet. When somebody mentions you, or answers or likes one of your posts, you find it here."
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** `Faces.svelte` gets the `ul` of pictures of one row out of `Responders.svelte` (`face`, `more`, `href`, `rel`, `placeOf`, `authorOf` and their styles), with `{ people, count }: { people: Somebody[]; count: number }`; `Responders.svelte` uses it and looks as before.
  `ActsLine.svelte`: `{ acts, why: { isNew }, arrivedAt, own }: …`, an `<li class="post acts">` with the icon of the kind (`like`, `repost`, `bookmark`, and for `rsvp` the one of the type RSVP), the sentence, the time, `Faces`, and `own`, a snippet: the page gives its `said`, which is `Answered` with `you`. `Answered.svelte` gets `said = 'In reply to'`, its hidden words; here they are "Your post:".
  It has no actions and no page of its own. The same in all views; in `cards` and `rich` it takes the whole width if the grid allows it: see how `timeline-empty` or a banner does that, and choose what stands best at 390 and 1280 px. Order in the page: sentence, people, own post.
  `logical-types.ts`: `ForYouEntryDto` gets the variant with `acts`; `asForYou` checks it with the validator that `rowsOf` uses for people. `logical-api.ts` passes `acts` on. In `+page.svelte` the key of the `{#each}` is `acts ? `${yours?.id}:${acts.does}` : …`.
- [ ] **Step 4:** all web tests, `npm run check`.
- [ ] **Step 5:** commit: `feat(web): who liked, reposted, bookmarked or answered, in For you`

---

### Task 4: what waits, in For you

**Files:** modify `core/src/networks/store.ts` (`countWaiting(memberId)`), `core/src/api/app.ts` (`/me`), `web/src/routes/for-you/+page.server.ts`, `web/src/routes/for-you/+page.svelte`, `web/src/lib/ResponseList.svelte`, `web/src/lib/responses.ts`, `web/src/routes/+layout.svelte`, `web/src/lib/api.ts` if needed; tests `core/test/` of networks and `/me`, `web/src/routes/for-you/for-you.test.ts`, `web/src/routes/layout.render.test.ts`, those of `ResponseList`.

**Consumes:** `loadResponses`, `makeResponseActions` (`lib/server/response-actions.ts`), `getMyAnswers` (`lib/api.ts`), `onAnswer` (`lib/server/networks.ts`).
**Produces:** page data `waits: { web: ListedResponse[]; there: Listed[]; count: number; reach: Reach } | null`; `reachOf(settings)` in `lib/responses.ts`, for both pages; `me.waitingResponses` over both sources.

- [ ] **Step 1: failing tests**
  - 1 waits, approve it from For you: the number is 0 and the entry stands below, marked new; the address is still `/for-you`.
  - core: `/me` counts held answers of networks with what waits from websites; not while the mode is `off`; not those of others.
  - web, `load`: on the first page `waits` has at most 5 of each and the whole number; not on older pages; null for nothing; if one of the two lists does not come, the other and the rest of the page do.
  - page: the heading with the number, above the entries; the buttons Approve, Hide and Block; the sentence what Approve does; no `<img>` in that part, and for websites no `<a>` to the sender; only network answers wait: no "Nothing is waiting."; "All 12 that wait" with `/settings/moderation?state=waiting`; none of it without `waits`.
  - `?/act` and `?/answer` on `/for-you` do what they do in the settings, and a form without JavaScript comes back to `/for-you` with what was done; that is said once, also when nothing waits any more, and there is one element with the id `said`.
  - header: no link "Interactions"; the number 5 for 3 new and 2 that wait, label "For you, 3 new, 2 waiting"; only the part that is not 0 in the label; 99+.
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** `countWaiting` in `networks/store.ts` uses the conditions of `listOwn(memberId, 'waiting')` (`STATE`, `HAS_WORDS`) with `takesAnswers(memberId)` of `shown.ts`, so it is 0 with the mode `off` and for somebody who is not approved; in `/me` it is added to that of the webmentions, 0 if it fails, as a number in the menu must not take a page down (see `forYouNew`).
  `load` asks for both lists and `getResponseSettings` with `Promise.allSettled` beside For you, only without `before`. The settings give `reach` and, in `waiting`, the whole number of those from websites. `loadResponses` is called with `{ state: 'waiting' }` and cut to 5. `there` only if its `mode` is not `off`.
  No check of who it is, and no `parent()`: that would run this `load` again after `app:me` and take the marks away. Core refuses a guest, and a refused list is left out; only `getForYou` leads to the login, as today.
  `ResponseList.svelte` gets `bare = false`: without its tabs, its paging, its own `Said` and the words for an empty list; the explanation of Approve stays. Its forms then post to `?/act#said`, without `place()`: another query would make SvelteKit go to another page.
  `+page.svelte`: one `Said` above everything, outside of the section, for the answers of both (`form` with `at`, and `form.there`); the page's own error line only for a `form` without `at`. Then `<section class="waits" aria-labelledby=…>` with `h2`, `ResponseList bare` if `waits.web.length`, `AnswerList state="waiting" action="?/answer"` if `waits.there.length`, the link.
  The body of `afterNavigate` becomes a function `see()`, called there and after each `act` or `answer` that worked, since reloading the data is no navigation; `opened` keeps the marks.
- [ ] **Step 4:** the tests, all web tests, core's of networks, `/me` and webmentions, both type checks.
- [ ] **Step 5:** commit: `feat: what waits for approval stands in For you`

---

### Task 5: Settings > Moderation

**Files:** move `web/src/routes/settings/interactions/` to `web/src/routes/settings/moderation/`; create `web/src/routes/settings/interactions/+page.server.ts` and `+page.svelte` as `settings/responses` has them; modify `settings/responses/+page.server.ts`, `routes/responses/+page.server.ts`, `settings/+layout.svelte`, `settings/networks/+page.{svelte,server.ts}`, `lib/server/networks.ts`, `lib/responses.ts` (comment); tests: those of the two pages, `tabs.test.ts`.

- [ ] **Step 1: failing tests:** the three old addresses lead to `/settings/moderation` with their query (308); the tab "Moderation (2)" in place of "Interactions"; the page has both choices, both lists, senders and blocked people; the networks part is null for a member without connection and history, as today; each of its forms (`mode`, `answer`, `lift`) works there; Settings > Other networks has none of it and one line that leads to Moderation.
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** The `load` asks for the lists and settings of the websites and `getMyAnswers`; an error for the networks part leaves that part out and says so, and the rest stands; for somebody who waits for approval the part is null without an error. Whether there is a connection it reads from `me.networks`, **not** from `connections()`: that sends the key which opens the member's accounts, and this page has no need of it (CLAUDE.md, `x-rsc-unlock`). The actions of the networks part are `modeThere`, `answer`, `lift` (`mode` is that of the websites). `ThereSaid.at` becomes `'list' | 'mode'` and `saveMode` answers with `'mode'`, so "Saved." stands at the choice. "Under Other networks it can be shown again" and "…the block can be lifted" name Settings, Moderation for a member, and stay as they are for an admin, whose page keeps its name. The four headings of the spec, §5, in its order. Nothing in core changes.
  Look for the words in the interface that send people to the old places (`grep -rn "Settings, Interactions\|Settings > Interactions\|Other networks"`), and for mails of core that name them.
- [ ] **Step 4:** all web tests, `npm run check`.
- [ ] **Step 5:** commit: `feat(web): Settings > Moderation, for websites and networks`

---

### Task 6: words, and trying it

**Files:** `docs/guide/using.md`, `CLAUDE.md`, `design-system/rsc/MASTER.md`.

- [ ] `using.md`: what For you shows, and that what has words stands there with its text and counts, and the lines do not raise the number; "Who bookmarked a post here is told to nobody." becomes "Who bookmarked it stands there too; the button shows no number."; apps see what has words, never the lines.
- [ ] `CLAUDE.md`: "how many bookmarked is told to nobody" stays, with "who did stands under the post and in the author's For you"; For you: `WRITTEN` is what somebody wrote, and the only part that the number and the apps read; `ACTS_SQL` the rest.
- [ ] `using.md`, all places that name Settings > Interactions or moderation under Other networks; where one approves. `CLAUDE.md`: what waits is in For you, and its number; the two moderations stay separate in core. `MASTER.md`: the line in For you, the part "Waiting for your OK", the page Moderation.
- [ ] In Chrome, built app, at 390 × 844 and 1280: two members; like, repost, quote, bookmark, answer to an event; the page in all five views, light and dark; the number in the menu before and after; the rows under the post with the bookmark; without JavaScript. An interaction from a website that waits and a held answer: approve one, hide one, block one, from For you, and see the number. Settings > Moderation. Pictures of it for rmdes.
- [ ] All tests of core (in parts, one after the other) and web, both type checks.
- [ ] Commit: `docs: For you as the one place, Settings > Moderation`

### Afterwards

Review of the whole branch, `/ponytail-review`. Then ask the other session, then rmdes, naming commit and sites. Then the plan for notifications, which reads `WRITTEN` and `ACTS_SQL`.

## The spec, point by point

| Spec | Task |
|---|---|
| §1 two lists, sources, never one's own, twice, number, apps | 1, 2 |
| §2 the answer of core, bookmarks under the post | 1, 2 |
| §3 the line | 3 |
| §4 what waits, one number | 4 |
| §5 Settings > Moderation | 5 |
| §6 documentation | 6 |
| §7 tests, measuring | all |
