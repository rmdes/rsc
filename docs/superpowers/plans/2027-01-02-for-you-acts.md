# Likes, reposts, bookmarks and answers in For you: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For you has one line for each post and kind of who liked, reposted, quoted or bookmarked it, or answered the event, and members' bookmarks have a name under the post.

**Architecture:** a second list of SQL parts, `ACTS_SQL`, beside what For you reads today; the page reads both, the number in the menu and the apps only the first. Who it was comes from the code that makes the rows under a post.

**Tech stack:** core: SQLite, Hono. web: Svelte 5. No new package, no migration.

**Spec:** `docs/superpowers/specs/2027-01-02-for-you-acts-design.md` (rev 2). It wins over this plan where they differ; say so if you find that.

## Global constraints

- The number in the menu and the apps' Notifications count and show only replies, mentions and changed events, as today. `countForYou` must not get slower.
- What may be seen is decided by the conditions that exist (`personVisibleSql`, `ORDINARY_ITEM_VISIBLE_SQL`, `REMOTE_VISIBLE`, `HIDDEN_BY_ADMIN`, `ALSO_THERE`, `STANDS_ELSEWHERE`, `ONLY_ANSWER`, `shownSql`, `cameBack`). Use them, write none anew.
- Never one's own: not by the member, not from their website, by webmention or feed.
- Nothing is told twice: what is a reply or a mention of the member in For you is not in a line too.
- How many bookmarked a post is still told nowhere at the button.
- `projectItem` is never called for a long list: it counts replies (5 s and 1.9 GB were measured elsewhere). For words and names use `gist`.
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
- `rows-below.ts`: `createRows({ store, networks }): { below(id: string, there: FromNetworks | null): Row[]; one(id: string, kind: RowKind, leave: string): Row | null }`

- [ ] **Step 1: failing tests**
  - A member bookmarks a post of another: the row `bookmark` under the post has their name and `count: 1`; one who waits for approval is not in it; `POST /numbers` still has no number of bookmarks. A bookmark by feed is in the row too.
  - `rowsOf(id, { kind: 'like', leave: 'paul', most: 20 })`, liked by paul, ann, and by webmention from paul's own verified site and from another: only ann and the other, `count: 2`. Without `only` all four, as today.
  - A like by feed from paul's own site is left out too.
  - `goersOf(id, 'paul')`: the event's author is not in it, nor an answer from their site.
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** In `numbers.ts`:

```ts
// Whom not to tell of: a member, and what stands on the websites that are proven theirs.
export interface Leave { id: string; sites: Set<string> }
export function leaving(tx: ReadTx, id: string): Leave {
  const links = tx.prepare(`SELECT url FROM profile_links WHERE user_id = ? AND verified_at IS NOT NULL`).pluck().all(id) as string[]
  return { id, sites: new Set(links.filter(isFront).map(siteOf)) }
}
```

  `isFront` moves from `going.ts` to `webmentions/rules.ts` beside `siteOf` (check first that no cycle comes of it), for both. `BY_FEED` gets `'bookmark'`. `gather(tx, key, post, leave?: Leave)`: in the loop over `rows` only `a.does === 'rsvp'` is skipped, no longer bookmarks, and one with `a.authorId === leave?.id`;
  `BY_FEED` rows whose `address` is on one of `leave.sites` and webmentions whose `site` is one are skipped. `ByFeed.does` is then `Counted | 'quote' | 'bookmark'`. `count` reads `rows`, not `seen`, for `mine`, so it stays as it is: check that `numbersOf` gives the same as before.
  `rowsOf` with `only`: gathers with `leaving(tx, only.leave)`, keeps that one kind, and cuts to `most` **before** `somebody` is called.
  The comment "Members' bookmarks are not in it" and that of `HERE` change: the number is told to nobody, the names stand under the post.
  In `going.ts` the same `Leave` takes out members by id (`HERE` selects `p.author_id`), feed items and webmentions by site.
  `rows-below.ts` gets `rowsBelow` from `read.ts` as `below`, unchanged, and:

```ts
  one(id, kind, leave) {
    const there = kind === 'like' || kind === 'repost' ? networks?.fromNetworks(id) ?? null : null
    return merge(store.rowsOf(id, { kind, leave, most: 20 }), there).find((r) => r.kind === kind && r.people.length) ?? null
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
  acts: { does: 'like' | 'repost' | 'quote' | 'bookmark' | 'rsvp', newest: string, count: number, people: Somebody[], said?: { yes: number; maybe: number; no: number } } }
```
and for the worker of notifications, later: `ACTS_SQL` with the columns `post, does, via, id, arrived`.

- [ ] **Step 1: failing tests** in `for-you-acts.test.ts`, with the helpers of `for-you.test.ts` (move them to `core/test/for-you-helper.ts` if both need them):
  - Each source gives its line: a member; a feed; a webmention; Mastodon and Bluesky (as the test "answers from other networks" there sets them up). For each of like, repost, quote, bookmark, and `rsvp` on an event of one's own.
  - Three likes at minutes 1, 9 and 5: one line, `arrivedAt` minute 9, `newest` its person. A fourth one brings it above a reply of minute 10.
  - Not there: one's own; from one's own site by webmention and by feed; somebody who waits; a hidden or blocked one; a webmention that waits; a taken back one; an `rsvp` to a post that is no event; a like of one's own like without words.
  - A quote that names the member is a mention only. An answer with words to an event, which is a reply, is a reply only, from here, by feed and by webmention.
  - `countForYou` is the same with and without them. `asOf` is that of the newest entry also if that is a line; after `markForYouSeen` with it nothing is new.
  - 31 entries of both sorts over two pages: no gap, none twice, as the test there does it.
  - Microsub's Notifications for a member with likes: 200, no line in it, `unread` and the paging as without them.
  - A like by feed and by webmention: `count: 1`.
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** `acts-for-you.ts`:

```ts
// Who liked, reposted, quoted or bookmarked a post of the member @me, or answered their event: one row for each, for For you and the
// notifications. via: where it came from, which says what `id` is of. What may be seen is decided by the conditions that the rows under
// a post have (numbers.ts, going.ts, networks/shown.ts).
import { cameBack } from '../networks/own-site.ts'
import { shownSql } from '../networks/shown.ts'
import { personVisibleSql } from '../storage/person-visible.ts'
import { ALSO_THERE, HIDDEN_BY_ADMIN, ONLY_ANSWER, OWN_WEBSITE, STANDS_ELSEWHERE } from '../webmentions/seen-by-feed.ts'
import { ORDINARY_ITEM_VISIBLE_SQL, REMOTE_VISIBLE } from './item-visible.ts'

// Without words it is no post to like.
const MINE = `mine.author_id = @me AND mine.source = 'local' AND mine.url IS NOT NULL AND NOT EXISTS (SELECT 1 FROM item_acts x WHERE x.logical_item_id = mine.id AND x.words = 0)`
const IS_EVENT = `EXISTS (SELECT 1 FROM post_events e WHERE e.post_id = mine.id)`
const ABOUT = `a.does IN ('like', 'repost', 'quote', 'bookmark', 'rsvp') AND (a.does <> 'rsvp' OR ${IS_EVENT})`
// That is an entry of its own.
const NAMES_ME = (id: string): string => `EXISTS (SELECT 1 FROM mentions m WHERE m.logical_item_id = ${id} AND m.user_id = @me AND m.gone = 0)`
const naked = (url: string): string => `replace(replace(replace(${url}, 'https://', ''), 'http://', ''), 'www.', '')`
// By feed from the member's own website: a link to its front page is proven, and the address begins with it.
const FROM_OWN_SITE = `EXISTS (SELECT 1 FROM logical_identity_keys_v2 k JOIN profile_links l ON l.user_id = @me AND l.verified_at IS NOT NULL AND length(l.url) - length(replace(l.url, '/', '')) = 3
  WHERE k.logical_item_id = li.id AND k.kind = 'permalink' AND instr(${naked('k.key')}, ${naked('l.url')}) = 1)`

export const ACTS_SQL = `
  SELECT mine.id AS post, a.does AS does, 'here' AS via, p.id AS id, CASE a.does WHEN 'rsvp' THEN ifnull(p.edited_at, p.created_at) ELSE p.created_at END AS arrived
    FROM posts mine CROSS JOIN item_acts a ON a.about_key = about_key(mine.url) CROSS JOIN posts p ON p.id = a.logical_item_id AND p.source = 'local' JOIN users u ON u.id = p.author_id
    WHERE ${MINE} AND ${ABOUT} AND p.author_id <> @me AND ${personVisibleSql('u')} AND p.in_reply_to_post_id IS NOT mine.id AND NOT ${NAMES_ME('p.id')}
  UNION ALL
  SELECT mine.id, a.does, 'feed', li.id, li.created_at
    FROM posts mine CROSS JOIN item_acts a ON a.about_key = about_key(mine.url) CROSS JOIN logical_items_v2 li ON li.id = a.logical_item_id
    WHERE ${MINE} AND ${ABOUT} AND li.origin = 'remote' AND ${ORDINARY_ITEM_VISIBLE_SQL} AND ${REMOTE_VISIBLE} AND li.parent_logical_item_id IS NOT mine.id
      AND NOT ${NAMES_ME('li.id')} AND NOT ${FROM_OWN_SITE} AND li.id NOT IN (${cameBack('1')})
  UNION ALL
  SELECT mine.id, CASE w.kind WHEN 'reply' THEN 'rsvp' ELSE w.kind END, 'web', w.id, w.changed_at
    FROM posts mine CROSS JOIN webmentions w ON w.post_id = mine.id
    WHERE ${MINE} AND w.state = 'shown' AND w.published_at <> '' AND NOT ${OWN_WEBSITE} AND (
      w.kind IN ('like', 'repost') AND NOT ${HIDDEN_BY_ADMIN} AND NOT ${ALSO_THERE}
      OR w.kind = 'bookmark' AND NOT ${STANDS_ELSEWHERE}
      OR w.kind = 'reply' AND ${ONLY_ANSWER} AND ${IS_EVENT} AND NOT ${HIDDEN_BY_ADMIN})
  UNION ALL
  SELECT mine.id, CASE n.kind WHEN 'share' THEN 'repost' ELSE 'like' END, 'there', n.id, n.changed_at
    FROM posts mine CROSS JOIN network_answers n ON n.post_id = mine.id
    WHERE ${MINE} AND n.kind IN ('like', 'share') AND ${shownSql('n', '@me')}`

// One line for each post and kind. With a lone MAX(), SQLite takes via and id from its row: the newest.
export const ACT_LINES_SQL = `SELECT post || ':' || does AS id, 5 AS kind, MAX(arrived) AS arrived, post, does, via, id AS newest FROM (${ACTS_SQL}) GROUP BY post, does`
```

  `OWN_WEBSITE` moves from `projector.ts` to `seen-by-feed.ts`, since both use it. Look whether `like` and `repost` by webmention that also came by feed need a condition: the line is the same one, and `gather` counts once; only `arrived` could be the later of both, which is accepted.

  `projector.ts`: `FOR_YOU_SQL` is renamed `WRITTEN` (its two parts on posts of members, replies and mentions, get `JOIN users u` and `personVisibleSql('u')`); `countForYou` reads it alone. `projectForYou` gets `acts?: boolean` in its input; with it the rows are

```sql
SELECT id, kind, arrived, sort_at, NULL AS post, NULL AS does, NULL AS via, NULL AS newest FROM (WRITTEN)
UNION ALL SELECT id, kind, arrived, arrived, post, does, via, newest FROM (ACT_LINES_SQL)
```
  with the same cursor and order around it. A row of kind 5 becomes `{ why: 'acts', …, yours: startOf(tx, r.post), acts: { does: r.does, newest: nameOf(tx, r.via, r.newest) } }`, where `nameOf` reads `users.display_name`, `gist`, `webmentions.author_name` (else `site`) or `network_answers.name` (else `handle`).
  `store.ts`: `start` is added to these entries as to the others that have `yours`.
  `for-you-routes.ts` asks with `acts: true` and adds the people, outside of the snapshot as `/thread` does: for `rsvp` from `goersOf(post, me)` as `Somebody` (a member's picture is their avatar's address, as `somebody` makes it) with `said` (an answer "interested" counts as maybe), for the others `rows.one(post, does, me)`. A line without people is left out.
  Microsub asks without `acts`.
- [ ] **Step 4:** the tests, all of `for-you`, `microsub`, `webmention*`, `network*`, `npx tsc --noEmit`.
- [ ] **Step 5: measure**, in a script outside the repo: a member with 2,000 posts, 20,000 acts of members and 2,000 webmentions: `countForYou` before (commit before this plan) and after; `projectForYou` first page; the route. Write the numbers into the report. Over 300 ms for the page: say so before going on.
- [ ] **Step 6:** commit: `feat(core): likes, reposts, bookmarks and answers to events in For you`

---

### Task 3: the line on the page

**Files:** create `web/src/lib/Faces.svelte`, `web/src/lib/ActsLine.svelte`; modify `web/src/lib/Responders.svelte`, `web/src/lib/types.ts`, `web/src/lib/logical-types.ts`, `web/src/lib/logical-api.ts`, `web/src/routes/for-you/+page.svelte`, `web/src/routes/for-you/for-you.test.ts`, the test of Responders.

**Consumes:** the entry of Task 2.

- [ ] **Step 1: failing tests** in `for-you.test.ts`: an entry `why: 'acts'` shows
  - "**Jane** liked", "**Jane** and 1 other liked", "**Jane** and 4 others liked" for count 1, 2, 5; the words reposted, quoted, bookmarked; for `rsvp` "**Jane** and 2 others answered" and "2 go, 1 perhaps"; parts that are 0 are left out, "1 does not go";
  - the pictures with their links, one's own post with "You" and its link, "new" only if it arrived after `since`, the same in each of the five views;
  - a name `<b>x</b>` as text; an entry whose `acts` has another shape is a contract error, as others are;
  - the sentence for an empty page: "Nothing here yet. When somebody mentions you, or answers or likes one of your posts, you find it here."
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3: write it.** `Faces.svelte` gets the `ul` of pictures of one row out of `Responders.svelte` (`face`, `more`, `href`, `rel`, `placeOf`, `authorOf` and their styles), with `{ people, count }: { people: Somebody[]; count: number }`; `Responders.svelte` uses it and looks as before.
  `ActsLine.svelte`: `{ acts, why: { isNew }, arrivedAt, own }: …`, an `<li class="post acts">` with the icon of the kind (`like`, `repost`, `quote`, `bookmark`, and for `rsvp` the one of the type RSVP), the sentence, the time, `Faces`, and `own`, a snippet: the page gives its `said`, which is `Answered` with `you`.
  It has no actions and no page of its own. The same in all views; in `cards` and `rich` it takes the whole width if the grid allows it: see how `timeline-empty` or a banner does that, and choose what stands best at 390 and 1280 px. Order in the page: sentence, people, own post.
  `logical-types.ts`: `ForYouEntryDto` gets the variant with `acts`; `asForYou` checks it with the validator that `rowsOf` uses for people. `logical-api.ts` passes `acts` on. In `+page.svelte` the key of the `{#each}` is `acts ? `${yours?.id}:${acts.does}` : …`.
- [ ] **Step 4:** all web tests, `npm run check`.
- [ ] **Step 5:** commit: `feat(web): who liked, reposted, quoted, bookmarked or answered, in For you`

---

### Task 4: words, and trying it

**Files:** `docs/guide/using.md`, `CLAUDE.md`, `design-system/rsc/MASTER.md`.

- [ ] `using.md`: what For you shows, and that these lines do not raise its number; "Who bookmarked a post here is told to nobody." becomes "Who bookmarked it stands there too; the button shows no number."; apps see replies, mentions and events only.
- [ ] `CLAUDE.md`: "how many bookmarked is told to nobody" stays, with "who did stands under the post and in the author's For you"; For you: `WRITTEN` is what somebody wrote, and the only part that the number and the apps read; `ACTS_SQL` the rest.
- [ ] `MASTER.md`: the line in For you.
- [ ] In Chrome, built app, at 390 × 844 and 1280: two members; like, repost, quote, bookmark, answer to an event; the page in all five views, light and dark; the number in the menu before and after; the rows under the post with the bookmark; without JavaScript. Pictures of it for rmdes.
- [ ] All tests of core (in parts, one after the other) and web, both type checks.
- [ ] Commit: `docs: likes and bookmarks in For you`

### Afterwards

Review of the whole branch, `/ponytail-review`. Then ask the other session, then rmdes, naming commit and sites. Then the plan for notifications, which reads `WRITTEN` and `ACTS_SQL`.

## The spec, point by point

| Spec | Task |
|---|---|
| §1 two lists, sources, never one's own, twice, number, apps | 1, 2 |
| §2 the answer of core, bookmarks under the post | 1, 2 |
| §3 the line | 3 |
| §4 documentation | 4 |
| §5 tests, measuring | 1, 2, 3, 4 |
