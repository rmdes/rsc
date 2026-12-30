# Link cards

**Status:** built 2026-12-30, migration 34; rev 2, design approved by the operator 2026-12-30; rev 2 folds in the review · **Date:** 2026-12-30
**Built differently:** the picture fetcher has two places, not one (§2); after going back and forward, cards of posts edited meanwhile are gone (§3)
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

Not the operator's decision: greyscale thumbnails. The author of this document chose them; they are gone since rev 3.

Measured before (14 days): 65 and 25 feed posts a day on the two live sites, 152 on the busiest day;
98 % and 81 % with a title. Of the first outside links on one site, two thirds led to comment
pages: hence decision 2.

## 1. Which page

The rule runs over the post as a visitor sees it (`projectItem`), when its turn comes, not when it arrives.

- **With a title:** the page the post's "source" link leads to (`permalink`), if the post has under 500
  characters of plain text and brings no picture. For a link blog or a Hacker News feed that is the
  linked article. Kind `own`. A picture is an `<img>` in the feed's own text, except one that is not shown or
  says it is at most 32 pixels wide or high (counting pixels, emoji), or an enclosure shown as a picture or video
  (by its type, or by the end of its address where the type says neither).
- **Without a title:** the first link in its text that leads to another site. `linksIn` (`webmentions/send.ts`)
  finds them and leaves RSC's own mentions out. Not counted either: links that show neither words nor a picture,
  links whose text begins with `@` or `#` (as Mastodon writes them), addresses whose path is only `/@name` (a
  person), links to the post's own site, and addresses that end like a file (picture, audio, video, PDF, archive).
  The rule does this, not `linksIn`, which decides who gets webmentions. For feed posts it reads the sanitized
  HTML and never renders their markdown. Kind `link`.
- **A feed post's markdown** is what visitors see when it is there, so it counts too, unrendered: the longer of
  the two texts for the 500 characters, a picture in it, and a summary it already says. A post without a title
  whose HTML is empty takes the first http(s) address in its markdown, under the same exclusions.
- **Neither kind** reads this site, asked or answered.
- **No card:** a reply to a web page (it has one), a guest's post.

A card must add something. `own` needs a picture, or a summary that says more than the
post: it is dropped if it is the post's title, or if the post's text begins with it, compared without spacing,
case, "…", "[…]" or closing punctuation, and with one kind of quote and dash. `link` needs a title or a summary.
Otherwise there is none.

## 2. Reading

- **Queued** in the write that creates a post, and when another feed's copy of it takes over (`deliveryChanged`
  in `reconcile.ts` and `verification.ts`). Not by the latter alone: a post of a feed that waits for approval has no
  shown copy yet.
  Due after 30 seconds. Not queued: a feed post dated more than two days back, or without a
  date on the feed's first read, since a new feed brings its whole past.
- **Read** by one worker, one page at a time: posts written here first, then the newest. Guarded fetch,
  the `card` job of the page thread, and a picture fetcher of its own with one place, so that a busy
  moment elsewhere never costs a picture and members at a form never wait for it. The page, one
  picture, and oEmbed only if the page has no title or no picture. The author's page is not read:
  link cards name the site, not a person.
- **Once per page:** the card of another post of the same kind, read for the same address within a day, is copied. A copy costs a place in the day's limits, because its picture is stored again, but none in the site's hour.
  A page that gave no card is read again; the limits bound that.
- **Not visible yet** (its feed or its author waits for approval, or it is hidden): put off, without
  using an attempt or a place in a limit, until its day is over.
- An answer that will not change (gone, no HTML, too large, a private address) ends it. Anything
  else, also 401 and 403, is tried once more after ten minutes. A day after it was queued, a
  post is left without.
- **Limits:** a day, 50 pages for one feed, 400 for all feeds, and apart from those 50 for one member and 100 for all
  posts written here; what does not fit is dropped. An hour, 30 from one site (its last two labels, as for
  webmentions); what does not fit is put off to the next hour. What is dropped uses up nobody else's share. Counted in memory, like the others.
- **The result is written** only if the row still waits for the address that was read. So an
  edit, "Remove card" or a deletion in the meantime wins.
- **Editing** a post here: if the rule now names another page, the old card goes at once and the
  post is queued again, unless its card was removed. An edited feed post keeps its card.
- **Nothing changes under a reader.** No journal entry is written, so feeds, the firehose and other sites
  hear nothing. When a live update replaces a post on the page for another reason, a card that
  the page did not show is left out until the next load; one that is gone goes.

## 3. Storing

The next free migration (34 if nothing else comes first), with `IF NOT EXISTS`:

- **`link_cards`**: `logical_item_id` (primary key, CASCADE), `kind`, `state` (`waiting`, `shown`, `removed`), `source_id`
  (the feed whose copy it was made for; shown only with that copy), `asked`, `queued_at`, `due_at`, `attempts`, `url` (the address that answered, through `webUrl`), `title`, `summary`, `read_at`,
  `has_picture`, `picture` (JPEG 256×256, last column). Queue and result in one row. No card: the row is deleted.
- **`link_cards_off`**: `source_id` (primary key, CASCADE): feeds without cards. An instance's switch covers its
  members' own feeds too.
- **`link_cards_hidden`**: `user_id` (primary key, CASCADE): members who do not want them.
- The site switch is `instance_settings` key `link_cards`, `off` or absent.

`page_cards` cannot hold these: its rows belong to the member who had the page read, and go with
them, and its uses point to posts written here.

- A deleted post's row goes with it. Where the item row stays as a marker (`terminallyDelete`,
  `convertToStructuralTombstone`), the card row is deleted there.
- Hourly: **pictures** go 90 days after they were read. Title and summary stay with the post. An `own`
  card that had only a picture is then not shown any more.
- **Going back** (RUNNING.md gets an entry): `user_version = 33`; the tables stay, and the cards are back after
  the next upgrade.

## 4. Showing

The projected item gains `linkCard`: `{ kind, url, site, title, summary, picture } | null`, in timelines,
lenses, "For you", threads and `/api/v1`. `picture` is its version (`read_at`) or null. The whole is null while
the site switch is off, or the feed of the copy that is shown is switched off.

- `PageCard.svelte` draws it **below** the text (reply cards stand above). `own`: host, summary, picture,
  the picture linked to the page, and no title, since the post has it. `link`: label "Link", host, title, summary, picture.
- No microformats: it is RSC's reading of a page, not something its author said.
- A member who switched them off: `/me` says so, and the card is not drawn. That is decided where it is drawn, so that
  the page, live updates and opened threads all obey. Visitors see them.
- Pictures at `/link-card/:itemId/picture.jpg?v=<version>`, while that post is visible and its card shown; kept by
  browsers for ten minutes.

## 5. Switching off

| Who | Where | What |
|---|---|---|
| Admin | Admin → Settings, "Link cards" | nothing is queued, read or shown; on again, what was read is back |
| Admin | the feed or instance, opened in Admin → Feeds or Instances | the same for that feed |
| Admin | an item's page (`/admin/items/:id`) | "Remove card" from any post |
| Member | their own post | "Remove card"; it stays away, also after an edit |
| Member | Settings, "Show link cards" | on by default |

All are plain forms and work without JavaScript.

## 6. Safety

As for reply cards: every request goes through the guarded fetch, every picture is drawn anew,
strangers' words are plain text cut to length, and the host shown is the one that answered.
New here is that **a feed's author decides which address is read**, without a member doing
anything. The limits per feed and per site bound that, and nothing is read for feeds that are
blocked or wait for approval.

**Accepted:** RSC may open a link that was meant for one person, once (confirm, unsubscribe, a personal
tracking address), if it is the first link of an untitled post or the page of a titled one. That
cannot be told reliably. For posts written here, webmentions already ask every link. The admin can
switch such a feed off.

## 7. Testing

- **The rule:** each line of §1, with real shapes: a news item with "Article · Comments", a podcast episode, a note
  with a mention before its link, a Mastodon post, a link to a PDF, a post of another RSC site, a
  feed whose pictures are counting pixels, a feed that links to a post here.
- **The queue:** a new feed with old posts; the limits; one member's feeds against another's posts; a page asked twice; a retry; a feed
  approved later; another copy taking over; a post deleted, hidden
  or edited while it waits; a restart in the middle; a switch thrown while reading.
- **Showing and switches:** each row of §5; a live update of a post whose card came meanwhile; the picture's address once the post is hidden; hostile text; one
  `in-reply-to` and no new microformats on a post with a card.
- **Cost:** a timeline page of 50 posts with cards against the same without.
- **Clean-up:** pictures after 90 days, both kinds of deleted post; back to version 33 and forward.
- In a browser at 360 and 1280px, light and dark. The real image, with a copy of a grown database.

## Not included

Cards for posts that are already there · large pictures · players in the timeline · sending cards to other
sites · choosing which link · cards in feeds · names or photos of authors.

## Rev 3, 2026-12-30: what the page says of itself, and nothing more

The operator saw the first version on a real timeline and rejected it: small grey pictures, cards on some
posts only, limits nobody asked for. "We have OpenGraph on most sites, why are we not using it?" This
replaces what stands above about pictures, limits and what is worth showing.

- **A card is the page's OpenGraph**: picture, title, description, and the site. oEmbed where a page has
  none, and first for YouTube, whose page tells a server nothing.
- **The picture is not copied.** The browser loads it from its site, as it does with pictures in posts.
  This removes the download, the drawing, the storage, its route and its 90 days.
- **No filters.** Slogans, logos and drawn titles look right at full width.
- **Every post that points to a page** gets one, long text or not, except a post that shows a picture
  itself. The upgrade queues the posts of the last week.
- **One limit:** 60 pages an hour for one site; the rest waits.
- Of 130 real posts 113 have a card, 102 with a picture. The rest refuse RSC or describe nothing.
- **Likes, bookmarks, reposts and replies show their target** (operator, the same day). If the post's own page
  marks one (`u-like-of`, `u-bookmark-of`, `u-repost-of`, `u-in-reply-to`), the card is that of the other page, with
  the word above it. A target that cannot be read shows as its address, and so does a post here,
  whose words must go when it is deleted.

## Rev 4, 2026-12-30: what nobody asked for is gone

Removed: the 1,000 cards a day, leaving out a description that the post says already, passing over links whose
text begins with #, and ignoring an `og:title` that names only the author or the site.
