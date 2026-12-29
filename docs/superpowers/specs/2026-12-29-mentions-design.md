# Mentions and "For you" — design

**Status:** rev 2, approved · **Date:** 2026-12-29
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

- **Peer:** another RSC site whose `/users/rss.xml` is a federation source here that is
  approved, enabled and has governance `allowed`. (`approvedInstancePrefixes` alone is not
  enough: its `activeOnly` lets quarantined sources and other addresses pass.)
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
insert). Guests get 403: they are not on the list and it costs a search per letter.

**Saving.** `createLocalPost` and `editLocalPost` turn plain names into links before storing,
in the same transaction. That covers the web, the API, and a waiting person's posts, which
pass through `createLocalPost` on approval.

- A name is `@` and 1 to 64 of `a-z 0-9 -` in any case. Not before it: a letter, digit, `@`,
  `.`, `/`, `-` or `\`. Not after it: `@`, a letter, or `.` or `_` and then a letter or digit.
  So `me@paul.example`, `@paul@site`, `@paul.com`, `@paul_b` and `\@paul` stay text, and
  `**@paul**`, `(@paul)` and `_@paul_` are names.
- `linkMentions` in `render/src/mentions.ts` parses the text once to learn which stretches of
  the source are code, links, images, link definitions or raw HTML, and looks for names in
  the rest of the source. It does not compare text nodes with the source: quotes, lists and
  entities make them differ.
- **Who:** when a post is edited, first whoever that name already links to in the stored
  text, so a mention never changes its person. Then a visible, registered member here. Then
  the one person of that name on the mutual peers. Nobody, or two: it stays text.
- `@paul` becomes `[@paul](<profile address>)`. The first 10 different people of a post; later
  names stay text.
- Guests can name people here only: their posts never leave the site.
- If the text is, or becomes, too much for the renderer (`overBudget` in `render.ts`, shared)
  or longer than 100,000 characters, it is stored as typed. Each link adds a dozen marks to
  the 5,000 allowed; beyond them the whole post would lose its formatting.
- Without `RSC_PUBLIC_URL` nothing is linked, as posts have no absolute address then. The
  logical store gets the address when it is created, for edits and incoming posts too.

**Editing** shows `@paul` again: a link whose text is `@handle` and that saving would produce
from that text is shortened when the edit form loads (`GET /me/posts/:id/text`, for the
author only). Everything else is shown as stored.

A text sent back as the form showed it, or as it is stored, changes nothing, even if a plain
name in it has got a meaning since. Otherwise `editLocalPost` links first and then compares: if the result equals the stored text there is
no revision, no "edited" mark and no message to peers. Today both edit routes compare what was
sent, before linking; that check goes. The answer carries the stored text.

Existing posts are not touched. The feeds need no change: they carry the link.

## 2. Reading a mention

The link is an ordinary link in sanitized HTML; the sanitizer does not change. With
JavaScript, a link in a post's text opens the hover card if its text is `@handle` and its
path is `/u/<the same handle>`. `PersonName.svelte` keeps its behaviour; its card moves into
`PersonCard.svelte`, used by both. `PostBody.svelte` handles its links by one listener for
the text, not one per link.

- **Someone here:** the card of today, `/u/:handle/card.json`.
- **Someone on a mutual peer:** the same address with `?site=<host>`. It reads core's
  `GET /people/:host/:handle` (public, like the card of someone here; stored data only, no
  request to the other site): the same fields plus `site`, shown as "On rsc.rmdes.be".
- **Following someone elsewhere** uses the actions there are: `?/subscribe` on the home page
  with `<origin>/users/<handle>/feed.xml`, and `?/unsubscribe` on the following page. Whether
  you follow comes from the subscriptions the card's route already reads. If the source has
  to be reviewed first, the card says so.
- **Anyone else:** 404, no card, a plain link.

`person-card.ts` remembers cards by profile address, no longer by handle: `@rmdes` exists on
both sites.

A picture of someone elsewhere is loaded from their site, like the images in their posts.

## 3. People on other sites

**Published:** `GET /people` in core, public, reached as `/api/v1/people`:
`{ "people": [{ handle, displayName, avatar, bio, link, verified, place }] }`, the values of
the hover card, for visible registered members, ordered by handle, at most 5,000 and at most
4 MB.
`cache-control: public, max-age=300`. Nothing changes in `Caddyfile` or `nginx.conf`: the
proxy for `/api/v1` already serves the connected sites (`/api/v1/peers`) this way.

**This is new openness:** until now a member who never posted could be found only by guessing
the handle. From now on anyone can read the list of all members with the public part of
their profile. `RUNNING.md` says so.

**Read:** `core/src/domain/peer-people.ts`, on a timer of its own (61 minutes; a
reading asked for while one runs follows it), once at start, and when an administrator connects a site. For every peer, one after the
other:

1. `<origin>/api/v1/peers` must list this site's `/users/rss.xml` (compared with `pageKey`).
   A clear answer without it (200 without us, or 404) ends the mutual state at once.
2. `<origin>/api/v1/people` replaces the stored list of that origin in one transaction.

A peer that is this site itself is skipped. Anything else (time-out, 5xx, too large, not
JSON) keeps what is stored; each of the two answers counts for 24 hours. An address is parsed
only if it is ASCII and at most 2,048 characters long.
Requests use `fetchBounded` with a 10 second limit, 5 MB, and no redirect to another host.

**Checked before storing.** Each person: handle by the handle rule; bio, place and link through
`validateProfile`, the function their own site saved them with; name at most 200 characters
without invisible ones; avatar 16 hex digits or none. Who fails is left out. At most 5,000.

A dishonest peer can invent people, but only on its own address.

**Used** through one function, `mutualPeople`: joined with the active peers at read time, so
blocking, pausing or disconnecting a site takes effect at once.

## 4. Who was mentioned

Table `mentions`: item, person here, when first, and whether it still holds. One function,
`recordMentions(tx, itemId, html, now)`, takes the `href`s out of the sanitized HTML
(`renderPostHtml` for posts written here; `sanitize` of the HTML for incoming ones, never their
markdown: rendering a hostile feed would hold up everything else), keeps those that are a profile address of
this site (compared with `pageKey`, handle in lower case), looks the handles up, and brings the
rows in line: new ones added, gone ones marked, returning ones restored **with their first
time**, so that an author cannot ring someone's bell again by editing. The first 10 people
count. The author is never recorded.

It runs where text is written:

- `createLocalPost` and `editLocalPost`;
- `reconcileClaim` and the verified copy in `verification.ts`, which writes the presentation
  itself. Only a copy from the host that owns the item's permalink counts (`sameHost`),
  whether it is the one shown or not: a relay's excerpt neither adds nor takes away. New rows
  only if that host is a **mutual peer**. Marking a mention as gone needs no mutual peer.

A mention never costs a post: linking and recording each run in a savepoint; if one fails it is
logged and the post is stored without.

A blog or a relay therefore cannot put itself on someone's page **by a mention**. A plain link
to a profile counts like a picked name: that is what travels.

Items that arrived before a peer became mutual are not looked at again.

## 5. The "For you" page

**`/for-you`**, for registered members (also while they wait for approval). Others are sent
to log in. An entry in the top menu after "explore", with the number of new entries, "99+"
from 100.

**What is in it:** items that mention the member, and items whose parent is a post by the
member; not their own; only what is visible to them anywhere else. An item that is both is a
reply. Replies count from everywhere they show in the conversation, also from rss.chat or a
feed a member added: whoever can answer under your post today can appear here. Newest first by
**arrival here** (`logical_items_v2.created_at` for a reply, the row's time for a mention), then
by date: a post that arrives late is still seen. 30 a page, with the usual cursor. A post released from quarantine keeps its old place and does not count as new.

`projectForYou` in `projector.ts` uses the timeline's own conditions: local posts through the
`posts` table, which a deleted post has left (its logical row stays and looks visible), remote
ones through `ORDINARY_ITEM_VISIBLE_SQL` and `REMOTE_VISIBLE`; then `projectItem`. Hidden,
deleted and banned things therefore vanish here as everywhere, and from the number, which uses
the same conditions. Nothing is copied.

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
marks stay for that visit, also on older pages (their links carry the old time); after a
reload they are gone. The number in the menu goes away at once.

At the upgrade every existing account counts as having seen everything. A new account has no
row and nothing to see.

Routes: `GET /me/for-you?before=`, `POST /me/for-you/seen`, session only, `registeredOnly`.
No API key and no MCP tool for now.

## 6. Data

One migration, the next free number when this merges (the webmentions branch may take one
first). `IF NOT EXISTS` throughout and new tables only, so going back works as described in
`RUNNING.md`.

- `mentions`: `logical_item_id` → `logical_items_v2` ON DELETE CASCADE, `user_id` → `users`
  ON DELETE CASCADE, `created_at`, `gone`; primary key (`user_id`, `logical_item_id`), index on
  the item.
- `for_you_seen`: `user_id` → `users` ON DELETE CASCADE, primary key; `seen_at`. Filled for
  all existing local users with the time of the migration (`INSERT OR IGNORE`).
- `peer_sites`: `origin` primary key; `mutual_at`, the last good answer that listed us;
  `people`, the checked list as JSON, and `people_at`, when it came. No row: not mutual.
  Two times, because a site that lists us stays mutual while its people cannot be read. It is always replaced whole and read by
  one function. On disk, so that posts arriving right after a restart find their people.

`peer_sites` rows whose origin is no longer a peer are deleted by the timer.

## 7. Webmentions

The webmentions branch has its own page `/responses`, where a member decides about responses.
"For you" does not decide anything. Once both are on main, shown replies and mentions from
webmentions can be added to `projectForYou`, by the same rules as `forThread` in
`core/src/webmentions/store.ts`; that is a change of its own.

Agreed between the two sessions, for whichever merges second:

- The webmention sender skips a link whose text is `@handle` and whose path is
  `/u/<the same handle>`: a profile is no target. One condition in `linksIn`
  (`core/src/webmentions/send.ts`) with a test. It asks nothing about federation, because
  webmentions never read feed governance. Until it is there, RSC fetches a profile page once
  and sends nothing.
- In `createLocalPost` and `editLocalPost`, names are linked before the text is stored, and so
  before a webmention job is queued. An edit that changes nothing queues nothing.

## 8. Failure behaviour

- Peers down: mentions of people here keep working; people there stay for 24 hours.
- The count or the page cannot be read: the menu shows no number; the page says so.
- Linking or recording fails: the post is stored without it. A mention never costs a post.
- The hover card of someone who left between two readings leads to their site's 404.

## 9. Tests

- **`linkMentions`:** a table of texts: start, brackets, punctuation, bold, code, fence, link,
  image, definition, HTML, e-mail, `@a@b`, `\@paul`, a quote and a list over two lines, a text
  with an escape or entity elsewhere, emoji before the name, capitals, 11 people, an unknown
  name, two people of one name, 100,000 characters of `@a`.
- **Saving:** create, edit, API, approval of a waiting post, a guest, no public address, too
  long or too many marks after linking. Editing shows `@paul`; saving unchanged makes no
  revision and no message; a name keeps its person when the peer lapses or somebody here takes
  the name meanwhile.
- **Peers:** mutual, one way, 404, 500, time-out, 25 hours, blocked, paused, itself, a list
  with hostile texts, 5,001 people, more than 4 MB,
  a redirect to another host and to a private address.
- **Recording:** a peer's post, its edit that drops the name, its removal; a relay; a one-way
  peer; a quarantined one; a blog; a verified copy; a name dropped and added again (old time,
  not new); a failure while recording keeps the post; an own mention; 11 people.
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
