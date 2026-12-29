# Subscribing that explains itself

Status: rev 1, for the operator's review. Date: 2026-12-30.
Replaces the backlog entry "HTML rel=alternate feed autodiscovery for v2 subscribe (GAP 2)" and, for
Admin, "Establish-time feed validation".

## Problem

RSC saves whatever address a member enters and says "Subscribed — new items will appear in this
river." It looks at the address later, in the background. If that fails, the member is never told.
Entering the address of a website always fails unless the page has `h-entry` posts, although
`discoverFeed` finds the feed the page names (`discovery.ts`) and the fetcher drops it
(`extractHfeed`, `acquisition.ts`).

The record for admins is wrong too. The fetcher never looks at the HTTP status, so a Cloudflare
block page is recorded as "Unrecognized feed format".

## What members get

1. RSC reads an address **before** it saves anything.
2. A website shows the feeds it has. The usual choice is ticked. Nothing is subscribed by guess.
3. If it cannot be read, RSC says why.
4. The following page says why a feed stopped, and helps to find it again or leave it.

## 1. Subscribing

The member enters an address in any of the three subscribe forms (sidebar, mobile menu, following
page). All three already post to the same action.

| RSC finds | What happens |
| --- | --- |
| A feed with posts | Subscribed at once, as today |
| A feed of comments | The list below, with that feed unticked and, if the site names one, its feed of posts ticked |
| A web page | The list below |
| Nothing readable | The reason (section 2), and nothing is saved |

The address of a member here, or a feed that is already in RSC and was read successfully in the last
day, needs no check.

### The list

It stands above the timeline on the home page and works without JavaScript.

> **example.com has 3 feeds**
> ☑ **Example** · RSS · 25 posts, newest yesterday
> ☐ **Example** · Atom · *Same posts as the first. Ticking both shows each post twice.*
> ☐ **Comments for Example** · *Comments, not posts*
> [Subscribe]

- What is listed: every feed the page names (RSS, Atom, JSON Feed), and the page itself as
  "Posts on the page (h-feed)" if it has `h-entry` posts.
- If the page names no feed, RSC tries `/feed/`, `/feed.xml`, `/rss.xml`, `/atom.xml` and
  `/index.xml` on the same site.
- Each one is fetched before it is shown, so title, format, number of posts and newest date are
  real. One that cannot be read is listed with its reason and cannot be ticked.
- **Ticked by default:** the first feed of posts, in the order of the page. If there is none, the
  page itself, if it has at least two posts. Never a feed of comments. If nothing qualifies, nothing
  is ticked.
- **Same posts:** two entries of the list that share at least half of their links.
- At most 8 are fetched. If the page names more, the list says so.

### Which feeds are comments

Any one of these is enough:

- at least half of its entries link to `#comment-…`. This works in every language: on `ma.tt` and
  `wordpress.org/news` it is true for all entries of the comment feeds and none of the others;
- its address has `/comments/feed`, `/feed/comments`, or ends in `/comments`, `comments.xml`,
  `comments.rss` or `comments.atom`;
- the page or the feed calls it "Comments Feed", "Comments for …" or "Comments on: …".

The Microsub plugin decides by address only and misses `/comments/feed/`, which is WordPress's own.
It then sorts by address, so the comment feed wins.

## 2. Reasons

One list for subscribing, the following page and Admin. The code is stored, the sentence is written in web.

| Code | Sentence | Known by | Subscribe anyway |
| --- | --- | --- | --- |
| `cloudflare` | This site uses Cloudflare to block automated readers. RSC can't read it. | header `cf-mitigated`, or status 403 with Cloudflare's own block page | no |
| `bot_check` | This site blocks automated readers. RSC can't read it. | 403 or 429 with an `x-datadome` header | no |
| `refused` | The site refused RSC (error 403). | 401, 403, 451 otherwise | no |
| `not_found` | There is nothing at this address (error 404). | 404, 410 | no |
| `not_a_feed` | This is a web page, and RSC found no feed on it. | parsing | no |
| `empty_answer` | The site answered with nothing. | empty body | yes |
| `too_large` | This feed is too large for RSC. | body limit | no |
| `redirects` | The address forwards in circles. | loop, more than 5 | no |
| `too_many` | The site asks RSC to come back later (error 429). | 429 otherwise | yes |
| `site_error` | The site has a problem (error 503). | 5xx, including Cloudflare's 520 to 526 | yes |
| `timeout` | The site took too long to answer. | deadline | yes |
| `no_answer` | No answer from this address. Check the spelling. | DNS, connection, TLS, **private address** | yes |

- The number in a sentence is the real status.
- `server: cloudflare` alone means nothing: OpenAI, Medium and Stack Overflow send it and work. G2
  sends it too, but DataDome is what blocks there.
- **What must not be told:** a private address and a name that does not exist give the same
  `no_answer`. A blocked or deleted feed gives today's "source unavailable". So the box tells nobody
  about the server's network or the admin's decisions. "Subscribe anyway" passes the same guards as today.
- A status of 400 or more counts only if the body is not a feed. Feeds that work today with an odd
  status keep working. A page with such a status is never read for `h-entry` posts.

### User agent

All requests by core use `Mozilla/5.0 (compatible; RSC/0.1; +https://github.com/rmdes/rsc)`, from
one constant in place of today's four copies. It has the shape simple filters look for and still says
who asks. Posing as Chrome is not proposed: on 10 sites tried on 2026-12-30 it opened neither of the
two that block, and changed nothing on the others. Those checks look at more than the user agent.

The check does not ask for `application/json`, because WordPress sites with the ActivityPub plugin can
then answer with an ActivityPub document in place of the page.

## 3. The following page

A feed RSC cannot read gets the state **not working**, with a button **Details**. Only the owner sees
it. It appears after 3 failures in a row, or after the first if the feed was never read, so that a short
outage does not alarm anyone.

Details shows the reason, when the feed was last read ("Last read on 12 December" or "Never read"),
and:

- **Find the feed again** checks the feed's address, then the front page of its site, and shows the
  list from section 1.
  - If the same address works again, it says so, and RSC reads the feed in its next round.
  - If the member ticks another feed, RSC subscribes to it and then unsubscribes from the old one. The
    page says beforehand that old posts may go and that the new feed brings those it still has.
- **Unsubscribe**, as today. It becomes the main button, with "This site seems to be gone.", when the reason is
  `not_found`, `no_answer` or `not_a_feed` and the feed was not read for 30 days.

RSC never unsubscribes or changes a feed by itself.

An **OPML import** is not checked while the member waits. Its feeds show their state here after their
first round. The import says so.

## 4. Admin

- **Feeds** and **Instances** show the same sentence for a feed that fails.
- **Add instance** makes the same check and refuses with the reason. It shows no list: if the page
  names feeds, their addresses are in the message. The ops-token route stays unchecked, for scripts.

## How

**`core/src/domain/check-feed.ts`** (new): `checkFeed(url)` returns `{ kind: 'feed', … }`,
`{ kind: 'choices', … }` or `{ kind: 'failed', reason, status? }`. It uses `fetchBounded`, the capped
body reader, `parseCandidates` and `readPage`. Pages are still parsed only in the page thread.
It stores nothing.

**`core/src/domain/fetch-reason.ts`** (new): `reasonFor(status, headers, start of the body)`, a pure
function, used by `checkFeed` and by the background fetcher.

**Background fetcher:** passes the status on and stores the code in `failure_category`, which is free text
without a database check, and the status in `diagnostic`. The newest run of a source is never
pruned, so the reason stays available. **No database migration.** Failures from before the update show
"RSC could not read this feed" until the next round.

**`POST /me/subscriptions`** and **`/me/api-subscriptions`** check first. New answer `422
{ error, reason, status?, canForce, choices? }`. With `"check": false` they save without a check, as
today. "Subscribe anyway" and the list use that: what is listed was read a moment before. Every
address still passes the private-address and blocked-feed guards when it is saved and at every fetch.

**Several ticks** are saved one by one, each with its own command id derived from the form's, so a repeated
submit does nothing twice. The result names each feed. The subscription limit stops the rest and says so.

**Limits.** A check costs up to 14 requests to other people's servers. So: 30 checks an hour per
member and 200 for the site, counted also when they fail; 4 at a time; at most 3 at once to one host;
20 seconds in all. When time is up, the list shows what was read by then.

## Not in this version

- Reading sites through a paid proxy or a real browser.
- Following the feed link of a page in the background. Pages already followed for their `h-entry`
  posts stay as they are; otherwise their posts could appear twice.
- Searching by site name.
- A message to the member when a feed breaks.

## Tests

- `reasonFor`: saved answers from Udemy (Cloudflare), G2 (DataDome), OpenAI (Cloudflare, works), and
  plain 401, 403, 404, 429, 500, 522.
- Comment feeds: the real feeds of `ma.tt` and `wordpress.org/news`, one in another language, and a site
  whose only feed is of comments.
- `checkFeed`: page with one feed, several, none but `/feed/` exists, `h-entry` only, both; feed link to a
  private address; link that redirects to one; a page that names itself.
- A private address and an unknown name give the same answer, and the same for a blocked feed and
  "unavailable".
- Following page: another person's page never contains the state or the reason.
- The browser journey without JavaScript.

## Documentation

`docs/guide/using.md` (subscribing, broken feeds), `docs/guide/operate.md` ("A feed brings no posts"),
`API.md` (422 and `check`), `RUNNING.md` (feed discovery).
