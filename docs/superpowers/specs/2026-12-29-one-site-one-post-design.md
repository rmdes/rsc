# One site, one post

Status: rev 1, waiting for approval. Replaces the rule "same permalink, same post"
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
| merged, anything else: to be split | about 275 | 0 |

None of the posts to be split has a reply or is hidden. Every verified author is on the site of
the post.

## What people see

- A link blog's entry shows as its own post, with its own words. Today it can be missing.
- Someone who follows several Hacker News feeds sees a story once per feed.
- Nothing changes for posts between RSC sites, or for rss.chat.

## How

**Joining.** The key an entry is joined by gets the site in it: `permalink:<site>`, next to the
publisher-scoped keys that exist. `<site>` is the host of the feed's address, without `www.`, if
its path starts with `/users/` and it answered from that host at every stop. Any other feed has
no such key, and its entries are joined by nothing but their own feed's id.

**A feed that moves.** If a `/users/…` address starts to answer from another site, its entries
leave the shared post and stand alone.

**Replies from other sites.** A reply names a link. It hangs under the post whose feed is on
that link's own site, or under our own post. If there is none, it waits as it does today, and
shows "in reply to" with the link. The plain `permalink` key stays for this, and only entries
from the link's own site get one. Webmentions look posts up by the same key.

**Verified authors.** The author feed named in `/users/rss.xml` is joined only if it is on the
same site. An author named by a planet is no longer verified. No live post depends on that.

**Removing and mentioning.** An entry can remove only its own post, which now follows by itself.
Only the site a post links to can mention people here, as today.

## What goes

- In `projector.ts`: `ownCopySql`, `ownDeliveries`, `SITE_BLOCKED_SQL`, and "own" in the choice of
  text, author and name. The choice between a site's own two feeds stays as it was before.
- In `reconcile.ts`: `placeAsItsSite`, and the part of `removeItems` that reaches other items.
- In `tombstones.ts`: `LAST_OWN_COPY_SQL`, `holdsLastOwnCopy`, `hasOwnCopy`, `startOver`, and the
  reason `last_own_copy`.
- In `verification.ts`: `namedByItsSite`, and passing a check on to another source.
- In `webmentions/store.ts`: the question whose copy is shown.

If one of these turns out to be needed, the design is wrong somewhere: stop and look again,
rather than keep it.

## Existing posts

One migration (32). For each post with entries from more than one site or feed, the entry from
the link's own site keeps the post, its address and its replies; without one, the entry shown
today does. The others become posts of their own, at the date they were published, so they do
not jump to the top. A hidden post is not split: its text would come back.

The older version of RSC cannot read the new keys. Going back means restoring the backup, so
this deploy makes one.

## Tests

- The two feeds of one RSC site give one post, in both orders; so do rss.chat's.
- An entry from another site with the same link is a post of its own, in both orders, and
  changes nothing about the first: text, name, date, thread, replies, removal.
- The tests in `takeover.test.ts` keep their attacks. What they expect becomes "two posts".
- The migration, on a copy of the live database: counts before and after, no reply moved.

## Accepted

- A blog that is read through two of its own feeds shows a post twice.
- A reply to a post whose feed is on another host than the post is not put under it.
