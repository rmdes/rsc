# Reply to any web page

**Status:** built 2026-12-30; rev 3 says what was built (rev 2 folded in the review; design approved by the operator 2026-12-30) · **Date:** 2026-12-30
**Piece 4 of:** `2026-12-29-indieweb-overall-design.md` · **Needs:** page markup and sending (pieces 1 and 3, built)
**Screens:** shown to the operator as mock-ups; §5 says what they settle

## Purpose

A member can answer only posts RSC already has. This lets them answer any page on the web.
They give its address, RSC shows what the page is, they write, and the page's site hears of
it by webmention. Readers see what is answered without leaving RSC.

## Decisions (operator, 2026-12-30)

1. RSC reads the page **once**, before publishing, and keeps what it read with the post.
2. It starts on a page of its own, `/reply`, with a bookmark button for the browser.
3. Besides microformats it reads OpenGraph and oEmbed, and the author's h-card where there is one.
4. RSC keeps its own small copy of the pictures.
5. Cards for links in ordinary posts are the next piece. The reader is built so that they can use it.

## 1. Writing

**`/reply`** has one field, the address, and the bookmark button. The form is a `GET`, so
`/reply?to=<address>` is the same as filling it in. That is all the bookmark button does.

`/reply?to=…` for a registered member ends in one of these:

| What the address is | What happens |
|---|---|
| A post RSC has and shows, also under `http`/`https` or with and without `www.` | On to `/post/:id#reply`, its ordinary reply form |
| Another page of this RSC site | "That is a page of this site. You can reply to its posts." |
| Not a web address, or a host without a dot | The field again, with the reason |
| A page RSC could read | The card, then the editor |
| A page it could not read | The address, the reason, then the editor |

- **A post RSC has**, asked for the address given and again for the one that answered after
  redirects: `/post/:id` on this site's own address goes by the id (`resolveReplyTarget`), also for a post
  that came by feed. Any other address is looked up among the `permalink` keys in the four
  spellings that `webmentions/store.ts` already uses (shared, not copied), and must be
  visible. A post whose feed is on another host than its link has no such key: it counts as
  an ordinary page.
- "Use another address" goes back to the field.
- An error on publishing shows the form again with the text and the same card (§3). If there is no form
  then (the session ended, core does not answer, the page has become a post here), the text stands in
  a read-only field. An unfinished reply is a draft in the browser; it goes only once a reply was published.
- If core does not answer, the page says so and offers "Try again".
- Without JavaScript everything works except the bookmark button, which is JavaScript itself.
- **Guests** see "Register to reply to pages on other sites": their posts do not leave the site.
- **Signed out:** "Log in first, then open this page again", with a link that opens the login
  in a new tab. The address stays in this one. RSC's login has no "back to where you were",
  and this piece does not add it.

A link "Reply to a web page" stands below the composer, in the tools column and the mobile menu.

Looking a page up is a request to an address someone else may have chosen, made by opening a
link. It publishes nothing, takes only registered members, and counts against their limit.
**Pointing at a link must not be enough:** SvelteKit loads pages on hover (`web/src/app.html`),
and strangers' links stand in many places. So only a real page load reads the page; a request
from hovering, from a link inside RSC, or for a picture or frame in a post, only fills in the address. `PostBody` also turns
loading on hover off for the links in posts.

## 2. Reading a page

A new job, `card`, in the page thread (`domain/page-worker.ts`), and `readPageCard` in
`domain/read-page.ts`. The code is `domain/page-card.ts`. It returns plain text and
addresses, never HTML.

**The page's entry** is found with the walk that reads webmentions (`webmentions/read.ts`),
so comments and other posts on the page are not taken for it. An entry whose own `u-url` is
another page is not this page's: a home page lists posts. It is then left out. So is one without
an address, unless it is the only entry and has a title. An address with a fragment
(`…/move#comment-5`) is a part of a page, never the page.
What the page shows of others (`u-comment`, `u-like`, `u-repost`) is taken out before anything is read.

| Part | First that has it |
|---|---|
| Title | the entry's `p-name`; `og:title`, unless it only names the author or the site; `<title>` |
| Summary | the entry's `p-summary`; its content, when it has no title of its own; `og:description`; `meta description` |
| Picture | the entry's `u-featured`, then `u-photo`; `og:image`; oEmbed `thumbnail_url` |
| Author | the entry's `p-author`, or that of the feed around it; the page's own h-card; oEmbed; `meta author` |
| Site | the host that answered. Never a name the page gives |

- **A note without a title.** Its name is its whole text, or the text's beginning with "…"; or it has no name and
  `og:title` is the beginning of its text. That is no title: the card shows the summary alone. A heading
  inside the content is a title.
- **The author.** Name, address and photo, as far as given. If the name or the photo is
  missing and the author's address is on the same site, RSC reads that page too and takes that
  page's own h-card (next point). The front page's card is the site owner's, so it counts only if the
  front page is the address the author gave. A page on another site is not read: anyone can name anyone as the author.
- **The page's own h-card** stands outside every entry and `h-cite`, and its address is the page itself, or the
  site's front page if the page links there with `rel="me"`. The import's last resort, "the only card
  there is", and `rel="me"` links to other sites are not used here: they could be a commenter's.
- **oEmbed** is asked only when the page has no entry and names no author. The address comes
  from the page's `application/json+oembed` link, never from a list of ours. Only
  `author_name`, `author_url`, `title` and `thumbnail_url` are read, the title only if there is
  no other. Its `html` is never used.
- So there is at most **one** request besides the page: the author's page, or oEmbed. Then at
  most two pictures.
- Private parts of an h-card (email, phone, street) are taken out first, as in the import.
- Lengths: title 200 characters, summary 300, author name 100, addresses 2,048.
  All through `cut` (`domain/profile.ts`), which also drops invisible and direction-changing
  characters.

All requests go through the guarded fetch (`domain/fetch-page.ts`, `cards/photo.ts`): private
addresses refused on every redirect, time and size limits, pictures by `https` only. oEmbed
needs a JSON variant of the page fetch, at most 100 KB.

A picture that cannot be had is left out. It is no reason to fail.

**Time.** A lookup has 20 seconds in all. What is not there by then (the author's page, oEmbed,
pictures) is left out; without the page itself it counts as no answer. The member's place, and the
site's, is given back when the work has ended, which can be some seconds after that. At most three lookups run at
once for the site; more hear "busy". Pages from lookups join the one queue for parsing, so the
note in `read-page.ts` on how many wait there changes with it.

## 3. Keeping it

Migration 33:

- **`page_cards`**: `id` (random), `asked` (the address given), `url` (the one that answered), `title`, `summary`,
  `author_name`, `author_url`, `read_by` (user, CASCADE), `read_at`, `has_author_photo`, `has_picture`,
  `author_photo`, `picture` (JPEG, 256×256, drawn anew by `squarePicture`, which drops location data).
- **`post_page_cards`**: `post_id` (primary key, CASCADE), `card_id`.
- **`held_page_replies`**: `held_post_id` (primary key, CASCADE), `url`, `card_id` (SET NULL).

A card never changes. Reading the page again makes a new one.

- The same member asking for the same address within a day of its reading gets the card already
  read, unless RSC has the page as a post by now. So a reload, or the form after an error, costs nothing and shows the same card.
- The hourly sweep deletes cards older than a day that no post and no waiting post uses. That
  is also how the card of a deleted post goes.
- The post's `in_reply_to` holds the address, with no parent post. That column feeds
  `replyAddress`, which `u-in-reply-to` and the webmention already share. Nothing new decides
  the address.

**Which address is kept:** the one that answered, if the page was read. Otherwise the one given.
Both go through `webUrl` (`webmentions/rules.ts`), which drops the fragment, so that the feed and the
webmention name the same address. Never one the page claims to have.

**Limits:** 30 lookups an hour for a member, 5 while waiting for approval, 200 for the site,
one at a time for a member. A lookup the site has no room for costs the member nothing.

**Going back** to the image before (RUNNING.md gets an entry): set the database version to 32 and leave the tables; they are made with
`IF NOT EXISTS`. Published replies keep their address and only lose the card. While the older image
runs, do not approve people whose waiting posts answer a page: it would publish them without the address.

## 4. Publishing

`POST /posts` takes `replyPage: { card: id }` or `replyPage: { url }`, not together with
`inReplyTo`, and not from a guest (403).

- A card must have been read by the same member. Its address is used. **The browser sends
  nothing of what the card says**, so nobody can publish "In reply to Jane: …" with words she
  did not write.
- A card that is gone (unused for a day, and swept): 409, and the form reads the page again with the text kept.
- `url` alone is for a page that could not be read. It must be a web address (`webUrl`), its host
  with a dot, and not on this site.
- `createLocalPost` gains the address and the card. A member waiting for approval has the
  post held with both. The review page and the member's own list of waiting posts show the address and the card. On approval it is
  published with them.
- The webmention goes out through the sender as it is, blocks included.

The address cannot be changed later. An edit changes the text only.

## 5. Showing it

The projected item gains `pageCard`: title, summary, author, site, address and whether there
are pictures. Null without one. Timelines, lenses, "For you", the thread and `/api/v1` get it there.

One component, `PageCard.svelte`, between the byline and the text. It stands on every local post
that has a `replyAddress` and no parent; without a card it is the label and the address with its query. It
takes the place of the hidden `u-in-reply-to` link there, so that there is only one.

- A flat block in the surface colour, no border and no rounded corners. Label "In reply to";
  the author's photo (28px) with name and host; title in weight 800; summary in secondary;
  the picture as a 112px square at the right, 80px on a phone. Both pictures are greyscale, as
  MASTER.md asks. A page without a title shows its text as the link, in weight 400.
- Everything is text (`{…}`), never `{@html}`. Links carry `rel="nofollow noopener"`.
- Markup, on every post that is an `h-entry` (so in the home and profile pages' `h-feed` too): `u-in-reply-to h-cite`, with `u-url`,
  `p-name` (for a page without a title `p-content`, its text), and `p-author h-card`. The address is `replyAddress`. On a post page the other posts
  carry no microformats, as today.
- Pictures come from `/page-card/:id/author.jpg` and `/page-card/:id/picture.jpg`, served by
  web from core, only while a post with that card is visible, and kept by browsers for ten minutes. Before publishing, and in
  review, they are inside the page, as in the profile import.

**Elsewhere.** The feed carries the address as `source:inReplyTo`, as for any reply. Another
RSC site shows "in reply to ↗", or puts the post under the original if it has it. The card
does not travel.

## 6. Errors

Reasons are the sentences the page fetch already has, and never tell a private address from
one that does not exist. All allow going on with the address alone, except those of §1 that
have no editor.

| Case | The member reads |
|---|---|
| 404 or 410 | "There is no page at that address." |
| Not HTML, too large, too slow, no answer | the reason |
| Another lookup of theirs still runs, or the site is busy | "RSC is still reading other pages. Try again in a moment." |
| Limit reached | "You have looked up many pages. Try again in an hour, or publish with the address alone." |

## 7. Testing

- **Reader:** an `h-entry` with and without a title; an author as h-card, as name, as address;
  the h-card on the author's page, same site and another; a home page with a feed; OpenGraph
  only; oEmbed; nothing but `<title>`; an entry without an author but
  with a comment by Jane, which must not name Jane; a hostile page
  is given up.
- **Lookup:** each row of the table in §1; a redirect that ends on a post RSC has; the limits;
  a second lookup of a redirected address makes no request;
  the time limit; a link in a post is not loaded on hover; a private address.
- **Publishing:** a card of another member is refused; made-up card text is ignored; an
  expired card; a waiting member, held and approved.
- **Showing:** markup of the post, home and profile pages, parsed with the microformats parser, gives one
  `in-reply-to` with its author; hostile text stays text; pictures are gone once the post is.
- **Both ends:** a reply from one RSC site to a page served by a test server arrives there as
  a webmention whose source names exactly that address.
- In a browser, at 360px and 1280px, light and dark, with and without JavaScript.

## Not included

Cards for links in ordinary posts (next) · reading a page again later · changing the address
after publishing · moving the reply under the post when it later arrives by feed · replying
this way through the API or MCP (Micropub, piece 10, will need it) · JSON-LD · a return
address for the login · mobile share menus.
