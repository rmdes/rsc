# Likes, reposts, bookmarks and answers in For you

Step 3a of the full PWA; [notifications](2027-01-02-notifications-design.md) (3b) read from it. Decided by rmdes on 2027-01-02. Rev 1.

For you shows who replied to you and who mentioned you. From now on it also shows who liked, reposted, quoted or bookmarked a post of yours, and who answered your event: members, people whose feeds RSC reads, other websites, Mastodon and Bluesky.

**Decided:** one line for each post and kind · they do not raise the number in the menu, which keeps meaning "somebody wrote to you" · **all** bookmarks are told, also those of members, to the author and under the post.
**Not here:** choosing what For you shows; telling about likes of a like without words; bookmarks as a number at the button.
Built after the other session's "who answers whom" is live, since both change `projector.ts` and `for-you/+page.svelte`. No migration.

## 1. What is read

`FOR_YOU_SQL` (`core/src/logical/projector.ts`) stays the one source for the page and the number. It gets further parts for the member's own posts:

| From | Rows | Arrived |
|---|---|---|
| Members | `item_acts` about the address of the post, `like`, `repost`, `quote`, `bookmark`, `rsvp`, of other members who may be seen | `posts.created_at`; of an answer to an event `ifnull(edited_at, created_at)` |
| Feeds | the same acts of items from elsewhere that may be seen | `logical_items_v2.created_at` |
| Websites | `webmentions` of the kinds `like`, `repost`, `bookmark`, and answers to an event (`webmention_answers`) | `changed_at` |
| Mastodon, Bluesky | `network_answers` of the kinds `like` and `share` that are shown | `changed_at` |

- **What may be seen** is decided by the conditions that `numbers.ts`, `going.ts` and `networks/shown.ts` have (`personVisibleSql`, `ORDINARY_ITEM_VISIBLE_SQL` with `REMOTE_VISIBLE`, `HIDDEN_BY_ADMIN`, `ALSO_THERE`, `STANDS_ELSEWHERE`, `shownSql`). They are used, not written again.
- **Never one's own:** not by the same member, not from the member's own website (`OWN_WEBSITE`), not what came back of it (`cameBack`).
- **Likes that a network only counts** have no name and no time. They bring no line; where there is one, its number includes them, as under the post.
- **Quotes and mentions:** a quote that also names the member is a mention, as today, and not told a second time as a quote. A page that is a `mention` by webmention stays what it is today.
- A post that only likes, reposts or bookmarks without words is no post of one's own here: a like of it is not told.

**One line:** rows are put together by post and kind. Its id is `<post>:<kind>`, `arrived` is that of the newest one, so a new like brings the line up again. Kind numbers from 5 on.
**The number** (`countForYou`) counts kinds below 5 only. `asOf` and the mark "new" go by all rows, as they stand on the page.

## 2. What core answers

`GET /me/for-you`: a new `why: 'acts'` with `acts: { kind: 'like' | 'repost' | 'quote' | 'bookmark' | 'rsvp', row: Row }` and `yours`, the post it is about. `row` is the one that stands under the post (`rowsOf`, with what the networks add in `rowsBelow`, which moves into a function of its own
so that both use it), newest person first instead of members first. For `rsvp` the people come from `goersOf`, and `said` tells how many go, perhaps, or not. The member is left out.
If nothing is left of a line by then, it is skipped, as an item that cannot be shown is today.

`Row.people` under a post gets members' bookmarks: `gather` leaves them out today. `numbersOf` still says nothing of their number.

## 3. What one sees

A line with the kind's icon, the pictures of the people (`Responders.svelte`, as under a post), the sentence, the words of one's own post as a link, and the time. New ones are marked as other entries are. The same in all five views; it is no post card.

- "**Jane** liked", "**Jane and Marc** liked", "**Jane, Marc and 3 others** liked"; reposted, quoted, bookmarked. Then, as today, "You wrote: …".
- An event: "**Jane and 2 others** answered", then "2 go, 1 perhaps".
- The pictures lead to the people, "You wrote" to the post, where everybody stands.
- Empty: "Nothing here yet. When somebody mentions you, or answers or likes one of your posts, you find it here."

Without JavaScript it is the same. Names come from strangers: plain text.

## 4. Documentation

`using.md`: For you; "Who bookmarked a post here is told to nobody" becomes "Who bookmarked it stands there too; the button shows no number." `CLAUDE.md`: the sentence on bookmarks; that the menu's number counts only what somebody wrote. `MASTER.md`: the line.

## 5. Tests

For each source: shown, waiting, hidden by an admin, blocked, taken back, one's own, by two ways at once (counted once). One line for many; it comes up again with a new one; the number in the menu stays; `asOf` includes them, so what was seen is no longer new; older pages by cursor.
A like of a bare like. A quote that mentions. Members' bookmarks under the post, and no number for them. The page in every view. The time of the query for a member with 2,000 posts and 20,000 acts, measured: `countForYou` runs with every page and must not get slower, as it reads only the kinds below 5.
