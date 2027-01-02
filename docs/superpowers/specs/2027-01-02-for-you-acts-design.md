# For you: the one place for interactions

Step 3a of the full PWA; [notifications](2027-01-02-notifications-design.md) (3b) read from it. Decided by rmdes on 2027-01-02. Rev 5, after a second check against the code. New in rev 3: what has words is an entry of its own. New in rev 4, decided by rmdes: what waits for approval stands in For you (§4), and Settings > Moderation (§5).

For you shows who replied to you and who mentioned you. From now on it also shows who liked, reposted, quoted or bookmarked a post of yours, and who answered your event: members, people whose feeds RSC reads, other websites, Mastodon and Bluesky.

**Decided:** one line for each post and kind · **with words of its own** a quote, an answer to an event, a like or a bookmark by a member or a feed is an entry with its text, as a reply is, and counts in the number · lines do not raise the number in the menu, which keeps meaning "somebody wrote to you" · **all** bookmarks are told, also those of members, to the author and under the post.
**Not here:** choosing what For you shows; telling about likes of a like without words; bookmarks as a number at the button.
Built after the other session's "who answers whom" is live, since both change `projector.ts` and `for-you/+page.svelte`. No migration.

## 1. What is read

Two lists of parts in `core/src/logical/projector.ts` in place of the one: **`WRITTEN`**, as `FOR_YOU_SQL` is today (grouped by id, with `MIN(kind)`), and **`ACTS`**, grouped by post and kind with `MAX(arrived)`. The page reads both by `UNION ALL`; `countForYou`, which runs with every
page, reads `WRITTEN` only and so gets no slower. `ACTS`, for the member's own posts:

| From | Rows | Arrived |
|---|---|---|
| Members | `item_acts` without words about the address of the post, `like`, `repost`, `bookmark`, `rsvp`, of other members who may be seen | `posts.created_at`; of an answer to an event `ifnull(edited_at, created_at)` |
| Feeds | the same acts of items from elsewhere that may be seen, bookmarks too, which `BY_FEED` in `numbers.ts` leaves out today | `logical_items_v2.created_at` |
| Websites | `webmentions` of the kinds `like`, `repost`, `bookmark`, and answers to an event without words (`webmention_answers`) | `changed_at` |
| Mastodon, Bluesky | `network_answers` of the kinds `like` and `share` that are shown | `changed_at` |

- **What may be seen** is decided by the conditions that `numbers.ts`, `going.ts` and `networks/shown.ts` have (`personVisibleSql`, `ORDINARY_ITEM_VISIBLE_SQL` with `REMOTE_VISIBLE`, `HIDDEN_BY_ADMIN`, `ALSO_THERE`, `STANDS_ELSEWHERE`, `shownSql`). They are used, not written again.
- **Never one's own:** not by the same member, no webmention from the member's own website (`OWN_WEBSITE`), no feed item whose permalink is on that website, not what came back (`cameBack`).
- **Answers to an event** count only for a post that is one (`post_events`). One by webmention that has words is a reply, as today, and not told a second time in the line.
- **Replies and mentions by members** get `personVisibleSql`, which they lack today.
- **Likes that a network only counts** have no name and no time. They bring no line; where there is one, its number includes them, as under the post.
- **With words** (`item_acts.words`, so every quote): not in a line but in `WRITTEN`, as kind 5 after those of today, `why: 'act'`, drawn as the post it is, which shows the member's post below it by itself, with "Quoted your post", "Answered your event", "Liked your post", "Reposted your post", "Bookmarked your post". If it also names the member it is a mention, as today, and there once.
- A page that is a `mention` by webmention stays what it is today.
- **One doing by two ways** (here and by the copy on the person's own website, or by feed and by webmention): the webmention brings no row of its own, or a like would be new again under another name. A quote by feed is a mention by webmention, and the same. It does not wait for approval either, as long as the other one is there;
  this changes what RSC does today, where such a webmention can be approved beside it. If the feed goes, it waits again.
- A post that only likes, reposts or bookmarks without words is no post of one's own here: a like of it is not told.

**One line:** rows are put together by post and kind. Its id is `<post>:<kind>`, `arrived` is that of the newest one, so a new like brings the line up again. Kind number 6.
`asOf` and the mark "new" go by all rows, as they stand on the page.
**Apps** (`core/src/apps/microsub.ts`, channel Notifications) read `WRITTEN` only: their pages, cursor and number stay as they are, and they would fail on a line that is no entry.

## 2. What core answers

`GET /me/for-you`: a new `why: 'acts'` with `acts: { does, newest, count, people, said? }` and `yours`, the post it is about. `people` and `count` are those that stand under the post, in its order, at most 20 with the newest among them: `rowsOf`, with what
the networks add in `rowsBelow`, which becomes a function of its own that `/thread` and `for-you-routes.ts` share. `newest` is the name of who came last, for the sentence. `rsvp` is a type of its own beside `RowKind`: its people come from `goersOf`, and `said` tells how many go, perhaps, or not.
`gather` and `goersOf` are told whom to leave out (the member, and their website) before they count and cut.
If nothing is left of a line by then, it is skipped, as an item that cannot be shown is today.

`Row.people` under a post gets bookmarks by members and by feeds: `gather` leaves them out today. `numbersOf` still says nothing of their number. This holds for earlier bookmarks too: they were always public on their owner's page, and on both live sites
no member had bookmarked a post of another one when this was decided (looked up on 2027-01-02).

## 3. What one sees

A line with the kind's icon, the pictures of the people (`Responders.svelte`, as under a post), the sentence, one's own post (said as "Your post", since nobody replied), and the time. New ones are marked as other entries are. The same in the other views; in the list it is one row that unfolds, as every post there. It is no post card.

- "**Jane** liked", "**Jane** and 1 other liked", "**Jane** and 4 others liked", Jane being the newest; reposted, bookmarked. Then the own post as in the other entries (`Answered.svelte`).
- An event: "**Jane** and 2 others answered", then "2 go, 1 perhaps".
- The pictures lead to the people, the words of the post to its page, where everybody stands.
- Empty: "Nothing here yet. When somebody mentions you, or answers or likes one of your posts, you find it here."

Without JavaScript it is the same. Names come from strangers: plain text.

## 4. What waits for your OK

What waits stands at the top of For you, on its first page, under the heading **"Waiting for your OK (2)"**, before everything else, whoever it is from:

- interactions from websites that wait (`webmentions`, as `listResponses` gives them: not what already came another way), and
- answers, likes and shares from Mastodon and Bluesky, if the member holds them.

They look and behave as in the settings today: the same lists (`ResponseList`, `AnswerList`) with the same buttons, plain text, no picture of the sender, and seen by nobody else. From websites there is no link either; from Mastodon and Bluesky the name leads to the person there, as today, so that one can look before deciding. What Approve does beyond the one interaction is said above the list, as today. Without anything that waits there is no heading,
but what was done last is said. One like that waits in both, by a bridge and read there, is listed once, with those of the networks.
At most 5 of each are there, the newest first; "All 12 that wait" leads to Settings > Moderation, where all stand. Approved, one leaves this part and is a normal entry or line, as new.

**One number.** The link "Interactions" in the header goes. The number at For you is what is new plus what waits, up to 99+; its label for screen readers says both: "For you, 3 new, 2 waiting". What waits counts until somebody decides about it, seen or not. Apps get no part of this.
`GET /me`: `waitingResponses` counts both sources. What is held from the networks is neither counted nor shown while the member has them switched off. Approving from For you makes the number go down at once: the page is being looked at, so what moves into it counts as seen, and stays marked as new.

The admin's own list of everybody's interactions, and new members that wait for approval, stay where they are.

## 5. Settings > Moderation

"Interactions" in the settings becomes **Moderation**, `/settings/moderation`. The old addresses (`/settings/interactions`, `/settings/responses`, `/responses`) lead there with their query. It also takes over the part "From Mastodon and Bluesky" of Settings > Other networks, which keeps connections, devices and unfinished copies, and says in one line where the rest is.

1. **New interactions:** two choices with their own Save. From websites: accept, hold all, off. From Mastodon and Bluesky: show at once, hold until I approve, off. The second only for members who have or had a connection, as today.
2. **From websites:** Waiting, Shown, Hidden, as today.
3. **From Mastodon and Bluesky:** Waiting, Shown, Removed, as today.
4. **Blocked and allowed:** the senders (rules) and the blocked people of the networks.

Nothing changes in what the choices do. The two systems stay separate in core: neither allows or blocks anything in the other. The word "Interactions" stays for what stands under a post.

## 6. Documentation

`using.md`: For you; "Who bookmarked a post here is told to nobody" becomes "Who bookmarked it stands there too; the button shows no number." `CLAUDE.md`: the sentence on bookmarks; that the menu's number counts only what somebody wrote. `MASTER.md`: the line.

## 7. Tests

What waits: each source, both, none; held but switched off; more than 5; approving from For you with and without JavaScript, and that it comes back to For you; the number and its label; a guest and a member who waits; core without an answer for one of the two lists: For you comes all the same. The old addresses. Each form of the networks part on its new page.

For each source: shown, waiting, hidden by an admin, blocked, taken back, one's own, by two ways at once (counted once). One line for many; it comes up again with a new one; the number in the menu stays; `asOf` includes them, so what was seen is no longer new; older pages by cursor.
A like of a bare like. A quote that mentions. An `rsvp` to what is no event. A feed from the member's own website. An app's Notifications for a member with likes. Members' bookmarks under the post, and no number for them. The page in every view. The time of the query for a member with 2,000 posts and 20,000 acts, measured, and that of `countForYou` before and after.
