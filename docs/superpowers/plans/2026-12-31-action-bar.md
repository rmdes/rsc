# The action bar: plan

rev 2, 31 December, after a review against the code. Step 4 of `../specs/2026-12-31-new-interface-design.md` (§5, and the making of posts from §6). Members can repost, quote, like and bookmark any
post that has an address, here or from a feed. Each is a post of their own. The member's own website as a target is step 5, other apps step 6.

## 1. One way to make a post (core)

```ts
interface Entry { content: string; pictures?: PictureRef[]
  // one of the two, or neither
  inReplyTo?: { post: Post; answers?: { id: string; page: string }; answerThere?: string } | { page: ReplyPage }
  does?: { act: 'like' | 'repost' | 'bookmark' | 'quote'; about: string } }
service.submitPost(author, entry): Promise<SubmitResult>
```

- The two `/posts` routes and the new one make an `Entry`; `createLocalPost` stores it. Step 6 turns Micropub's words into `does`. Approval of held posts stays as it is: `does` is for approved,
  registered members only, and core refuses it for everybody else, a quote too (`held_posts` has no place for one).
- Web sends only the id of a post. Core finds the address with `postAt` and `itemOrdinaryVisible`: of a post here its own permalink; for a bare like, bookmark or repost what that is about. A hidden post, one that is
  gone and one without an address are refused. No address ever comes from the browser.
- `item_acts` holds it for local posts too, with `by_feed = 1` (else the worker of the link cards would take it for a page's word and drop it), and `projectLocal` gives `act`.
- A like, repost and bookmark has no words and cannot be edited, by session or key; a quote needs words, and editing changes only them.
- One like, repost and bookmark of an address for each member: a second press answers with the first. Checked in the same transaction, only among posts that exist.
- Migration 45 (not live yet) gets `about_key`: the address as `pageKey` spells it, **with its #**, or two notes of one page of scripting.com would share a like. Index on `(about_key, does)`.
  Posts that all have one link (a podcast's episodes) share their numbers; a post whose address changes loses its likes.
- Taking back is deleting the post. Its row in `item_acts` keeps `does` and `words`, which the removal notices need, and loses the address.

## 2. Routes (core)

| Route | Does |
|---|---|
| `POST /acts` `{ does, post }` | like, repost or bookmark; answers `{ id }` |
| `DELETE /posts/:id` | as today: takes it back |
| `POST /posts` with `quote: id` | a quote, with pictures and copies |
| `POST /numbers` `{ posts: [id] }`, at most 500, as many as a conversation can have | for each: `{ reposts, likes, mine }`; `mine`: the ids of the reader's own repost, like and bookmark, with a session |

For web only; not in the public path list. How many bookmarked is told to nobody.

## 3. The numbers

Counted when asked, never stored. For each post the likes (reposts) of its address that may be seen, each once by its own address, made unique in JS with `pageKey`:

- `item_acts` by `about_key`, joined to posts by authors who may be seen, and to remote items with `ORDINARY_ITEM_VISIBLE_SQL` and `REMOTE_VISIBLE`;
- webmentions to that post, `shown`, not emptied (`published_at <> ''`), not `HIDDEN_BY_ADMIN`. A like that came twice counts while one of the two may be seen;
- from Mastodon and Bluesky what `FromNetworks` says below the post (its own totals), so that the two never disagree.

`CLAUDE.md`: moderation stays apart, only these numbers add them up.

## 4. Where they go

- Bare likes and bookmarks written here: not in Local and Explore either (today only the branch for feeds has the condition), not in the public stream for programs, not in the number of a member's posts.
- **The member's own feed:** its newest `feed_item_limit` without them, and as many of the newest of those besides. The site's own feed: none, no removal notice of one, and no ping. Only
  `projectLocalActivity` changes: pull and push both use it. Notices of bare likes have their own place, or they would push out those of real posts.
- The entry's HTML begins with `<p>Liked <a class="u-like-of" href="ADDRESS">ADDRESS</a></p>`, then the words. The address only: somebody else's title would stay in feeds after it is hidden. `source:markdown`: the words only.
- **Webmentions:** `outgoing()` gives `about`; it goes first, once, as the page a reply answers does, also when it is taken back. None to this site.
- **Mastodon and Bluesky** get quotes, if ticked: the words, and what is quoted as the card, or its address where there is none, counted in the length. An edit keeps it. Never likes, reposts and bookmarks.

## 5. The bar (web)

`ActionBar.svelte`, in every view: **Reply (number) · Repost (number) · Quote · Like (number) · Bookmark · "…"**. Marks with names for screen readers and on pointing; "Bookmark (public)". 44px each; all
six fit a phone. A post without an address has only Reply and "…".

- **Reply** opens the conversation in place: the replies there are, and the editor above them. In cards, and without JavaScript, it leads to the post.
- **Repost, Like, Bookmark** happen at once: the mark fills, the number changes, and goes back with a sentence if core refuses. Pressing again takes it back.
- **Quote** opens the editor in place, with the quoted post below it and the boxes for Mastodon and Bluesky. Draft of its own (`quote:<id>`).
- **Bare like, repost or bookmark:** the bar acts on what it is about; Reply and Quote only if that is a post here. Where that is gone: only "…".
- **"…"**: open the original, copy the link (with JavaScript), Edit (not on a bare one), Remove, the feed.
- **Who may:** a visitor is led to log in, a guest to register, and who waits reads "This comes with your approval" (a native popover).
- **Without JavaScript** each button is a form to `/act`: POST only, never makes a guest session, leads back only to a path of this site (as `/look`). Quote leads to a page of its own, `/quote`, as `/reply` is.
- The numbers come with the page and with `thread.json`. They change on reload, not live; a live post starts without. If they cannot be had, the page stands without them.
- The reply form of the conversation page keeps what it can do today (`?to=`, `?answer=`, refused replies). The editor in place is the same component.

## Order

1. Core: `Entry`, `about_key`, `/acts`, quotes, act on local posts. 2. Where they go: timelines, feeds, webmentions, copies. 3. Numbers. 4. Web: bar, `/act`, `/quote`, editor in place. 5. Documents (`API.md`, guide,
`MASTER.md`, `CLAUDE.md`), checks. Each with its tests and a commit.

## Checks

- A test for every rule. A like by feed and by webmention in either order, taken back, hidden, blocked, its author banned, waiting: the number is right each time and never tells of what is hidden.
- Two pressed at once, two tabs, a like of a like, of one's own post, of a post that is deleted in that moment; the worker of the link cards leaves local acts alone.
- **Two RSC sites** that know each other: like, repost, bookmark and quote from one to the other, seen and counted there, taken back.
- Numbers for a page of posts, one of them with thousands of likes, at the size of the live databases.
- Chrome: every button in every view, on a phone and a desktop, keyboard only, without JavaScript, as member, guest, visitor and somebody who waits.

## Against a flood

Agreed with rmdes on 31 December. Without any bound one script with a member's login could fill Local with reposts, and the queue of webmentions, which sends two at a time, so that everybody's notices wait.

- `limits.acts` in `post-limit.ts`: 300 in ten minutes for each member, nothing for guests. Nobody reaches it by hand; likes do not use up the limit for posts. Taking back counts as well.
- A bare like or bookmark pings nobody about the site's feed, and a like taken back within the 30 seconds before a webmention goes out was never told.
- One member's many webmentions do not hold up the others': the queue takes turns by author.
- An account that is banned or deleted takes its likes along, from the numbers too.

## As built

- A press shows at once and is put right when the answer comes. Each button waits only for its own answer.
- Below one's own like the form names the post that is liked, or taking the like back would leave the other buttons without a post.
- The notices of a deleted account's likes are in the site's feed, because its own feed is gone. Those of everybody else are only in the member's feed.
- With approval off, a first repost or quote approves its author, as a first post does.
- The page waits two seconds at most for the numbers.
- Not checked: Safari and Firefox, two running sites connected to each other, the live databases, real Mastodon and Bluesky.
