# RSC API

Programmatic access to an RSC instance. Everything here is served by the web
app under `/api/v1/`, except the public addresses that go straight to core: the feeds,
the push callbacks, [`/webmention`](#webmentions-no-key) and [Micropub](#micropub-an-apps-own-key). The base URL is just your instance:

```
https://rsc.example.org/api/v1
```

Several surfaces need no key at all: the **public firehose** below, every RSS /
JSON feed the instance already publishes, and anonymous read endpoints listed
in [Reading](#reading). Feeds remain the primary integration surface — this API
exists for the things a feed can't express (writing, and reading your own
personal timeline). If a feed reader can do the job, use a feed.

---

## Getting a key

**Settings → Apps**, or go straight to `/settings/apps`.

Keys are self-serve and available to registered accounts that an admin has
approved — a guest session, or an account still waiting for approval, can't mint
one. When you create a key you tick the permissions it
carries; a key can only do what its permissions allow, and the permission set
is fixed at creation.

The key is shown **once**, at creation. It is stored hashed, so it cannot be
recovered afterwards — if you lose it, revoke it and create another.

Keys look like `rsc_…`. Send one as the `x-api-key` header:

```bash
curl -H "x-api-key: rsc_your_key_here" \
  https://rsc.example.org/api/v1/me/timeline
```

### Permissions

| Permission | Grants |
|---|---|
| `timeline:read` | Read your personal timeline |
| `posts:read` | Read your own posts |
| `posts:write` | Create, edit, **and delete** your posts |
| `follows:write` | Follow/unfollow accounts, subscribe/unsubscribe feeds |
| `profile:write` | Change your handle and display name |

Grant the narrowest set that does the job. Note that `posts:write` is not
separable — a key that can post can also delete your posts. If you're
building something that only publishes, that key can still destroy; treat it
accordingly.

Admin operations are a separate key tier with its own prefix and issuance
route — not self-serve here. See [Admin](#admin) below.

### Rate limit

**300 requests per hour per key**, sliding window. Exceeding it returns an
error with a `tryAgainIn` value in milliseconds. The limit is per key, so
separate integrations should use separate keys — they then fail independently
instead of starving each other.

Creating and editing posts has a second limit: **30 per account per 10 minutes**,
shared by all of the account's keys and the web UI. Over it you get a `429` without
a `code`; wait a few minutes and retry.

Two more are counted per account and shared the same way: **5 name changes an hour**
and **60 follows an hour** (subscribing to a feed counts as a follow, an OPML import as
one). Over either you get a `429` without a `code`; retry in an hour.

Deleting a like, repost or bookmark without words counts with making them: **300 per account per 10 minutes**.

---

## Errors

Every error is JSON: `{"error": "..."}` with a meaningful status.

| Status | Meaning |
|---|---|
| `400` | Malformed body, or a field failed validation |
| `401` | Missing key, invalid key, or the key lacks the required permission |
| `403` | Authenticated, but not yours to touch (someone else's post, a remote post), or adding a feed before an admin has approved the account |
| `404` | No such post, user, or subscription |
| `409` | Idempotency conflict, the target isn't a local post, or 10 posts are already waiting for approval |
| `422` | The address to subscribe to is not a feed; see [Follows and subscriptions](#follows-and-subscriptions) |
| `429` | Subscription cap reached, api key limit reached, the public firehose at instance-wide or per-IP concurrent-connection capacity, the public firehose's per-IP connection-*attempt* rate limit, or an api-key rate limit — see `code` in the body for the rate-limit case (`RATE_LIMITED`, carries `tryAgainIn`, retry after that many ms). The firehose connection-attempt limit is also transient — back off ~60s and retry. So is the post limit (`too many posts`): wait a few minutes. The name-change and follow limits reset within an hour. Every other cause here is durable: don't retry (an api key limit needs a revoke first) |

`401` deliberately does not distinguish "no key" from "wrong permission" —
don't parse the message to tell them apart.

---

## Public firehose (no key)

```
GET /api/v1/firehose/stream
```

Server-Sent Events. Every publicly visible post written on the instance as it appears —
anonymous, so it shows exactly what a logged-out visitor would see. Likes and bookmarks
without words are left out. Hidden,
tombstoned and quarantined items are excluded, and re-evaluated on replay:
something removed after you saw it arrives again as a removal frame.

```bash
curl -N https://rsc.example.org/api/v1/firehose/stream
```

A `: hb` heartbeat comment is sent periodically to keep the connection alive —
**expect roughly 15 seconds of silence before the first byte** if the instance
is quiet. That is not a hang.

Reconnecting: the browser `EventSource` sends `Last-Event-ID` automatically.
With a raw client, pass the last `id:` you saw as `?last=`. If the cursor is
too old or the journal has reset, the stream answers with a `reset` event —
resubscribe from scratch rather than assuming continuity.

Connections are capped instance-wide and per IP; over either cap the endpoint
returns `429` (durable — don't retry until a connection frees up). New
connection *attempts* from one IP are separately rate-limited over a rolling
~60s window; over that limit the endpoint also returns `429`, but this one is
transient — back off and retry.

---

## Webmentions (no key)

```
POST /webmention        # not under /api/v1
```

How another site says that one of its pages answers or links to a post here
([W3C Webmention](https://www.w3.org/TR/webmention/)). A form with two fields:

```bash
curl https://rsc.example.org/webmention \
  --data-urlencode source=https://jane.example/my-answer \
  --data-urlencode target=https://rsc.example.org/post/POST_ID
```

RSC reads the page at `source` shortly afterwards. It must link to `target`. Mark it up as an
`h-entry` with `u-in-reply-to` (or `u-like-of`, `u-repost-of`, `u-bookmark-of`) to be more than
a mention. Send the same pair again when the page has changed or is gone.

| Status | Meaning |
|---|---|
| `202` | Accepted, `{"ok": true}`. It does not say whether the page will be read or shown: the member decides, and may take none |
| `400` | An address is missing or malformed, `source` is on this site or on an IP address, or `target` is not a post here that takes responses |
| `404` | This instance has no public address and takes none |
| `429` | More than 120 notices an hour from you, or 600 about pages of that site from everybody |
| `503` | Too many pages wait to be read. Try again later |

A post that takes responses names this address in `<link rel="webmention">`.

### Deciding about responses

The pages *Responses* and Admin → Webmentions use these routes in core. They need a signed-in
session, not a key: a registered member for `/me`, an admin for `/admin`. A member sees and
changes only responses to their own posts.

```
GET    /me/webmentions               # ?state=waiting|shown|hidden, q, limit, cursor
POST   /me/webmentions/:id           # {action, changedAt}
POST   /me/webmentions/rules         # {action: "allow"|"block", site}
DELETE /me/webmentions/rules/:id
GET    /me/webmentions/settings      # mode, siteOn, rules, waiting
PUT    /me/webmentions/settings      # {mode: "accept"|"hold"|"off"}

GET    /admin/webmentions            # the same five, for all members
POST   /admin/webmentions/:id
POST   /admin/webmentions/rules
DELETE /admin/webmentions/rules/:id
GET    /admin/webmentions/settings   # on, defaultMode, rules, audit, failures
PUT    /admin/webmentions/settings   # {on, defaultMode}, either or both
```

`action` on a response is `approve`, `hide`, `show`, `block-person` or `block-site`.
`changedAt` is the time from the list. If the response has changed since, the answer is `409`.
So it is for the 1,001st rule of one owner. A member can make 300 changes an hour, then `429`.
What also came by feed is in no list.

---

## Reading

### Reads that need no key

Alongside the firehose and the feeds, five read endpoints are reachable
anonymously. They return exactly what a logged-out visitor sees — nothing
personal, nothing from a source under review:

```
GET /api/v1/timeline           # the public timeline
GET /api/v1/post/:id           # a single item
GET /api/v1/post/:id/thread    # an item with its ancestors and replies
GET /api/v1/users/:handle/profile      # what a member says about themselves
GET /api/v1/users/:handle/avatar.jpg   # their picture
GET /api/v1/people             # every member, for the hover card and mentions
GET /api/v1/people/:host/:handle       # a person on a site connected both ways
GET /api/v1/peers              # the sites this one is connected to
```

`/post/:id/thread` covers `/post/:id`: for a visible item it carries the same
record, and for an item hidden from you it either answers `404` identically or
returns a neutral placeholder connecting replies you *can* see. Prefer the
thread endpoint unless you specifically want the single-item shape.

The thread also holds what other sites answered (see [Webmentions](#webmentions-no-key)):

- `deleted`: `true` for a deleted post, see below.
- `goes`, only if the item asked for is an event: who answered, each person once with the latest answer: `answer` (`yes`, `no`, `maybe`, `interested`), `name`, `site` (`null` for a member here), `url` (a member's
  page as a path, or the answer on its own site), `picture`, `member` (`{handle, avatar}` or `null`) and `words` (`{id, text}` of the post here that has some, or `null`).
- `replyAddress`, on every item: the address it answers, where the original stands, or `null`.
- `pageCard`, on every item: what RSC read of the web page a member's post answers, or `null`. It has
  `id`, `url`, `site` (the host), `title`, `summary`, `author` (`{name, url}`; any of these five can be
  `null`), and `authorPhoto` and `picture`, `true` if there is one. The pictures are at
  `/page-card/<id>/author.jpg` and `/page-card/<id>/picture.jpg` on the site, outside `/api/v1`.
  The words are a stranger's, as plain text: escape them.
- `linkCard`, on every item: what RSC read of the page the post points to, or `null`. See
  [Link cards](#link-cards).
- `postKind`, `titleIsText` and `act`, on every item: see [Kinds of posts](#kinds-of-posts).
- `answers`, only on the item asked for and the first one, and in timelines and For you on every reply: whom it answers, or `null`. `name`, `from` (`null` for a member here, `web`,
  `mastodon` or `bluesky`), `handle`, `site`, `picture`, `person` (`false` for a feed or a page), `text` (the title or the first words), `url` (a path
  here or an address), `gone` (`true`: nobody may see it, and the rest is empty), `address` (where the original stands, `null` for Mastodon and Bluesky) and `start`: what began the conversation, if that is something else (`name`, `text`, `url`).
- `parentFeed`, on a reply to a post RSC has: the feed of that post, `title` and either the `handle` of a member here or `url`.
- `responses.replies`: the shown replies to all posts of the conversation, those below the item asked for last. At most 200 below it and 200 elsewhere. Each has `id`, `postId`,
  `page`, `site`, `authorName`, `authorUrl` (or `null`), `content`, `publishedAt`, `picture` (an https address on
  the person's own site, or `null`), `network` (`mastodon` or `bluesky` if a bridge such as Bridgy sent it from there, else `null`)
  and `answers`, the ids of the members' posts that answer it.
  With `far: true` a connected site tells it of its own post: it is not stored here as a webmention, has a `handle` if it is from a network, `postId` can also be the id of another such answer, and
  `to=<id>` does not work for it.
- `rows`: who liked, reposted, quoted, bookmarked or mentioned the post that was asked for, from here and elsewhere together, each
  once. One row for each `kind` (`like`, `repost`, `quote`, `bookmark`, `mention`) that has any: `count`, the same number as at the buttons,
  and `people`, at most 100, members first: `name`, `from` (`null` for a member, `web`, `mastodon` or `bluesky`), `handle`, `site`, `url` (their
  page, a path for a member; for a quote or a mention what they wrote) and `picture`. Bookmarks of members are not in it.
- `fromNetworks.answers`: what people answered to the copies of the conversation's posts on Mastodon and Bluesky, oldest first. `postId` is the post whose copy it
  answers, `parentKey` the answer or the post here that it answers, or `null`. `fromNetworks` is `null` if there are none. Text, names and addresses are strangers', as plain text.
- `webmentionEndpoint`: where to send a response to this post, or `null` if it takes none.
- `answering`: the response this post answers, or `null`.

`content` is HTML from a stranger's page and **not yet cleaned**: sanitize it before you show
it. A deleted post answers `410` with the same record and `deleted: true`: `nodes` holds the
conversation around it, or is empty if there is none.

`/users/:handle/profile` answers `{handle, displayName, profile}`. `profile` holds `bio`,
`role`, `pronouns`, `place`, `links` (`[{url, verified}]`) and `avatar`, the version of the
picture or `null`. Empty fields are `""` or `[]`. All of it is plain text that a member
wrote: escape it before you put it in a page. The picture is a 256 × 256 JPEG; without one
the answer is `404`. Both answer `404` for someone who is unknown or waiting for approval.

`/people` answers `{people: [{handle, displayName, avatar, bio, link, verified, place}]}`:
registered, approved members, by handle, at most 5,000. `bio` is cut to 150 characters.
`/people/:host/:handle` answers the same fields with `site` and `origin`, or `404`. The text
from another site is as untrusted as any.

### Kinds of posts

Every item in a timeline, a thread and `/post/:id` has:

| Field | |
|---|---|
| `postKind` | the first that fits: `reply`, `repost`, `like`, `bookmark`, `quote`, `rsvp`, `event`, `video`, `recording`, `photo` (no headline), `article` (a headline), `note` |
| `titleIsText` | `true` if the title only repeats the text or how it starts: show one of them |
| `act` | what the post does with another page, or `null`. Always `null` for a post with a parent here or with `inReplyToRef` |

`event` is `{start, end, place}` (and `cancelled: true`, if it is) if the post is an event, else `null`; the same field is in `act.item`, `linkCard` and `pageCard`. `start` and `end` are as the organiser wrote them, by the clock at the place:
`2027-01-23` or `2027-01-23T10:00`, with `+01:00` or `Z` behind the time if a zone was given. `end` and `place` can be `null`.

`act` holds:

| Field | |
|---|---|
| `does` | `reply`, `repost`, `like`, `bookmark`, `quote` or `rsvp` (whether the author goes to an event) |
| `answer` | for `rsvp`: `yes`, `no`, `maybe` or `interested`; else `null` |
| `url` | the address of the other page, `http` or `https`; `null` if `gone`, since it can hold the words of a title |
| `words` | `true` if the post has something of its own: words, or an attached picture, sound or video |
| `item` | the other page, if it is a post here that a visitor may see, as it is now: `id`, `author`, `person` (`false`: a feed), `title` (or `null`), `text` (at most 300 characters) and `picture` (an `https` address, a path on this site, or `null`). Else `null` |
| `gone` | `true` if the other page is a post here that may not be shown, or an address of this site that shows nothing |

The words are a stranger's, as plain text: escape them. A block of the text that says only what `act` says
("Liked Coast paths") is left out of `content`; `contentMarkdown` is then `null`. Likes, bookmarks and RSVPs without words
are in the timelines of those who follow and on the page of the feed or member, not in the public timelines, and they and
reposts without words take no reply. In a post written here `content` is only the words: `""` for a like, repost or
bookmark. What RSC learns from a post's own page comes later and sends no event on any stream.

### Tags

`tags`, on every item: `[{name, inText}]`, at most 50. `name` is the hashtag as it was first written, without the `#`; `inText` is `false` for one that a feed sent apart from its text. In the feeds of this site they are `<category>` (RSS) and `tags` (JSON).

```
GET    /timeline?tag=TAG                  # all public posts with it, also replies; upper and lower case are the same
GET    /timeline?tag=TAG&author=HANDLE    # only of a member; or publisher=ID, only of a feed
GET    /tag/TAG/feed.xml                  # the same as a feed, with the same two parameters
GET    /me/tags                           # those the signed-in member follows; nobody else can ask
POST   /me/tags                           # {tag, author?|publisher?, on: true|false}: follow or stop, for approved members
```

Posts of followed tags are in `followed_by=HANDLE` only when that member asks. Then `byTag` names the tag, unless they follow the author anyway.

### Channels and what is read

For a signed-in, registered member, and only about themselves:

```
GET    /me/channels            # {channels: [{id, name, kind, unread, opml?, isPublic?}], all, follows: [{kind, ref, since, isPerson, waiting, channels}]}
POST   /me/channels            # {name}
PATCH  /me/channels/ID         # {name}; not 'people'
DELETE /me/channels/ID         # only a channel of one's own; what was only there is in 'feeds' again
PUT    /me/channels/order      # {channels: [ID, …]}
PUT    /me/channels/links      # {kind: 'feed'|'person'|'tag', ref, channels: [ID, …]}: in these and no others
POST   /me/channels/ID/feeds   # {add: [SOURCE_ID, …]} or {remove: […]}, at most 200: many feeds into it or out of it; {moved}
POST   /me/channels/ID/opml    # an address for its OPML feed, or another one: the old one ends
PUT    /me/channels/ID/opml    # {isPublic}: on the member's profile or not; not 'people'
POST   /me/subscriptions/remove  # {sourceIds: […]}, at most 200: unsubscribe from many; {removed}
POST   /me/read                # {ids: [POST_ID, …]}, or {channel: ID|'all', asOf}: everything there up to the `asOf` of the timeline
GET    /timeline?channel=ID    # 404 for anybody else's
```

The OPML feed of a channel is `/users/HANDLE/opml/KEY.opml` (on the web `/u/HANDLE/opml/KEY.opml`), open to whoever has the address, where `KEY` is `opml` above. It holds only what `/users/HANDLE/follows` holds. That list has `channels: [{name, opml, holds}]` for the channels on the profile, and `/users/HANDLE/stats` counts `following` (people) and `feeds` apart.

`people` and `feeds` are there from the start. `POST /me/subscriptions` takes `channels`, used only for a feed that is newly followed. In `channel=ID` and `followed_by` of oneself, posts have `unread: true` and the answer has `asOf`.

### Likes, reposts, bookmarks, quotes and RSVPs

Each is a post of the member's own. The web app makes them with these routes in core. They need a signed-in
session, not a key, of a registered member an admin has approved:

```
POST   /acts          # {does: "like"|"repost"|"bookmark", post: ID | card: ID | url: URL}, without words
POST   /posts         # {content, act: {does: …|"quote", post: ID | card: ID | url: URL}}, with words; {content, quote: ID} is a quote of a post
                      # {does: "rsvp", answer: "yes"|"no"|"maybe"|"interested", …}: the same two; another answer changes the one there is
DELETE /posts/:id     # takes it back
POST   /posts         # {title, content?, event: {start, end?, place?}} makes an event
PATCH  /posts/:id     # {title, content, event: {…}}: another date or place
POST   /posts/:id/cancel  # it does not take place; the post stays, and there is no way back
```

`start` and `end` are `2027-01-23` or `2027-01-23T10:00` with `+01:00`, `Z` or nothing behind it (the clock at the place). What is wrong with an event answers `400` with `code` `start`, `end` or `place`.

`post` and `quote` are ids of posts here; core finds the address. `card` is what `POST /me/page-cards` made of a page elsewhere for the same member; `url` is for a page it could not read. `act` and `quote` do not go with `inReplyTo`, `answers`, `replyPage` or `answerThere`. A like, repost or bookmark without words stands for
what it is about.

| Status | Meaning |
|---|---|
| `201` / `200` | `{id}`: a new one / the one the member had already. With words it answers as any post |
| `409` | `code: "had"`, `id`: the member has one with words already. Words for one that has none are added to it: `200`; or the page has to be read again |
| `400` | A field is wrong, or a quote has no words |
| `401` | No session |
| `403` | `{error, code}`: `code` is `guest` or `waiting` (for approval) |
| `404` | The post is unknown, hidden or gone, or has no address |
| `429` | More than 300 likes, reposts and bookmarks, made or taken back, in 10 minutes. With words, or about a page elsewhere, they count as posts |

A like, repost or bookmark without words cannot be edited, by session or key: `403`. An edit of a quote changes its words.

```
POST /numbers         # {posts: [ID, …]}, 1 to 500
```

answers `{numbers: {ID: {reposts, likes, mine}}}`, with or without a session. The numbers add up members here, feeds,
webmentions and what came back from Mastodon and Bluesky, only of what may be seen; one like counts once, whatever ways
it came. `mine` holds the ids of the reader's own `repost`, `like` and `bookmark`, each or `null`; it is `null` without a
registered member's session. How many bookmarked a post is not told. A post nobody can like is left out.

In a member's feed such a post begins with `<p>Liked <a class="u-like-of" href="…">…</a></p>` (`Reposted`, `u-repost-of`;
`Bookmarked`, `u-bookmark-of`; `Quoted`, `u-quotation-of`), then its words. Likes and bookmarks without words come besides
the newest posts, as many again at the most, and are not in the feed of all posts.

### Link cards

Every item in a timeline, a thread and `/post/:id` has `linkCard`:

| Field | |
|---|---|
| `kind` | `own`: the page of the post itself, for a post with a title. `link`: the page of its `act`, else the first page the text links to |
| `url` | the address that answered, after redirects |
| `site` | its host |
| `title` | the page's title or `null`; always `null` for `own`, since the post has it |
| `summary` | the page's description, or `null`; also `null` if the post has the same words |
| `picture` | the `https` address of the page's picture on its own site, or `null` |
| `whole` | `true` if the picture is square or upright, so that a wide frame would cut it |

These are the page's OpenGraph tags, or what stands in for them. Title and summary are a stranger's words,
as plain text: escape them. RSC does not check that the picture still loads.

`linkCard` is `null` until the page has been read, and stays so if the page says nothing of itself
or cannot be read; if it is a post here that may not be shown, or that `act` gives as `item`; for posts by guests and replies to a web page; once the card was
removed; and while cards are off for the site, the feed or its instance. A card that arrives sends no event on any stream, and the firehose and
the feeds carry none. The key's owner may have cards off for themselves: the API still gives them.

The web app switches cards with these routes in core. They need a signed-in session, not a key: a
registered member, or an admin for `/admin`.

```
DELETE /posts/:id/link-card          # from your own post, for good
PUT    /me/link-cards                # {show: true|false}, what you see yourself
DELETE /admin/items/:id/link-card    # from any post, for good
PUT    /admin/sources/:id/link-cards # {on: true|false}, a feed or an instance
PATCH  /admin/settings               # linkCards: true|false, among the other settings
```

`linkCards` tells the state of each switch: in `/me` the member's, in `/admin/sources/:id` that feed's, in
`/admin/settings`, `/admin-api/settings` and `/instance/config` the site's. `/admin/sources/:id` also has
`linkCardsOffBy`: `"instance"` if the feed's own switch is on but that of its instance is off, else `null`.

These are a **stated contract**, not an accident of the proxy — build against
them.

### Your timeline

```
GET /api/v1/me/timeline        # timeline:read
GET /api/v1/me/posts           # posts:read
```

`/me/timeline` is your personal lens — local posts plus everything you follow
or subscribe to. `/me/posts` is only what you wrote.

| Query | Default | Notes |
|---|---|---|
| `limit` | `50` | Clamped to 1–100. A non-integer is ignored, not rejected |
| `before` | — | Opaque pagination cursor; an invalid one returns `400` |

Page by passing the cursor from the previous response back as `before`. Cursors
are opaque — don't construct or decode them.

---

## Writing

### Posts

```
POST   /api/v1/me/posts              # posts:write
PATCH  /api/v1/me/posts/:id          # posts:write
DELETE /api/v1/me/posts/:id          # posts:write
```

**Create** — `content` is Markdown, 1–100,000 characters. `inReplyTo` is
optional and takes a post id; an unknown id returns `404`. A reply to a web page
(`pageCard`) can only be written in the web UI, not through this API.

```bash
curl -X POST https://rsc.example.org/api/v1/me/posts \
  -H "x-api-key: $RSC_KEY" -H "content-type: application/json" \
  -d '{"content":"Hello from the API."}'
```

Returns `201` with the created post.

`202 {"held": true}` instead of `201`: the account is not approved yet; the post waits
for an admin, and there is no post id until then. While the account waits, a post can
have at most 10,000 characters (`400` above that), and an 11th waiting post gets `409`.

**Edit** — send the new `content`. Editing to the identical text is a no-op
that returns `200` without creating a revision. Editing is only possible on
your own local posts, and not on a like, repost or bookmark without words;
anything else returns `403`.

**Delete** — hard removal, `200` on success. This is not recoverable.

Content goes through the same rendering and sanitising path as a post written
in the web UI, so HTML is sanitised server-side regardless of entry point.

**Mentions.** `@name` in `content` is stored as a link to that person's profile, if they are a
member here or the only one of that name on the sites connected both ways. So `content` in
the answer can differ from what you sent: keep the answer. An edit that repeats the stored
text, or the text with `@name` in place of the links, changes nothing. "For you" has no API
yet.

### Follows and subscriptions

```
POST   /api/v1/me/api-follows                  # follows:write
DELETE /api/v1/me/api-follows/:target          # follows:write
POST   /api/v1/me/api-subscriptions            # follows:write
DELETE /api/v1/me/api-subscriptions/:sourceId  # follows:write
```

> The `api-` prefix is not cosmetic. The cookie-authenticated web UI already
> owns `/me/follows` and `/me/subscriptions`; these are the key-authenticated
> equivalents on distinct paths.

**Follow** an account on this instance by `handle`. **Subscribe** to a remote
feed by `url`.

Subscribe and unsubscribe both require a `commandId` — a string you generate
(a UUID is fine) that makes the operation idempotent. Retrying with the same
`commandId` will not double-apply; reusing one for a *different* operation
returns `409`.

```bash
curl -X POST https://rsc.example.org/api/v1/me/api-subscriptions \
  -H "x-api-key: $RSC_KEY" -H "content-type: application/json" \
  -d '{"url":"https://example.com/feed.xml","commandId":"'$(uuidgen)'"}'
```

**Note on cascade delete:** these two cases behave differently, and the split
is by *endpoint*, not by target type — a webfeed target removed via
`/me/api-follows` gets the unconditional path below, even though feeds are
also what `/me/api-subscriptions` handles with the guarded path.

`DELETE /me/api-follows/:target` goes through `removeFollow`, which
unconditionally removes a remote target you're the last follower of —
`person` or `webfeed` alike — from the instance (mirrors existing
cookie-authenticated UI behavior) — a scripted client churning follow/unfollow
at high frequency may remove accounts/feeds faster than a human would
interactively.

`DELETE /me/api-subscriptions/:sourceId`, by contrast, goes through
`sourceService.unsubscribe` → `reapSourceIfOrphaned`, which only removes the
underlying source if it's fully orphaned: no other subscribers, governance
`allowed`, not federated, not `admin_retained`, no `source_audit_v2` history,
and not backing `verified_origin` evidence for any logical item. Any one of
those holds it in place. See "Unsubscribe takes a `commandId`" below.

Responses:

- `201` / `200` — subscribed (created / already existed)
- `{"subscription":"pending"}` — accepted, but the source is awaiting admin
  review and will not deliver items yet. This is normal on instances that
  moderate new sources, not an error
- `422` — the address is not a feed, and nothing was saved. `reason` says why (`cloudflare`,
  `refused`, `not_found`, `not_a_feed`, `too_large`, `redirects`, `too_many`, `site_error`,
  `timeout`, `no_answer` or `unavailable`), `status` is the site's HTTP status or null. For a web
  page with feeds, `reason` is null and `choices` lists them: `{ url, format, title, posts,
  newestAt, comments, samePosts, picked, reason, status }`. `more` is true if the page names more
  than RSC read. Subscribe to a choice by its `url` with `"check": false`
- `429` — you've hit the subscription cap, or the limit of 30 checks an hour
- `409` — idempotency conflict

RSC reads the address before it saves it. `"check": false` in the body saves it unread. When
`canForce` is true, the failure may pass by itself and that is a sensible thing to do; the same
`commandId` may be used again.

A source you can't subscribe to answers the same way whether it was blocked,
never existed, or was removed. That's deliberate: the API doesn't disclose an
instance's moderation state.

Unsubscribe takes a `commandId` in the body too, and always reports plain
success — whether the underlying source row survived depends on governance and
retention, which is not yours to see.

### Profile

```
PATCH /api/v1/me/api-profile    # profile:write
```

`handle` and/or `displayName`, both optional, each 1–64 characters. A handle
already taken returns `409`.

Changing your handle **changes your feed URLs and post permalinks.** Existing
subscribers follow the old address until they re-resolve. Don't automate this
on a schedule.

A handle that a website was verified for stays with its account. For anyone else it
returns `409`.

An API key cannot change the rest of the profile. The settings page uses these routes in
core, with a signed-in session:

```
GET  /me/profile           # your profile, and your picture as a data: address
PUT  /me/profile           # the whole profile; a missing field is refused
POST /me/profile/import    # {url} → a draft; nothing is saved
```

In `PUT`, `links` is a list of addresses. `pictureUrl` is an `https` address, `null` to
remove the picture, or left out to keep it.

---

## Admin

A separate key tier for scripted governance/moderation — the concrete driver
is an admin running the same action across several independent instances
without logging into each one's `/admin` UI. Not self-serve: keys are minted
by an existing admin at **`/admin/api-keys`**, a web panel distinct from the
self-serve `/settings/apps` page above. There is no route that lets a
regular account request one.

Admin keys look like `rsc_admin_…` — a distinct prefix from a personal key's
`rsc_…`, so the two are visually distinguishable at a glance. Send one the
same way, as `x-api-key`.

**Every admin-tier request re-derives admin status from the current config,
not from a flag stored on the key.** A key minted while its owner was an
admin stops working the instant they're removed from `RSC_ADMIN_EMAIL` —
without the key itself needing to be revoked.

### Permissions

| Permission | Grants |
|---|---|
| `admin.read:read` | List sources, users, instance overview, settings |
| `admin.sources:write` | Governance actions on sources (below) |
| `admin.moderation:write` | Hard-remove a user or a post |

Governance actions are restricted to exactly six verbs: `pause`, `resume`,
`quarantine`, `allow`, `block`, `unblock`, plus establishing a new federation.
This is a subset of what the cookie-authed admin UI can do — `approve`,
`reject`, `revoke`, and changing a source's attribution mode stay
cookie-authed only, not reachable via API key.

`unblock` makes a source active again in one step (until 2026-12-28 it went to
quarantine first). On an instance it also restores its author feeds, except the
ones an admin had judged individually: those return to quarantine.

### Reading

```
GET /admin-api/sources     # admin.read:read
GET /admin-api/users       # admin.read:read
GET /admin-api/overview    # admin.read:read
GET /admin-api/settings    # admin.read:read
```

`sources`, `overview` and `settings` answer exactly what the web app's own `/admin/…` routes of the
same name answer. `sources` takes `q`, `cursor`, `limit` and
`filter=instance|feed|governance|orphan`.

### Governance

```
POST /admin-api/sources/:id/:action   # admin.sources:write
POST /admin-api/sources               # admin.sources:write
```

**Transition** — `:action` is one of the six verbs above; anything else
returns `400`. Body takes `commandId` (required, idempotency key), and
`category`/`note`/`attributionMode` as the action requires.

**Establish federation** — body takes `url`, `attributionMode`, `category`,
optional `note`, and `commandId`. Returns `201` with `{"source": ..., 
"federation": ...}` on success.

### Moderation

```
DELETE /admin-api/users/:handle   # admin.moderation:write
DELETE /admin-api/posts/:id       # admin.moderation:write
```

Hard removal, same as the cookie-authed admin panel's Remove actions. Not
recoverable.

The admin pages can also empty a profile and keep the account. That route is
`DELETE /admin/people/:id/profile` in core. It needs an admin's session, not a key.

---

## Micropub (an app's own key)

For apps that post for a member ([W3C Micropub](https://www.w3.org/TR/micropub/)). The member allows the app; there is no
key to copy. These addresses are not under `/api/v1`, and an API key does not work on them.

**Being allowed** is [IndieAuth](https://indieauth.spec.indieweb.org/). `/u/<name>` and the front page name
`indieauth-metadata`, `micropub` and `microsub` in `<link rel>`, and for older apps `authorization_endpoint` and `token_endpoint`.

- `client_id` is an `https` page of the app. RSC reads its name from there (JSON metadata, `h-app`, or the page's title).
- A `redirect_uri` on another host than that page must be named there, as `<link rel="redirect_uri">` in its `<head>` or in the JSON.
- **To log somebody in on your own site,** ask for `scope=profile`, or none. The code then gives `{me, profile: {name, url}}` at the authorization or the token address, without a key.
- PKCE with `S256` is needed. Scopes for posting: `create` (also `post`), `update`, `delete`, `media`; for reading see [Microsub](#microsub-an-apps-own-key). The answer carries `iss`.
- The code works once, for ten minutes. `POST /indieauth/token` answers with the key, `scope` (what was ticked) and `me`, which is always `/u/<name>`.
- The key does not run out. The member removes it under Settings → Apps; the app gives it back with `POST /indieauth/revoke`.

**Posting:** `POST /micropub`, as JSON or a form, with `Authorization: Bearer …` (in a form also `access_token`).

| Property | |
|---|---|
| `content` | Markdown. `{"html": …}` becomes markdown, with its headings, lists, quotes, code and tables. A picture in it that was uploaded to RSC becomes one of the post's; one from elsewhere stays in the text |
| `name` | The title of an article |
| `photo` | An address, or `{"value", "alt"}`. RSC keeps its own copy. In a form also as a file, with the key in the header |
| `rsvp` | `yes`, `no`, `maybe` or `interested`, with the event as `in-reply-to`. Sent again, it changes the answer |
| `in-reply-to`, `like-of`, `repost-of`, `bookmark-of`, `quotation-of` | A page anywhere, or a post here. One of them for each post; a quote needs `content` |
| `published` | When it was written, as `2026-12-31T10:00+01:00`. The post keeps that date, also its place in timelines and the date of its copies |
| `mp-syndicate-to` | From `q=syndicate-to`, if the member allowed it |
| `audio`, `video` | An address is added to the text as a link. A file is refused |

`201` with the address in `Location`, also for a like, repost or bookmark that was there already. `action` can be `update` (`replace`, `add`, `delete` of `content`, `name`,
`photo`) and `delete`. Other properties are ignored in a new post; an update that asks only for those, or for nothing, is refused. So are `post-status: draft`, a `published` in the future, a `visibility` other than `public`: RSC would show them to everybody.
Errors have `error` and `error_description`. The [limits for posts](#posts) hold.

**Questions:** `GET /micropub?q=` `config`, `source` (own posts; with `url` one of them), `syndicate-to`, `post-types`, `category` (the member's own tags, the most used first).
`source` takes `limit` (at most 50) and gives `paging.after` while there are older posts; send it back as `after`. `syndication` has the addresses of the copies.

**Pictures:** `POST /micropub/media` with the picture as `file`, `201` with its address. `GET /micropub/media?q=source` lists those in the member's posts.

---

## Microsub (an app's own key)

For apps that read for a member ([Microsub](https://indieweb.org/Microsub-spec)): their channels, as in RSC. Being allowed works as for [Micropub](#micropub-an-apps-own-key).
Scopes: `read`, `follow` (what the member follows) and `channels` (the channels themselves). A missing one is `403` with `insufficient_scope`.

`GET /microsub?action=…`, or `POST /microsub` as a form, with `Authorization: Bearer …`.

| `action` | |
|---|---|
| `channels` | `uid`, `name` and `unread` of each. First `notifications`, which is For you (`unread` is at most 100 there), then `people`, `feeds` and the member's own. `POST` with `name` adds one, with `channel` and `name` renames it; `method=delete`, `method=order` with `channels[]`. `people` and `feeds` always stay |
| `timeline` | The posts of a `channel` as JF2, 20 or `limit` (at most 100). `paging.after` while there are older ones. `before` gives only newer ones, by the date of the post: one that came late with an older date is found by loading the page anew. What a repost, like, quote or answer is about is in `refs`, by its address. `is_read=false` gives only unread ones |
| `timeline`, `method=mark_read` | `entry` or `entry[]`, or `last_read_entry` for that one and all below it. In `notifications` everything up to the newest named entry is read then |
| `timeline`, `method=mark_unread` | `entry` or `entry[]`. Not for what was read by "Mark all as read" in All: `updated` says how many read marks were taken back |
| `follow` | `GET`: what is in a `channel`, without tags. `POST` with `url`: a feed, a page that names one, or a member's profile here. What is followed already is put into this channel too; with `method=update` it is moved there. `people` takes only people. A feed that waits for an admin says so in its `name` |
| `unfollow` | Takes `url` out of the `channel`. Out of its last one it is no longer followed. Out of `people` it is no longer followed anywhere |
| `search` | The feeds at the address in `query`. Needs `follow` |

Refused, each with the reason: `mute`, `block`, `preview`, `method=remove`, a `source`, and a search in posts. Following and searching count towards the limit for follows.

---

## Notes for building against this

- **Feeds first.** Reading a timeline over this API is convenient, but the
  instance's RSS and JSON feeds are the native surface and cost the server far
  less. Poll a feed; use the API for what feeds can't do.
- **The firehose is a stream, not a query.** There is no historical search — it
  starts where you connect (or where your cursor resumes) and moves forward.
- **Cursors and keys are opaque.** Both are implementation detail and both may
  change shape.
- **One key per integration.** Rate limits and revocation are per key, so a
  misbehaving script can be cut off without touching anything else.

## There is already a client

If what you want is to read and write RSC from an AI assistant rather than
from your own code, the repo ships an **MCP server** built on exactly the
routes above — `mcp/` in the repository, documented in the README.

It is a thin client over this API and nothing more: three tools (read your
timeline, read a conversation, post or reply), no privileged access, no
private endpoints. It authenticates with an ordinary key you mint at
`/settings/apps`, the same one you would use from `curl`.

Two things in it are worth copying if you write your own client:

- **Post creation is not idempotent.** `POST /me/posts` takes no `commandId`,
  unlike the subscription routes which require one. Do not retry a failed
  write — a duplicate post federates to every subscriber, and there is no
  undo. Retry reads if you like; never writes.
- **A key is scoped to one instance.** Keys from two instances are not
  interchangeable, so bind the instance URL to the credential in your
  config rather than storing it alongside. Getting this backwards is easy
  and only shows up when you add the second instance.

### Hosted transport: `POST /mcp`

Every RSC instance also serves the same three tools directly over HTTP —
`https://<instance>/mcp` — for any MCP client that speaks Streamable HTTP,
not just `claude mcp add` against the stdio server above. This is the
`web/` SvelteKit app itself, not a separate process.

```bash
curl -X POST https://rsc.example.org/mcp \
  -H "authorization: Bearer $RSC_KEY" \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

- **Auth** is `Authorization: Bearer <key>` — the same key from
  `/settings/apps` as everywhere else in this document, not a separate
  credential. Missing or malformed → `401` before any upstream call.
- **Both headers on the request are mandatory** for a client that does not
  send `mcp-protocol-version`. `content-type: application/json` or the
  request is `415`. `accept` must list *both* `application/json` and
  `text/event-stream` or the request is `406` — that Accept check only runs
  on this legacy leg; a client sending `mcp-protocol-version` skips it.
- **Tool results are `text/event-stream`**, one frame per response:
  `event: message\ndata: {…}\n\n`. Protocol-level errors — `401`, `415`,
  `406`, and the `subscriptions/listen` refusal below — are plain JSON, not
  SSE.
- **`GET` and `DELETE` are not supported** — `405`. This route is a single
  stateless POST endpoint; there is no session to open or close.
- **The instance-wide limits above still apply** — 300 requests/hour per
  key, and per-tool permission checks: a `timeline:read`-only key calling
  `rsc_post` gets the tool's own `401`-shaped error text back as a normal
  (non-error-HTTP) tool result, the same as any other permission failure
  from this API.
- **`as` is not used here.** The stdio client's `as` argument exists to pick
  between multiple configured identities; the hosted route has exactly one —
  whichever key the caller presented — so omit `as`: any value other than
  `hosted` is rejected with an "Unknown identity" tool error.
- **`subscriptions/listen` is refused** (`"Subscription limit reached"`).
  This server only registers the three tools and never calls a notifier, so
  there is nothing for a subscription to ever emit; refusing it up front
  also closes off an unauthenticated caller pinning an idle SSE connection
  against the same process that serves the rest of the web UI.

**Known, accepted limitation — error messages leak internal detail.** Tool
errors on this route reuse the exact strings `mcp/src/tools.ts`'s `rscFetch`
already produces for the stdio client, and two of them assume a stdio
caller: a rejected key comes back as `"...check RSC_IDENTITIES and the
key's permissions"` (an env var a hosted caller has never set and cannot
act on), and a network-level failure can name the internal upstream address
(`http://core:8787` in production, not the public instance URL). This was a
spec-accepted tradeoff — `rscFetch` is shared code outside this milestone's
scope, and rewriting its error strings for two audiences was judged not
worth a second code path. Treat it as a documented rough edge, not a bug to
file.

**Not yet verified — pre-deploy checklist item.** The tests for this route
call its `POST` handler directly (`web/src/routes/mcp/server.test.ts`), so
three things are proven only by inspection, not by an end-to-end request:
SvelteKit's own routing (the `405` on `GET` is asserted by checking the
module has no `GET` export, not by hitting a running server), the
`adapter-node` production build, and the Caddy / cloudron-nginx hop in
front of it. SSE survives those proxies elsewhere in this codebase (the
public firehose already streams through the same path), which makes it
likely `/mcp` does too — but that has not been demonstrated for this route.
Confirm a real SSE response reaches a client through the production reverse
proxy before relying on this in the field.
