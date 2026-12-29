# Mentions and "For you" — design

**Status:** rev 1, for review · **Date:** 2026-12-29
**Mock-up:** https://claude.ai/artifact/3xMEvHNEKt2tLZS7bfvqSY

Steps 2 and 3 of "people on RSC", built and deployed together: a mention nobody is told
about is half a feature. Step 1 is `2026-12-29-profiles-design.md`. Webmentions
(`2026-12-29-webmentions-design.md`, another branch) join later, see "Webmentions".

## Problem

`@paul` in a post is plain text. Nobody learns that they were mentioned or answered, unless
they come across the post. People on a connected RSC site cannot be named at all.

## Decisions by the operator

- Only people can be mentioned, never feeds (`/p/` pages of blogs and podcasts).
- Only people on this site and on sites connected **both ways**. rss.chat is connected one
  way and stays out.
- The text always shows `@paul`, never `@paul@site`. The list and the hover card name the
  site of someone who is elsewhere.
- "For you" holds mentions and direct replies, nothing else.

## Words

- **Peer:** another RSC site whose `/users/rss.xml` is an approved, enabled and allowed
  federation source here (`approvedInstancePrefixes(raw, { activeOnly: true })`).
- **Mutual peer:** a peer that also lists this site, confirmed within the last 24 hours.
- **Profile address:** `<origin>/u/<handle>`.

## 1. Writing a mention

**The list.** Typing `@` and at least one letter opens a list under the cursor: picture,
name, `@handle`, and the site for people elsewhere. It matches the start of the handle or of
a word in the name; people here come first; at most 8. Arrow keys, Enter or Tab pick, Escape
closes; a tap works. It is a Carta extension in `MarkdownComposer.svelte`, placed like the
emoji list. Without JavaScript there is no list; typing works all the same.

Picking inserts `@paul `. If saving would resolve that to somebody else, it inserts the full
link `[@rmdes](https://rsc.rmdes.be/u/rmdes) ` instead.

**`GET /me/people?q=`** answers the list: logged in, registered, `q` 1 to 64 characters.
Each entry: `handle`, `displayName`, `avatar`, `site` (null here), `insert` (the text to
insert). Guests get 403, so the route is no way to collect names.

**Saving.** `createLocalPost` and `editLocalPost` turn plain names into links before storing,
in the same transaction. That covers the web, the API, and a waiting person's posts, which
pass through `createLocalPost` on approval.

- A name is `@` and 1 to 64 of `a-z 0-9 -` in any case, after the start, white space or an
  opening bracket or quote, and not followed by `@`, `_`, a letter, or a dot and a letter
  or digit. So `me@paul.example`, `@paul@site` and `@paul.com` stay text.
- Only in running text: not in code, links, images or raw HTML. `linkMentions` in
  `render/src/mentions.ts` finds the text nodes with the installed markdown parser and
  replaces in the source by position, right to left. A node whose source differs from its
  value (an escape, an entity) is left alone. A text beyond the renderer's limits is stored as
  typed.
- **Who:** a visible, registered member here; otherwise the one person of that name on
  the mutual peers. Nobody, or two: it stays text.
- `@paul` becomes `[@paul](<profile address>)`. The first 10 different people of a post; later
  names stay text.
- Guests can name people here only: their posts never leave the site.
- A result over 100,000 characters: stored as typed.
- Without `RSC_PUBLIC_URL` nothing is linked, as posts have no absolute address then.

**Editing** shows `@paul` again: a link whose text is `@handle` and that saving would produce
from that text is shortened when the edit form loads (`GET /me/posts/:id/text`). Everything
else is shown as stored. Saving an unchanged form changes nothing.

Existing posts are not touched. The feeds need no change: they carry the link.

## 2. Reading a mention

The link is an ordinary link in sanitized HTML; the sanitizer does not change. With
JavaScript, a link in a post's text opens the hover card if its text is `@handle` and its
path is `/u/<the same handle>`. `PersonName.svelte` keeps its behaviour; its card moves into
`PersonCard.svelte`, used by both. `PostBody.svelte` handles its links by one listener for
the text, not one per link.

- **Someone here:** the card of today, `/u/:handle/card.json`.
- **Someone on a mutual peer:** `/people/<host>/<handle>/card.json`, from the stored list
  (section 3): the same fields plus `site`, shown as "On rsc.rmdes.be". "Open profile" is the
  link itself; Follow subscribes to `<origin>/users/<handle>/feed.xml` through
  `POST /me/subscriptions`, unfollow ends it. A subscription waiting for review says so.
- **Anyone else:** 404, no card, a plain link.

A picture of someone elsewhere is loaded from their site, like the images in their posts.

## 3. People on other sites

**Published:** `GET /people` in core, public, reached as `/api/v1/people`:
`{ "people": [{ handle, displayName, avatar, bio, link, verified, place }] }`, the values of
the hover card, for visible registered members, ordered by handle, at most 5,000.
`cache-control: public, max-age=300`. Nothing changes in `Caddyfile` or `nginx.conf`: the
proxy for `/api/v1` already serves the connected sites (`/api/v1/peers`) this way.

**Read:** `core/src/domain/peer-people.ts`, on a timer of its own (61 minutes, `onlyOne`),
once at start, and when an administrator connects a site. For every peer, one after the
other:

1. `<origin>/api/v1/peers` must list this site's `/users/rss.xml` (compared with `pageKey`).
   A clear answer without it (200 without us, or 404) ends the mutual state at once.
2. `<origin>/api/v1/people` replaces the stored list of that origin in one transaction.

A peer that is this site itself is skipped. Anything else (time-out, 5xx, too large, not
JSON) keeps what is stored; after 24 hours without a good answer it no longer counts.
Requests use `fetchBounded` with a 10 second limit, 5 MB, and no redirect to another host.

**Checked before storing.** Each person: handle by the handle rule; texts through the same
limits and character rules as a profile (`validateProfile`'s), cut or dropped rather than
refused; link `http(s)`; avatar 16 hex digits. An entry with a bad handle is skipped.
At most 5,000.

A dishonest peer can invent people, but only on its own address.

**Used** through one function, `mutualPeople`: joined with the active peers at read time, so
blocking, pausing or disconnecting a site takes effect at once.

## 4. Who was mentioned

Table `mentions`: item, person here, when. One function, `recordMentions(tx, itemId, html,
now)`, takes the `href`s out of the sanitized HTML (`renderPostHtml`), keeps those that are a
profile address of this site (compared with `pageKey`, handle in lower case), looks the
handles up, and makes the rows for the item match: new ones added, gone ones deleted, others
left with their time. The first 10 people count. The author is never recorded.

It runs where text is written:

- `createLocalPost` and `editLocalPost`;
- `reconcileClaim`, when the presentation of a remote item changed, only if the source's host
  is a **mutual peer** and also owns the item's permalink (`sameHost`). A relay or a blog
  cannot put itself on someone's page.

A plain link to a profile counts like a picked name: that is what travels.

An item of a peer that arrived just before the peer became mutual is not looked at again.

## 5. The "For you" page

**`/for-you`**, for registered members (also while they wait for approval). Others are sent
to log in. An entry in the top menu after "explore", with the number of new entries, "99+"
from 100.

**What is in it:** items that mention the member, and items whose parent is a post by the
member; not their own; only what is visible to them anywhere else. An item that is both is a
reply. Newest first by **arrival here** (`logical_items_v2.created_at` for a reply, the row's
time for a mention): a post that arrives late is still seen. 30 a page, with the usual cursor.

`projectForYou` in `projector.ts` uses the visibility rules of the timeline
(`ORDINARY_ITEM_VISIBLE_SQL`, `REMOTE_VISIBLE`, `personVisibleSql`) and `projectItem`. Hidden,
deleted and banned things therefore vanish here as everywhere, and from the number. Nothing is
copied.

**Each entry** is the post as in a timeline, with a line above: "Mentioned you" or "Replied to
you", and for a reply the start of the member's post (`cut`, 140 characters), linked. Reply
works on the spot, as in the timeline.

**The number** is a count of entries that arrived after `for_you_seen.seen_at`, counted up to
100, in the answer of `GET /me` (`forYouNew`). It is not live: it follows as the member moves
through the site.

**Seen.** Reading the page changes nothing: SvelteKit loads pages on pointing at a link. The
page answers `asOf`, the newest arrival it knows, and marks what is newer than `seen_at` as
new. Shown in a browser, it sends `?/seen` with `asOf`; without JavaScript there is a button
"Mark all as seen". `POST /me/for-you/seen` never moves backwards and never past now. The
marks stay for that visit; the number in the menu goes away at once.

At the upgrade every existing account counts as having seen everything. A new account has no
row and nothing to see.

Routes: `GET /me/for-you?before=`, `POST /me/for-you/seen`, session only, `registeredOnly`.
No API key and no MCP tool for now.

## 6. Data

One migration, the next free number when this merges (the webmentions branch may take one
first). `IF NOT EXISTS` throughout and new tables only, so going back works as described in
`RUNNING.md`.

- `mentions`: `logical_item_id` → `logical_items_v2` ON DELETE CASCADE, `user_id` → `users`
  ON DELETE CASCADE, `created_at`; primary key (`user_id`, `logical_item_id`), index on the
  item.
- `for_you_seen`: `user_id` → `users` ON DELETE CASCADE, primary key; `seen_at`. Filled for
  all existing local users with the time of the migration (`INSERT OR IGNORE`).
- `peer_sites`: `origin` primary key, `mutual_at` (last good answer that listed us, null when
  not mutual).
- `peer_people`: `origin` → `peer_sites` ON DELETE CASCADE, `handle`, `display_name`,
  `avatar`, `bio`, `link`, `verified`, `place`; primary key (`origin`, `handle`).

`peer_sites` rows whose origin is no longer a peer are deleted by the timer.

## 7. Webmentions

The webmentions branch has its own page `/responses`, where a member decides about responses.
"For you" does not decide anything. Once both are on main, shown replies and mentions from
webmentions can be added to `projectForYou`; that is a change of its own. A post mentioning
someone on a peer may also cause a webmention to their profile address, which RSC refuses
(only posts are targets). Nothing appears twice because of this design.

## 8. Failure behaviour

- Peers down: mentions of people here keep working; people there stay for 24 hours.
- The count or the page cannot be read: the menu shows no number; the page says so.
- Naming people fails: the post is stored as typed. A mention never costs a post.
- The hover card of someone who left between two readings leads to their site's 404.

## 9. Tests

- **`linkMentions`:** a table of texts: start, brackets, punctuation, code, fence, link,
  image, HTML, e-mail, `@a@b`, escape, entity, emoji before the name, capitals, 11 people, an
  unknown name, two people of one name, 2 MB of `@`.
- **Saving:** create, edit, API, approval of a waiting post, a guest, no public address, too
  long after linking; editing shows `@paul`, and saving unchanged changes nothing.
- **Peers:** mutual, one way, 404, 500, time-out, 25 hours, blocked, paused, itself, a list
  with hostile texts, 5,001 people, a redirect to another host and to a private address.
- **Recording:** a peer's post, its edit that drops the name, its removal; a relay; a one-way
  peer; a blog; an own mention; 11 people.
- **"For you":** reply, mention, both, own, hidden, deleted, a waiting author, order by
  arrival, pages; count equals entries for each of these; seen never backwards; pointing at
  the link changes nothing; another member's page cannot be read.
- **`GET /people`:** no guest, nobody waiting, banned or deleted.
- **Browser:** list by keyboard, mouse and touch, inside the dialog and in the reply form;
  card for people here and elsewhere, follow and unfollow; the page without JavaScript;
  380 and 1280 px, light and dark; the menu on one line at 380.
- **Both ends:** two instances of the image, connected both ways: mention, reply, edit,
  delete, ban, disconnect.

## Not included

E-mail, push messages and sounds; muting a person; replies further down a conversation; new
followers; mentions in names or bios; mentions of feeds; a redirect from an old handle;
API key and MCP access to "For you".
