# The action bar: plan

Step 4 of `../specs/2026-12-31-new-interface-design.md` (§5, and the making of posts from §6). Members can repost, quote, like and bookmark any post with an address, here
or from a feed. Each is a post of their own. The member's own website as a target is step 5, other apps step 6.

## 1. One way to make a post (core)

```ts
interface Entry { content: string; pictures?: PictureRef[]
  inReplyTo?: { post: Post; answers?: { id: string; page: string }; answerThere?: string } | { page: ReplyPage }
  does?: { act: 'like' | 'repost' | 'bookmark' | 'quote'; about: string } }
service.submitPost(author, entry): Promise<SubmitResult>
```

- The two `/posts` routes and the new one make an `Entry`; `createLocalPost` stores it. Step 6 turns Micropub's `like-of`, `repost-of`, `bookmark-of` and `quotation-of` into `does`. Approval of
  held posts stays as it is: only approved, registered members do any of this.
- `about` is an address: of a post here its own permalink, found by core from the id that web sends. A post without an address, or a hidden one, is refused.
- `item_acts` holds it for local posts too, and `projectLocal` gives `act` as for posts from feeds. A like, repost and bookmark has no words; a quote needs some.
- One like, repost and bookmark of an address for each member: a second press answers with the first post. Checked in the same transaction.
- Migration 45 (not live yet) gets `about_key`, the address as `pageKey` spells it, with an index: for this check and for the numbers.
- Taking back is deleting the post. Editing a quote changes its words, never what it quotes.
- **No limit on likes, reposts and bookmarks**, and they do not use up the limit for posts. A quote is a post and counts as one.

## 2. Routes (core)

| Route | Does |
|---|---|
| `POST /acts` `{ does, post }` or `{ does, url }` | like, repost or bookmark; answers `{ id }` |
| `DELETE /posts/:id` | as today: takes it back |
| `POST /posts` with `quote: { post }` or `{ url }` | a quote, with pictures and copies |
| `POST /numbers` `{ targets: [{ post } or { url }] }`, at most 50 | for each: `{ reposts, likes, mine: { repost, like, bookmark } }`; `mine` holds the ids of the reader's own, for a session |

All for web only; none is in the public path list. `url` is for the page that a bare like or repost is about.

## 3. The numbers

Counted when asked, never stored. For one address: the likes (reposts) that can be seen, by the address of the like itself, each once:

- posts here and from feeds in `item_acts`, visible ones only (`itemOrdinaryVisible`'s SQL; authors who may be seen);
- webmentions to that post in state `shown`; answers from Mastodon and Bluesky by `shownSql`.

So a like that came by feed and by webmention is one. One query for all targets of a page. `CLAUDE.md`: moderation stays apart, only these numbers add them up.

## 4. What others get

- **The member's own feed:** its newest 50 without bare likes and bookmarks, and the newest 50 of those besides. The site's own feed has none of them, and no removal notice of one either.
- The entry's HTML begins with `<p>Liked <a class="u-like-of" href="ADDRESS">ADDRESS</a></p>`, then the words. The address only: somebody else's title would stay in feeds after it is hidden. `source:markdown`: the words only.
- **Webmentions** go to `about` first, also when it is taken back. None to this site.
- **Mastodon and Bluesky** get quotes, if ticked: the words and the address of what is quoted. Never likes, reposts and bookmarks.

## 5. The bar (web)

`ActionBar.svelte`, in every view and on every post: **Reply (number) · Repost (number) · Quote · Like (number) · Bookmark · "…"**. Marks with names for screen readers and on pointing; "Bookmark (public)". 44px each; all
six fit a phone.

- **Reply** opens the conversation in place: the replies there are, and the editor above them. In cards, and without JavaScript, it leads to the post.
- **Repost, Like, Bookmark** happen at once: the mark fills, the number changes, and goes back with a sentence if core refuses. Pressing again takes it back.
- **Quote** opens the editor in place, with the quoted post below it and the boxes for Mastodon and Bluesky.
- **Bare like, repost or bookmark:** the bar acts on what it is about, Reply too if that is a post here. Nothing at all where that is gone.
- **"…"**: open the original, copy the link (with JavaScript), Edit (not on a bare like), Remove, the feed.
- **Who may:** a visitor is led to log in, a guest to register, and who waits reads "This comes with your approval" (a native popover).
- **Without JavaScript** each button is a form to `/act`, which leads back; Quote leads to a page of its own, `/quote`, as `/reply` is.
- The numbers come with the page (`/numbers` after the posts are known). A live post starts without. They change on reload, not live. If the numbers cannot be had, the page stands without them.
- `ReplyToggle`, the Reply link and the reply form of the conversation page go into this one bar and editor.

## Order

1. Core: `Entry`, `about_key`, `/acts`, quotes, act on local posts. 2. Feeds, webmentions, copies. 3. Numbers. 4. Web: bar, `/act`, `/quote`, editor in place. 5. Documents (`API.md`, guide, `MASTER.md`, `CLAUDE.md`), checks. Each
with its tests and a commit.

## Checks

- A test for every rule. A like by feed and by webmention in either order, taken back, hidden, blocked, its author banned, waiting: the number is right each time and never tells of what is hidden.
- Two pressed at once, two tabs, a like of a like, of one's own post, of a post that is deleted in that moment.
- **Two RSC sites** that know each other: like, repost, bookmark and quote from one to the other, seen and counted there, taken back.
- Timelines with numbers at the size of the live databases.
- Chrome: every button in every view, on a phone and a desktop, keyboard only, without JavaScript, as member, guest, visitor and somebody who waits.
