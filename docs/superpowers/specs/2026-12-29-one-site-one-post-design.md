# One site, one post

Status: rev 5, 2026-12-30, built (rev 4 approved the same day; rev 5 ordered by the operator).
**Rev 5: two entries of one feed are never one post, and a guid goes before the link.** Rev 4 still joined entries of one feed that
had the same link, for the case that a feed gives an entry a new id. No feed on the two live sites
did that, but 266 entries were hidden: podcast episodes, and the notes of scripting.com, which have one
page a day. Version 35 of the database makes posts of them again. Replaces the rule "same permalink, same post"
(2026-07-22 logical items, §2.5) for posts that arrive by feed.

## The rule

> Two feed entries are the same post only if they have the same link **and** both come from
> `/users/…` feeds of the same site. Every other entry is a post of its own.

An RSC site publishes a post twice: in `/users/rss.xml` and in the author's feed. rss.chat does
the same. Those two must be one post here. Nobody else publishes one post in two feeds that we
read: a link blog, or Hacker News, writes its own entry about somebody's page.

Until now the link alone decided. So an entry about a post became part of that post, and RSC
needed rules for whose text, name, date and thread counts, and for what is left when one copy
goes. With this rule there is nothing to choose between.

What the two live sites had stored on 2026-12-29:

| Posts that arrived by feed | rsc.rmendes.net | rsc.rmdes.be |
| --- | --- | --- |
| all | 2,299 | 1,506 |
| merged, two feeds of one site: stays | 75 | 19 |
| merged, anything else: stays, but no new ones | about 275 | 0 |

Every verified author is on the site of the post.

## What people see

- A link blog's entry shows as its own post, with its own words. Today it can be missing.
- That also holds for an entry about a post written here, which today never shows.
- Someone who follows several Hacker News feeds sees a story once per feed.
- Nothing changes for posts between RSC sites, or for rss.chat.

## How

**Joining.** The key an entry is joined by says whose it is: `permalink:<site>` for a `/users/…`
feed, `permalink:<feed>` for any other. `<site>` is the host of the feed's address without
`www.`. A post that already has an entry of the same feed is not joined, and entries of a site's
feeds are matched by guid; the link decides only where one of them has no guid (rev 5). Accepted: a feed
that starts to give guids, or changes them, shows its present entries once more.

**Feeds that answer from another site.** An address can send on to another site, as RSC does
for somebody who moved. What is read there does not count as the first site's: a new entry
stands alone, and an entry of a shared post is not changed by it. That is one condition where
fetched entries are stored (`commitAcquisition`), before the old text is overwritten.

**Replies.** A reply looks for its parent among the posts of its own feed or site first, by the
key above: rss.chat posts can link elsewhere.

**Replies from other sites.** A reply names a link. It hangs under our own post, or under the
post whose feed is on that link's own site. If there is none, it waits as it does today, and
shows "in reply to" with the link. The plain `permalink` key stays for this. Only an entry from
the link's own site gets it, and one from a `/users/…` feed takes it over from another (RSC's
`comments.xml` is on the same site). Webmentions and mentions use the same key.

**Our own posts coming back.** An entry in a `/users/…` feed elsewhere that has the address of
one of our posts is that post coming back, and stays out, as today. In any other feed it is
somebody's entry about it, and shows.

**Verified authors.** The author feed named in an entry is joined only if the post holds the
`permalink:<site>` key of that feed's site. An author named by a planet is no longer verified.
No live post depends on that.

**Removing and mentioning.** An entry can remove only its own post, which now follows by itself.
Only the site a post links to can mention people here, as today.

## What goes

- `projector.ts`: `ownCopySql`, `ownDeliveries`, `SITE_BLOCKED_SQL`, and "own" in the choice of
  text, author and name. The choice between a site's own two feeds stays as it was before.
- `reconcile.ts`: `placeAsItsSite`, and the part of `removeItems` that reaches other posts.
- `tombstones.ts`: `LAST_OWN_COPY_SQL`, `holdsLastOwnCopy`, `hasOwnCopy`, `startOver`.
- `source-repository.ts`: the reason `last_own_copy`, and asking other feeds again.
- `verification.ts`: `namedByItsSite`, and passing a check on to another source.
- `threading.ts`: the site's copy first in `awaitedReference`.
- `webmentions/store.ts`: the question whose copy is shown (`SPEAKS`).

`answersItself` stays, for the condition above, and `isOfItsSite` for mentions. If something
on the list turns out to be needed, the design is wrong somewhere: stop and look again.

## Existing posts

They stay as they are, also the ones that were merged wrongly: splitting them would move stored
data to repair old entries that nobody misses. The rule holds for what arrives from now on.

Migration 32 only changes the keys that new entries are looked up by, inside the transaction
that sets the version. Every post that came by feed gets its new key for each feed that has it.
Plain keys not held by the link's own site go: today a Hacker News entry can hold the address
of somebody's page. No post, text, date or reply is touched.

## Tests

- The two feeds of one RSC site give one post, in both orders; so do rss.chat's.
- An entry from another site with the same link is a post of its own, in both orders, and
  changes nothing about the first: text, name, date, thread, replies, removal.
- The tests in `takeover.test.ts` keep their attacks. What they expect becomes "two posts".
- An entry about a post written here shows; our own post coming back does not.
- An address that starts to answer from another site changes no shared post.
- The migration, on a copy of the live database: every post, date and
  parent the same before and after.

## Accepted

- A blog that is read through two of its own feeds shows a post twice. So does a connected
  site whose `comments.xml` is followed as well.
- A reply to a post whose feed is on another host than the post is not put under it.
- Posts merged before this stay merged, and any of their feeds can still change or remove them. On
  2026-12-29 those were Hacker News feeds, Techdirt, 9to5Google and cvefeed.io.
- A feed that is read for the first time while it forwards to another site for a while shows its
  posts twice afterwards. Two feeds of one blog: when the one that came first is deleted, later
  replies from elsewhere no longer find the other's copy.
- A feed that moved to another site no longer updates the posts it shared before.
