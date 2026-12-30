# Copies on Mastodon and Bluesky, and the answers they get

Status: design approved by the operator 2026-12-30 (screens: https://claude.ai/artifact/TJSv3JHBcw3uRffgymnRtE,
private). This text: rev 2, approved 2026-12-30, after a review against the code and one for simplicity. Replaces
piece 5, "Syndication links", of `2026-12-29-indieweb-overall-design.md`.

## Decisions (operator, 2026-12-30)

1. Every member connects their own accounts. Not guests, not people waiting for approval.
2. A tick for each post. Nothing goes out by itself.
3. OAuth on both networks, no app passwords. The least access that works, never direct messages.
4. Access keys are stored encrypted. What unlocks them lives only in the member's browser.
5. Deleting a post deletes its copies. Edits follow where the network allows it.
6. A shared link shows its own card (OpenGraph) on both networks.
7. Likes, shares and answers come back, asked for in public, without a login. They show at once. Members
   remove and block easily; a block by the admin counts for everybody.
8. Webmentions and social networks are two different things: separate lists, blocks and pages. Only code
   is shared.
9. One new package: `@atproto/oauth-client-node`, for the Bluesky login only.

Taken from: `indiekit-syndicator-mastodon` and `-bluesky` (text, replies, pictures), `bsky.rss` (session
kept, an id that belongs to the post, careful retries, a deadline on every request),
`indiekit-endpoint-conversations` (which post an answer belongs to, one answer counted once).

## 1. Connecting

A tab "Other networks", `/settings/networks`. Without `RSC_PUBLIC_URL` it says that the site needs a public address.

**Mastodon.** The member types a server. RSC registers there for this connection (`POST /api/v1/apps`), then sends
the member to `/oauth/authorize`. Scopes: `profile write:statuses write:media read:search`, with `read:accounts` where the
server does not know `profile`. `read:search` is there only to find the post that a reply answers. The way back
has an address of its own for each server, as in the website login: somebody else's server cannot collect a code.
The server's limit of characters is read once and kept with the connection.

**Bluesky.** The member types a handle; the package does the login. Scope: `atproto repo:app.bsky.feed.post blob:image/*`
(tested: granted, and everything else refused). `/bluesky-client.json` describes RSC and holds its public key. The
private key is made once. It proves only who RSC is and opens no account; without it Bluesky ends every
connection after two weeks.

**Both logins are tied to the browser and the member that began them:** a signed cookie for ten minutes and the
member's id, both checked on return, used once. Without that, a stranger could send a member a link that connects them to
the stranger's account. What is kept meanwhile (PKCE, the DPoP key) is only in memory. Ten starts an hour for a member.

**One account** for each network and member. A second browser can only add the same account; another one means
disconnecting first.

**Disconnect** gives the access back, as far as this browser can open it, deletes the member's keys for that network
from all browsers, and ends waiting retries. Copies stay.

**Requests** go only to https, through `checkFetchHop`, with 10 seconds and a size limit, and never follow a redirect with a
key in them (as `redeem` in `website-login.ts`; not `fetchBounded`, which would carry it along). The package gets a
`safeFetch` of ours with the same rules; its own has no time or size limit.

## 2. The key in the browser

- Cookie `rsc.unlock`: 32 random bytes, `HttpOnly`, `Secure`, `SameSite=Lax`, 400 days, renewed when used. Web makes it at
  the first connection. Logging out leaves it.
- One row for each member, network and browser, sealed with AES-256-GCM. The key is HKDF-SHA256 of the cookie, bound to
  member and network: another account in the same browser cannot open it. The row knows the browser by a hash of cookie
  and member id.
- `cookieHeader` and the auth proxy leave the cookie out. Web hands it to core as a header of its own, only on the calls that
  need it: networks, posting, editing, deleting.
- Bluesky's keys change with every use and work once. So each row has its own store and a lock.
- Nothing opened is written to the database, a file or a log. Errors do not leave `core/src/networks/`: the package's carry the
  whole request with its key, and `app.onError` prints objects. Only a code or a message goes to the log.
- The row goes when the network says that the access is over: a 401 to a Mastodon request with the key, or the
  package's "session is gone". Then the tab offers "Connect" as at first, and the copy that failed says why.

**A stolen backup, database or disk opens nobody's account.** It does show who is connected to which account, and holds RSC's
own Bluesky key, with which a thief can pose as RSC but open nothing.

**Somebody who controls the running server** can catch the cookie of every connected member who opens a page while they
are there. They can then write and delete posts as that member, and search on Mastodon. Not read messages, not change the account.

## 3. Writing

Ticks stand below the editor in New post, in replies and at `/reply`, for the networks connected in this
browser. Plain checkboxes, also without JavaScript. The last choice is remembered; the first time they are empty.
Beside them: "public". Copies are always public, whatever the member's default is there.

Right after a post is published, its copies go out in the background. The post never waits or fails because of
one. A post that waits for approval is never copied: those members see no ticks.

**The text** is made from the post's HTML, by one walk that also notes where each link starts and ends:

- Bold, headings and lists become plain text, list items start with "- ". Hashtags stay.
- A bare `@name`, also of a member, gets an invisible sign after the `@` on Mastodon. There it would call a stranger who
  has that name. On Bluesky a member's name is a link to the profile.
- Too long: cut at a word, "…", then the link to the RSC post. Mastodon counts a link as 23; Bluesky has 300 graphemes
  and 3,000 bytes.

| | Mastodon | Bluesky |
|---|---|---|
| Links behind words | address below the text, in order | on the words (facet, UTF-8 bytes) |
| Link to RSC | last line, always | last line, unless the card is the RSC post |
| Card | Mastodon makes it from the first link, so RSC's comes last | sent along |
| Pictures (the first 4, with descriptions) | `/api/v2/media`, waiting until it is ready | `uploadBlob`, at most 2 MB |

**Card on Bluesky**, only without pictures: the first link of the post, or else the RSC post with the card RSC already draws. The
page is read then and there, with the reader of the link cards, which becomes a function of its own: the post's own link card
comes only half a minute later. If the page says nothing, there is no card, and the link stands in the text. A card's picture has
at most 1 MB.

**Real replies**, where RSC knows the post on that network: a page answered at `/reply`, an answer that came back (section 6), or a
copy of the RSC post that is answered. Mastodon looks it up by address, Bluesky in public. If not found: an ordinary post
with the link to the answered page first.

**Shown as** "Also on Mastodon and Bluesky" on the post, with `u-syndication`. Not in feeds.

## 4. Never twice

One row in `post_copies` for each post and network. States: `waiting`, `sending`, `sent`, `refused`, `unclear`. `sending` is written
before the request. The row keeps the network account it is for.

- **Bluesky:** the id there is made from the RSC post, its time and a hash of its id. After an unclear answer RSC looks whether it is
  there (tested: a second one is refused, with an unclear error 500).
- **Mastodon:** the same `Idempotency-Key` each time; a server remembers it for one hour. Servers that only speak Mastodon's language
  may not, so there an unclear answer is the end.
- **Again after 1, 5 and 15 minutes**, then no more. All of that is within the hour. The keys leave memory with it.
- **The form** carries an id. The same form sent twice makes no second copy.
- **After a restart** `sending` is unclear and `waiting` is given up.
- **"Try again"** takes the row in one step, so two clicks send once. After an unclear end it says to look there first: on
  Mastodon this is the only way left to a double post, and the member decides it.
- A form begun as one member and sent as another, after switching accounts, makes no copy.

## 5. Changing and deleting

**Edit.** Mastodon gets every edit, with changed pictures. Bluesky gets the text, once, within five minutes. The edit page says what
happens to each copy, also "not connected in this browser". If the post changed while its copy was on the way, the change
is sent after it.

**Delete.** RSC asks the networks at the same time, at most 10 seconds, and waits for a copy that is on its way; then it deletes the
post in any case. Beside Remove it says that the copies go too, also without JavaScript.

**What is left.** The row of a copy stays until the copy is gone. That covers every case in which RSC cannot delete it: no
answer, a browser that is not connected, a post removed by an admin or through the API. Settings → Other networks lists these, with
address, "Delete there" and "Forget", and also the copies that failed, with "Try again". Below a post its author sees the same.

When an account is deleted, nobody can open its keys any more: copies and the access stay at the networks. The admin pages say so.

## 6. What comes back

**Asked without a login:** Bluesky `getPostThread` at `public.api.bsky.app`; Mastodon `statuses/:id` and `/context` at the member's server. The
names of likes and shares only when their number changed.

**How often:** after a tenth of the copy's age, at least 5 minutes and at most a day, until day 30. If a server says 429 or
nothing, that turn is left out.

**What is taken:** likes and shares (at most 100 names each) and at most 200 answers for each copy, at any depth the network
gives. Text only, at most 20,000 characters, no pictures of people: loading those would tell the networks who reads here. Not taken: the
member's own, copies of RSC posts (also of deleted ones), answers that are not public, and people on Bluesky who ask not to
be shown to visitors without an account.

**Changed or deleted there:** the text follows. An answer that is missing is asked for by itself and goes only if the network says that it is gone:
Mastodon stops at 60 answers without saying so.

**All of it is strangers' data.** Text never goes through the markdown renderer, names lose invisible characters (`seen`), addresses pass
`webUrl`. A Mastodon server says who its answers are from; RSC believes the server the member chose.

**Shown** below the post in a part of its own, "From Mastodon and Bluesky": a line with likes and shares (5 names, then the number), then
the answers. In no timeline, feed, firehose or reply count, and without microformats.

**For you** lists answers to the member's own posts too, like replies from other websites, once they are shown (rmdes, 2026-12-30). Likes and
shares do not count there.

**Reply** below an answer opens the editor. The post is an ordinary reply on RSC with "Answering Mia Fern on Bluesky" above it. With the
tick it is a real reply there. Webmentions are not touched: `u-in-reply-to` stays the RSC post.

## 7. Moderation

| | On the post | In the settings | Effect |
|---|---|---|---|
| Member, own posts | Remove, Block | Other networks: what was removed or waits, blocked people, the setting | Remove: this answer. Block: everything from this person, also likes, now and later |
| Admin | Remove, Block | Admin → Other networks: answers, blocked people | Block: for all members. A member cannot undo it, and it stays when that admin's account goes |

- A person is their DID on Bluesky and `name@server` on Mastodon, so a new handle does not get them past a block.
- What was removed can be shown again. Lifting a block shows nothing by itself.
- The setting: show at once (default), hold until approved, off.
- Nothing here touches webmentions, feeds or bans, and the reverse.

## 8. Data and code

Next free migration (41 today): `network_links` (member, network, browser, account, address, server, limit, last tick, sealed),
`post_copies`, `network_answers`, `network_blocks`, `network_modes`, `network_replies` (which answer a post answers). Setting
`bluesky_client_key`. A member's rows go with the member, answers with the post.

New: `core/src/networks/` (`mastodon.ts`, `bluesky.ts`, `text.ts`, `keys.ts`, `store.ts`, `worker.ts`, `routes.ts`), web
`/settings/networks`, `/admin/networks`, `/connect/…` for the ways back.

Changed: `link-cards/worker.ts` (its reader becomes a function of its own), `cards/draw.ts` (a picture can be drawn smaller), `session.ts`
(the cookie stays out), the forms for posting, editing and removing, `server.ts` and `shutdown.ts` (start and stop of the worker), the guide.

## 9. Not included

Other networks · old posts · several accounts for one network · copies through the API or MCP · calling people on Bluesky
by their handle · blocking a whole server · reading a timeline from there · a site-wide switch.

## 10. Checks

- Tests with false servers for both networks: every rule above, above all sections 2 and 4.
- A test that no opened key, cookie or token is in the database or the log after posting, editing, a refused address and a
  dropped connection.
- A test that a login begun by somebody else, or by another member, connects nothing.
- By hand before the release, with real accounts: connect, post with a link, with pictures, a long text, a reply; edit;
  delete; an answer that comes back; remove; block.
- Still to look up with a real Mastodon server: which scopes it accepts, and the lookup for a reply.
