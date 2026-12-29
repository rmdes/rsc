# Subscribing that explains itself

Status: rev 2, for the operator's review (rev 1 plus an independent check against the code).
Date: 2026-12-30. Replaces two backlog entries: "HTML rel=alternate feed autodiscovery for v2
subscribe (GAP 2)" and "Establish-time feed validation".

## Problem

RSC saves whatever address a member enters and says "Subscribed — new items will appear in this
river." It looks at the address later, in the background. If that fails, the member is never told.
The address of a website always fails unless the page has `h-entry` posts, although `discoverFeed`
finds the feed the page names and the fetcher drops it (`extractHfeed`, `acquisition.ts`).

The record for admins is wrong too. The fetcher never looks at the HTTP status, so a Cloudflare
block page is recorded as "Unrecognized feed format".

## What members get

1. RSC reads an address **before** it saves anything.
2. A website shows the feeds it has, with the usual choice ticked. Nothing is subscribed by guess.
3. If it cannot be read, RSC says why.
4. The following page says why a feed stopped, and helps to find it again or leave it.

## 1. Subscribing

All three subscribe forms (sidebar, mobile menu, following page) already post to the same action.

| RSC finds | What happens |
| --- | --- |
| A feed, also one without posts yet | Subscribed at once, as today |
| A feed of comments | The list, with only that feed in it, unticked and labelled |
| A web page with feeds or `h-entry` posts | The list |
| Anything else | The reason (section 2). Nothing is saved |

### The list

It stands above the timeline on the home page and works without JavaScript.

> **example.com has 3 feeds**
> ☑ **Example** · RSS · 25 posts, newest yesterday
> ☐ **Example** · Atom · *Same posts as the first. Ticking both shows each post twice.*
> ☐ **Comments for Example** · *Comments, not posts*
> [Subscribe]

- It holds every feed the page names (RSS, Atom, JSON Feed), and "Posts on the page (h-feed)" if the
  page has `h-entry` posts.
- If the page names no feed, RSC tries `/feed/`, `/feed.xml`, `/rss.xml`, `/atom.xml` and
  `/index.xml` on the same site.
- Each feed is fetched before it is shown, so title, format, number of posts and newest date are real.
  Posts without a date do not count for the newest. A feed that cannot be read is listed with its reason
  and cannot be ticked.
- **Ticked by default:** the first feed of posts, in the order of the page. If there is none, the
  page itself, if it has at least two posts. Never a feed of comments. Otherwise nothing.
- **Same posts:** at least half of the links are the same as in a feed above it. Feeds of comments are left out
  of this comparison.
- At most 8 are fetched. If the page names more, the list says so.

### Which feeds are comments

Any one of these is enough:

- at least half of its entries link to `#comment-…`, seen in the link as the feed wrote it (our own
  normalised links drop that part). It works in every language: true for all entries of the comment feeds
  of `ma.tt` and `wordpress.org/news`, and for none in their feeds of posts;
- its address has `/comments/feed` or `/feed/comments`, or ends in `/comments`, `comments.xml`,
  `comments.rss` or `comments.atom`;
- the page or the feed calls it "Comments Feed", "Comments for …" or "Comments on: …".

The Microsub plugin decides by address only and misses `/comments/feed/`, WordPress's own. It then
sorts by address, so the comment feed wins.

## 2. Reasons

One list for subscribing, the following page and Admin. Core stores a code; web writes the sentence.

| Code | Sentence | Known by | Subscribe anyway |
| --- | --- | --- | --- |
| `cloudflare` | This site uses Cloudflare to block automated readers. RSC can't read it. | header `cf-mitigated`, or 403 with Cloudflare's own block page | no |
| `refused` | The site refused RSC (error 403). | 401, 403, 451 otherwise | no |
| `not_found` | There is nothing at this address (error 404). | 404, 410 | no |
| `not_a_feed` | This is a web page, and RSC found no feed on it. | parsing | no |
| `too_large` | This feed is too large for RSC. | nothing usable within the size limit | no |
| `redirects` | The address forwards too often, or in circles. | loop, more than 5 | no |
| `too_many` | The site asks RSC to come back later (error 429). | 429 | yes |
| `site_error` | The site has a problem (error 503). | any other status of 400 or more | yes |
| `timeout` | The site took too long to answer. | deadline | yes |
| `no_answer` | The site did not answer. | connection or TLS failed | yes |
| `unavailable` | RSC can't subscribe to this address. Either nothing is there, or this RSC site does not take it. | unknown name, private address, blocked, deleted or connected feed | no |

- The number in a sentence is the real status.
- **`unavailable` is deliberately vague.** It is one answer for five cases, so the box tells nobody about
  the server's network or the admin's decisions. Blocked, deleted and not-subscribable feeds get it
  without a fetch, both when typed and as an entry of the list. It replaces today's "source unavailable".
- `server: cloudflare` alone means nothing: OpenAI, Medium and Stack Overflow send it and work. G2
  sends it too, but DataDome blocks there; it shows as `refused`.
- A status of 400 or more counts only if the body is not a feed. Feeds that work today with an odd
  status keep working. A page with such a status is never read for `h-entry` posts.

### Request headers

All requests by core use `Mozilla/5.0 (compatible; RSC/0.1; +https://github.com/rmdes/rsc)`, from
one constant in place of today's four copies. It has the shape simple filters look for and still says
who asks. Posing as Chrome is not proposed: on 10 sites tried on 2026-12-30 it opened neither of the
two that block, and changed nothing on the others.

The check and the background fetcher send the same `Accept`, so both get the same answer. It no longer
asks for `application/json`: WordPress sites with the ActivityPub plugin can answer that with an
ActivityPub document in place of the page. `application/feed+json` and `*/*` stay.

## 3. The following page

A feed RSC cannot read gets the state **not working**, with a button **Details**. Only the owner sees
it. It appears after 3 failures in a row, or after the first if the feed was never read, so that a short
outage alarms nobody.

Details shows the reason, when the feed was last read ("Last read on 12 December" or "Never read"),
and two buttons:

- **Find the feed again** checks the feed's address. If that fails, it checks the front page of its site
  and shows the list from section 1.
  - If the same address works again, it says so. The count of failures goes back to zero, so RSC reads
    the feed in its next round and not only hours later.
  - If the member ticks another feed, RSC subscribes to it and then unsubscribes from the old one. The
    page says beforehand that old posts may go and that the new feed brings those it still has.
- **Unsubscribe**, as today, for a site that has gone.

RSC never unsubscribes or changes a feed by itself.

An address that forwards to a feed RSC reads under another address brings nothing, and is recorded as a
success today (`redirect_conflict`). Here it counts as not working, with the sentence "This address
forwards to a feed that is already here", and *Find the feed again* offers that feed.

An **OPML import** is not checked while the member waits. Its feeds show their state here after their
first round. The import says so.

## 4. Admin

- **Feeds** and **Instances** show the same sentence for a feed that fails.
- **Add instance** makes the same check and refuses with the reason. If the page names feeds, their
  addresses are in the message. The routes for scripts (ops token, `/admin-api/sources`) stay unchecked.

## How

**Order inside `subscribeByUrl`.** The check is a step in it, not something in front of it:
waiting for approval → a member of this site → command already done → private address → blocked,
deleted or not subscribable → **check** → save. So nobody who waits for approval can make RSC fetch
an address, and a repeated submit of something that worked gets its old answer, even if the site is
down now. A failed check stores nothing, so *Subscribe anyway* may use the same command id.

**Where the check lands.** If the address forwards to one that another feed here owns, the member is
subscribed to that feed. Blocked and deleted are asked again for it.

**`core/src/domain/check-feed.ts`** (new): `checkFeed(url)` returns `feed`, `choices` or `failed` with
a reason. It stores nothing and uses:

- `fetchBounded`, and the fetcher's own step for large feeds (`readUpToCap` with `endCutFeed`), shared, so
  a long podcast feed that works today is not refused;
- `parseFeedWithMeta` for feeds. Not `parseCandidates`, which reads every page it is given in the page thread;
- `readPage` once, for the typed page only. Pages take turns there, up to 5 seconds each, and profile
  import and webmentions use the same queue. A guessed address that answers with a page is just not a feed.

`discoverFeed` returns all feeds a page names, with their titles; today it stops at the first.
`reasonFor(status, headers, start of the body)` is a pure function beside `fetchBounded`.

**Background fetcher.** It passes the status on and stores the code in `failure_category`, free text
without a database check. The places that write `network` or `body_limit` themselves use the new codes too, and the
types in core and web gain them. The reason shown is that of the newest failed run with a known code; that
run is never pruned while it is the newest. **No database migration.** Older failures show "RSC could not
read this feed". Members get the code and the status, never the `diagnostic` text: it can name a
private address.

**`POST /me/subscriptions`** and **`/me/api-subscriptions`**: new answer `422
{ error, reason, status?, canForce, choices? }`. With `"check": false` they save without a check, as
today. *Subscribe anyway* and the list use that. The guards for private, blocked and deleted
addresses always apply, when saving and at every fetch.

**Several ticks** are saved one by one. Each command id comes from the form's id and a hash of the address,
so a repeated submit does nothing twice, also after other boxes were ticked. The result names each feed. The
subscription limit stops the rest and says so.

**Limits.** A check fetches at most 9 addresses, each with up to 5 redirects. So: 30 checks an hour per
member and 200 for the site, counted also when they fail (the limiter for posts gives failed ones back,
the one for profile import does not: use that kind); one check at a time per member; 3 fetches at a time
within it; 20 seconds in all. When time is up, the list shows what was read by then, or `timeout` if
the page itself was not.

**Known remaining risk.** A name that changes its address between the guard and the fetch is an accepted
gap today. The check would show the title and status of what answered.

## Not in this version

- Reading sites through a paid proxy or a real browser.
- Following the feed link of a page in the background. Pages already followed for their `h-entry`
  posts stay as they are; otherwise their posts could appear twice.
- Searching by site name.
- A message to the member when a feed breaks.

## Tests

- `reasonFor`: saved answers from Udemy (Cloudflare), G2 (refused), OpenAI (Cloudflare, works), and
  plain 401, 403, 404, 429, 500, 522.
- Comment feeds: `ma.tt` and `wordpress.org/news`, one in another language, and a site whose only feed
  is of comments.
- `checkFeed`: page with one feed, several, none but `/feed/` exists, `h-entry` only, both; an empty feed;
  a podcast feed over the size limit; a feed link to a private address, and one that redirects to one.
- One answer, same status and body, for: private address, unknown name, blocked, deleted, connected.
- Somebody waiting for approval causes no request. A repeated submit answers the same while the site is down.
- An address that forwards to a feed already here ends in one subscription that brings posts.
- Following page: another person's page never contains the state or the reason.
- The browser journey, with and without JavaScript.

## Documentation

`docs/guide/using.md` (subscribing, broken feeds), `docs/guide/operate.md` ("A feed brings no posts"),
`API.md` (422 and `check`), `RUNNING.md` (feed discovery).
