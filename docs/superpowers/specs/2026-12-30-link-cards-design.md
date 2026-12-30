# Link cards

**Status:** rev 1, design approved by the operator 2026-12-30 · **Date:** 2026-12-30
**Follows:** `2026-12-30-reply-to-any-page-design.md` (the reader and the card) · **Needs:** nothing else

## Purpose

A post that points to a page shows what is there: picture and first words, read once by RSC.
Most feed posts are a title and a line or two; with the picture and summary of the page they
announce, the timeline can be read without opening everything.

## Decisions (operator, 2026-12-30)

1. Posts written here **and** posts from feeds get cards.
2. A post with a title shows **its own page**; a post without one shows **its first link**.
3. The admin switches cards off for the site and for a feed, members on their own posts, and
   every member for themselves.
4. Pictures are greyscale thumbnails, as on reply cards.

Measured before (14 days): 65 and 25 feed posts a day on the two live sites, 152 on the busiest day;
98 % and 81 % with a title. Of the first outside links on one site, two thirds led to comment
pages: hence decision 2.

## 1. Which page

The rule runs over the post as a visitor sees it (`projectItem`), when its turn comes, not when it arrives.

- **With a title:** the page the title links to (`permalink`, else `sourceLink`), if the post has under 500
  characters of plain text and brings no picture: no `<img>` in the text, no image or
  video among its enclosures. Kind `own`.
- **Without a title:** the first link in its rendered HTML that leads to another site. `linksIn`
  (`webmentions/send.ts`) finds them and already leaves mentions out. Not counted: links to the
  post's own site or to this one, and addresses that end like a file (picture, audio, video, PDF,
  archive). Kind `link`.
- **No card:** a reply to a web page (it has one), a guest's post, whatever a visitor cannot see.

A card must add something. `own` needs a picture, or a summary that is not the beginning of the
post's text (it is dropped if so). `link` needs a title or a summary. Otherwise there is none.

## 2. Reading

- **Queued** in the write that creates the post (`createLocalPost`, `createRemoteItem`), due after 30
  seconds. A feed post dated more than two days back is not queued: a new feed brings its whole past.
- **Read** by one worker, one page at a time, newest post first, with the guarded fetch and the `card` job of the
  page thread. The page, one picture, and oEmbed only if the page has no title or no picture. The
  author's page is not read: link cards name the site, not a person.
- **Once per page:** what was read for the same address within a day is used again.
- An answer that will not change (gone, no HTML, too large, a private address) ends it. No answer or
  a server error: once more after ten minutes. After a day unread, a post is left without.
- **Limits:** 50 pages a day for a feed, 50 for a member, 500 for the site, 30 an hour from one host. What does not fit is
  dropped, not kept for later. They are counted in memory, like the others.
- **Editing** a post here: if the rule now names another page, it is queued again and the old card
  goes at once. An edited feed post keeps its card.
- No page is changed under a reader: the card is there on the next load. No journal entry is
  written, so feeds, the firehose and other sites hear nothing.

## 3. Storing

The next free migration (34 if nothing else comes first):

- **`link_pages`**: `id`, `asked`, `url` (the address that answered, through `webUrl`), `title`, `summary`,
  `read_at`, `has_picture`, `picture` (JPEG 256×256, last column).
- **`link_cards`**: `logical_item_id` (primary key, CASCADE), `kind`, `state` (`waiting`, `shown`, `none`,
  `removed`), `page_id` (SET NULL), `due_at`, `attempts`. Queue and result in one row.
- **`link_cards_off`**: `source_id` (primary key, CASCADE): feeds without cards.
- **`link_cards_hidden`**: `user_id` (primary key, CASCADE): members who do not want them.
- The site switch is `instance_settings` key `link_cards`, `off` or absent.

Tables of their own beside `page_cards`, whose rows belong to a member and go with them.

- A deleted post's row goes with it. Where the item row stays as a marker (`terminallyDelete`,
  `convertToStructuralTombstone`), the card row is deleted there.
- Hourly: pages no card uses are deleted after a day; **pictures** 90 days after they were read. Title and
  summary stay with the post.

## 4. Showing

The projected item gains `linkCard`: `{ kind, url, site, title, summary, picture } | null`, in timelines,
lenses, "For you", threads and `/api/v1`. It is null while the site switch is off, or the
feed of the copy that is shown is switched off.

- `PageCard.svelte` draws it **below** the text (reply cards stand above). `own`: host, summary, picture,
  the picture linked to the page, and no title, since the post has it. `link`: label "Link", host, title, summary, picture.
- No microformats: it is RSC's reading of a page, not something its author said.
- A member who switched them off: web leaves them out (`/me` says so). Visitors see them.
- Pictures at `/link-card/:itemId/picture.jpg`, while that post is visible and its card shown; kept by
  browsers for ten minutes.

## 5. Switching off

| Who | Where | What |
|---|---|---|
| Admin | Admin → Settings, "Link cards" | nothing is read, nothing shown; on again, what was read is back |
| Admin | the feed's page (`/admin/sources/:id`) | the same for that feed |
| Admin | an item's page (`/admin/items/:id`) | "Remove card" from any post |
| Member | their own post | "Remove card"; it stays away, also after an edit |
| Member | Settings, "Show link cards" | on by default |

All are plain forms and work without JavaScript.

## 6. Safety

As for reply cards: every request goes through the guarded fetch, every picture is drawn anew,
strangers' words are plain text cut to length, and the host shown is the one that answered.
New here is that **a feed's author decides which address is read**, without a member doing
anything. The limits per feed and per host bound that; blocked and quarantined feeds are never read for.

## 7. Testing

- **The rule:** each line of §1, with real shapes: a news item with "Article · Comments", a podcast episode, a note
  with a mention before its link, a link to a PDF, a post of another RSC site.
- **The queue:** a new feed with old posts; the limits; a page asked twice; a retry; a post deleted, hidden
  or edited while it waits; a restart in the middle; a switch thrown while reading.
- **Showing and switches:** each row of §5; the picture's address once the post is hidden; hostile text; one
  `in-reply-to` and no new microformats on a post with a card.
- **Cost:** a timeline page of 50 posts with cards against the same without.
- **Clean-up:** pictures after 90 days, pages after a day, both kinds of deleted post.
- In a browser at 360 and 1280px, light and dark. The real image, with a copy of a grown database.

## Not included

Cards for posts that are already there · large pictures · players in the timeline · sending cards to other
sites · choosing which link · cards in feeds · names or photos of authors.
