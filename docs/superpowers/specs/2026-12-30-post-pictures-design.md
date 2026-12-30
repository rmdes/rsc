# Pictures in posts

Status: approved by the operator 2026-12-30 (from the page with today / proposed side by side). Not built yet.
Date: 2026-12-30. Piece 9 of `2026-12-29-indieweb-overall-design.md`; replaces the `ideas.md` entry
"Paste an image into the composer".

## What people get

- **Add pictures** in every composer: choose files, paste a screenshot, or drop one in. Works without
  JavaScript, one row with a file and a description for each picture.
- Pictures stand **under the text**, in their own colours. Several stand side by side. Each has a
  description for people who cannot see it (`alt`), which the form asks for and does not demand.
- A post still needs text.
- Editing a post can take pictures out, add some, and change descriptions.
- Decided by the operator: under the text and not inside it; never in black and white; 4 for each post;
  limits can be changed in Admin; no pictures for guests until they have a real account.

## What happens to a picture

1. **Checked** with `isReadable` (JPEG, PNG, WebP, GIF, at most 16 megapixels), one at a time in
   `cards/draw.ts`, as profile pictures are.
2. **Drawn anew** as a JPEG of at most 1600 pixels on its longer side, upright, on white. Nothing else
   in the file is kept, such as where it was taken. An animated GIF becomes a still picture.
3. **Stored** in SQLite (`post_pictures`), as profile and card pictures are, so a picture lives and dies
   in the same transaction as its post, and in the same backup.
4. **Served** at `/pictures/<id>.jpg` by web, which asks core without cookies. Only for a published post
   of a visible person; anything else is 404. Kept by browsers for an hour at most.
5. **Deleted** with the post, the account, or when an edit takes it out. An upload that no post used is
   deleted after a day. The history of an edited post shows its texts, not earlier pictures.

## Who

- **Guests:** 403. A guest who registers can add pictures from then on.
- **People waiting for approval:** may add them. They wait with the post; only they and the admins see
  them, as `data:` addresses in the pages that show waiting posts. Approving publishes them.
- **Members:** 40 uploads an hour, and a space for all their pictures together.

## Settings (Admin → Settings)

| Setting | Default | Range |
| --- | --- | --- |
| Pictures in one post | 4 | 0 to 10; 0 turns pictures off |
| Largest upload | 10 MB | 1 to 10 |
| Space for each member | 200 MB | 1 to 100,000 |

A lower limit never deletes anything. 10 MB is the ceiling because the whole request is held in memory;
`BODY_SIZE_LIMIT` of web is 11 MB for that. With JavaScript the browser makes pictures smaller before it
sends them, so 4 photos of a phone fit. Without it, one form can send 10 MB in all.

## Out to other sites

- Every render path goes through `itemContentFields` (`domain/feed.ts`): the HTML of an item ends with
  one `<p><img src alt></p>` for each picture, because many readers show only that. `source:markdown`
  stays the text as written.
- Also as `<enclosure>` (RSS) and `attachments` (JSON Feed).
- An RSC site that reads both shows a picture once: an attachment whose address is in the HTML is left
  out when an item is projected. Our sanitizer keeps `alt` from now on.
- On `/post/:id` and `/u/:handle` a picture is `u-photo`.
- The preview card of a post uses its first picture, read from the database and not over the network.

## Code

- `core/src/storage/pictures-sqlite.ts`: add, attach, take out, serve, clean up, space used.
- `core/src/cards/draw.ts`: `fitPicture(bytes)`.
- `core/src/api/picture-routes.ts`: `POST /me/pictures` (raw bytes) → `{ id }`; `GET /pictures/:id`.
- `POST /posts` and `PATCH /posts/:id` take `pictures: [{ id, alt }]`, in order. On `PATCH` the list is
  the whole new list; left out, nothing changes. Ids that are not the author's own, or are used
  elsewhere, refuse the request.
- `projector.ts`: local posts fill `enclosures`, which the pages already show.
- web: `PictureFields.svelte` in the composers; `lib/server/pictures.ts` uploads what a form sent, then
  the action makes the post. If an upload is refused, no post is made and the text stays in the form.

## Not in this version

Pictures inside the text, video and sound, GIFs that move, upload with an API key or MCP, Micropub
(piece 10, which can use `POST /me/pictures`), smaller sizes for small screens.
