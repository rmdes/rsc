# Link previews and page titles — design

**Status:** implemented · **Date:** 2026-12-29
**Mock-up:** https://claude.ai/artifact/VFfx3DhMtSUCbAE4XUrrFM (style "Post with a signal")

## Problem

Every post page is titled "Conversation — RSC" (`web/src/routes/post/[id]/+page.svelte:61`)
and no page has preview tags, so a shared link shows no author, text or picture.
Remote posts never name their original. A missing post answers 200. The site icon is
still Svelte's.

## Decisions (operator, 2026-12-29)

1. Search engines are pointed at the author's original for a remote post.
2. Shared links are ours: our address, our title and text, our picture.
3. The picture is a card drawn for each post, in the "Signal" style.
4. A post that has its own photo gets the same card with the photo on its right side.

## Tags

A page's `load` returns `meta`; the root layout writes the tags once. No page writes
`og:*`, `twitter:*`, `description` or `canonical` itself (`about` stops doing so):
Svelte would keep both copies.

| Page | `<title>` | `og:title` | Description | Card |
|---|---|---|---|---|
| Post with a title | title — site | title | `Author: text` | post card |
| Post without a title | first words — site | author | text | post card |
| Person `/u/:handle` | @handle — site | display name | `Posts by NAME on SITE` | name card |
| Publisher `/p/:id` | name — site | name | same | name card |
| Home | site | site | site description | site image |
| Any other page | unchanged, still "… — RSC" | site | site description | site image |

- Lengths, cut at a word with "…": first words 70 characters, description 200.
- A post with no text and no title uses "Post by AUTHOR".
- A reply's page describes the reply, not the post that started the thread.
- Every page: `og:site_name`, `og:url`, `og:image` with alt text, and
  `twitter:card=summary_large_image`. `og:type` is `article` for a post, `profile` for
  a person or publisher, `website` elsewhere.
- `og:image:width` and `height` are given for our own images only; the size of an admin's
  image is unknown.
- `og:url` is always our address without a query string.
- `rel=canonical`: a remote post's own `http(s)` URL when it has one, otherwise the same
  as `og:url`. "Its own URL" is the item's `sourceLink`, already checked by `safeUrl`. Pages opened with `?before=` get none.
- A viewed post that is a "not available" marker gets `noindex` and the site values.
- A missing post answers 404. When the backend is down, the post and publisher pages
  answer 503 (today: 200, and 404 for a publisher), so search engines try again rather
  than drop the page. Both show a new `+error.svelte` in the site's own style.
- Removing a post you are viewing now goes to the home page: its own page may be a 404.
- `/u/:handle` gets the display name from the timeline's lens, which
  `getLogicalRiverOrEmpty` drops today.

## Shared text rules

`web` writes the tags and `core` draws the card, so both must agree on the text, the photo
and whether a card can be drawn. Three things therefore live in `render/src`, used by both:

- `renderPostHtml()`, moved from `web/src/lib/server/render.ts`. It decides between
  markdown and HTML and always sanitizes; core has no equivalent for remote posts.
- `plaintext()`, moved from `web/src/lib`.
- `cardText()`, new and pure. In: title, author, sanitized HTML, attachments, site name.
  Out: first words, description, card text (300 characters), photo address, `drawable`.

`drawable` is false when any string on the card (text, name, handle or site name) has a
letter outside the Latin script. Name cards follow the same rule.
The bundled fonts have no such letters, and 4 of 4,154 recent posts were affected.
Those pages use the site image, and their card route answers 404.

## The card

JPEG, 1200×630. Orange square with the author's initial, author name (one line), a
thread line leading to the text (up to 5 lines, ending in "…"), the signal waves, a rule
and the site name. With a photo: it fills the right 430 px and the waves are left out.
A PNG or GIF (comics, charts, screenshots) is shown whole instead, on white, in 560 px. A
name card shows the display name and @handle.

**Routes in core**, each with a `web` route of the same path that passes it on without
cookies:

- `GET /post/:id/card.jpg`
- `GET /users/:handle/card.jpg` (web: `/u/:handle/card.jpg`)
- `GET /publishers/:id/card.jpg` (web: `/p/:id/card.jpg`)

- They read as an anonymous visitor through the existing public lookups
  (`projectItem` with no account, `getPublicUser`, `resolvePublisher`). Waiting, hidden, removed and
  unknown all answer 404. A caller can never supply text.
- `og:image` carries `?v=` + a short hash of the card's text, author, site name and photo
  address, so an edit gives a new address. Core ignores `v`.
- Response: `Cache-Control: public, max-age=86400`, `nosniff`. A card whose photo
  failed is sent with `max-age=600`.
- Finished cards stay in memory, 200 at most, oldest out first, keyed by content.
- Four cards at a time, counting the photo fetch and the drawing together. Up to 20 more
  wait; beyond that the answer is 503 with `Retry-After`. Identical requests share one
  drawing.

## Photos

The photo is the post's first image attachment, otherwise the first `<img>` in its
sanitized HTML. `https` only.

- `core` fetches it with the existing guarded fetch (`fetchBounded`: private addresses
  refused on every redirect). It needs two new options: image `Accept` headers, and
  `https` on every redirect too. The caller must check for a 2xx answer and pass the
  blocked-source check (`isTombstoned`).
- 5 seconds in total through the abort signal, so it covers reading the body. 5 MB limit.
- `readCappedBody` returns text; its byte-counting half becomes a shared function.
- Accepted by its first bytes: JPEG, PNG, WebP, GIF. Under 5 KB is treated as an icon and
  skipped. Known ceiling: file size only approximates picture size.
- Takumi leaves out a picture it cannot read without reporting an error, so a 4×4 test
  drawing decides first whether the photo is usable.
- One photo is opened at a time: a 96 KB progressive JPEG inside the pixel limit takes
  hundreds of MB to decode, and four at once came close to the app's 1 GB. Takumi's own
  cache of decoded photos is off for the same reason; finished cards are kept instead.
- Over 16 megapixels is refused before decoding: a 200 KB file can unpack to 8,000×8,000,
  and four at once took more memory than the app has.
- Any failure draws the card without the photo, kept for 10 minutes so it is tried again.
- The photo is drawn into the card and not stored separately.

## Drawing library: Takumi

Same card, in the production image, limited to 2 CPU cores and 1 GB:

| | Takumi 2.24.2 | sharp 0.35.6 |
|---|---|---|
| Per card | 4 ms | 51 ms |
| 40 at once | 0.1 s, 108 MB | 1.0 s, 267 MB |
| Wrapping, "…", layout | built in | ours to write |
| Fonts | passed as bytes | system font configuration |
| 16,000×16,000 px image | refused | refused |
| Age and upkeep | since June 2025, mostly one author | since 2013, broad use |

(The Takumi card also included the thread line and waves.) `satori` needs a second
library to make a picture, and the usual one, resvg-js, last released in March 2024.

Takumi's risk is its age: two major versions in 2026. So:

- only `core/src/cards/draw.ts` imports it; replacing it means rewriting that file;
- the version is pinned exactly, to a release at least two weeks old (2.23.2; the table
  above measured 2.24.2);
- it never touches the network: images are passed as bytes, and emoji come from our font.
  By default it downloads emoji pictures.

Fonts ship in `core/assets/fonts`: Archivo and Noto Emoji (single colour), about 1 MB,
with their OFL licence files.

## Settings

Three optional fields in Admin → Settings, stored in `instance_settings` and returned by
`GET /instance/config`. Empty means the default.

| Key | Limit | Default |
|---|---|---|
| `site_name` | 40 characters | RSC |
| `site_description` | 200 characters | "A social timeline built on open feeds, where people who post here and people who post from their own site are equal citizens." |
| `site_image_url` | `https`, 2,048 characters | `/site-card.jpg`, a Signal image shipped with web |

The site name is used on cards, in previews and in the titles listed above. The word in the navigation stays RSC.

The icon becomes the Signal icon from the mock-up.

## Failure behaviour

- Settings unreachable: defaults, as `getInstanceConfig` already does.
- Drawing fails: 500 and a log line, not kept. The page and its text preview are unaffected.

## Tests

- `card-text`: with and without title, empty, long, cut at a word, emoji, accents, other
  alphabets, markup shown as text.
- Tags: each row of the table; exactly one of each tag; quotes and `</script>` in a title;
  canonical for remote, local, reply and `?before=`; 404 and 503 pages.
- Card routes: a JPEG of the right size; 404 for waiting, hidden, removed and unknown; an
  edit changes the address; the queue limit; the cache limit.
- Photos: private address and redirect to one, too large, too slow, wrong format, broken
  file, very large dimensions. Each still gives a card, and nothing else is fetched.
- Before deploy: the real HTML and cards from the built Cloudron image. After: the operator
  shares a link in the apps they use.

## Not included

Readable post addresses, a sitemap, fonts for other alphabets, uploading a site image, and
cards per theme.
