# Page markup and webmentions — design

**Status:** rev 3, approved by the operator 2026-12-29; built; rev 4 folds in the final reviews · **Date:** 2026-12-29
**Part of:** `2026-12-29-indieweb-overall-design.md`, pieces 1–3

## Problem

Someone who answers an RSC post on their own site is heard only if RSC follows their feed.
Someone answered from RSC never learns of it. RSC's pages cannot be read by other sites.

## Words

- **Response:** what arrives by webmention: a reply, like, repost, bookmark or mention.
- **Sender:** an author on a site. A page can claim any author, so the name alone proves
  nothing.
- **Page:** the address after redirects. A post has one response per page.
- **Site:** the page's host, lower case, without a trailing dot and without `www.`, if a name
  with a dot remains. So a rule or block for one covers the other.

## 1. Page markup

**`/post/:id`**: built by the profiles work and on `main` (`e68b0f7`). This piece adds
`replyAddress` and what concerns responses.

- The viewed post is the only top-level `h-entry`: `u-url`, `dt-published`, `dt-updated`,
  `p-name` only with a real title, `e-content`, `p-author h-card`, `u-in-reply-to`.
- Posts below it are inside it as `u-comment h-cite`. Posts above it and side branches carry
  no microformats. Otherwise a site would read the first post of the conversation in place
  of the reply that notified it.
- `u-in-reply-to` links the **reply address**. Core computes it once (`replyAddress` on the
  item) for the page and the sender, because the receiver looks for exactly the address it
  was sent. It replaces the rule in web's `replyTarget()`, also on `/u/:handle`, where web
  cannot know it today. The link stays hidden as built; an answer to a response also names
  that page visibly in "Replying to", but only while the response is shown: a page hidden as
  spam gets no visible link.
  1. the stored `in_reply_to`, if the parent is a local post and this is not its address: the
     post answers a response (section 2);
  2. the parent's permalink, if it is `http(s)`;
  3. the stored `in_reply_to`, if it is `http(s)`.

**Home timeline:** an `h-feed`, each post an `h-entry` as above. A remote post's `u-url` is
its original address, on its "source" link. The author is marked as on the post page.

**Deleted posts:** `/post/:id` answers 410 for every deleted post, with or without replies
(`logical_deleted_local_v2` knows). With replies the page still shows the conversation around
the neutral marker. Core's thread answer says the post is deleted; web sets the status. Web
turns any core answer other than 200 and 404 into a 503 today, so both sides change, and
`thread.json` and the MCP server's thread tool with them. In-app navigation keeps its 200:
SvelteKit would show an error page instead of the conversation.

## 2. Receiving

### Arrival

`POST /webmention`, form-encoded `source` and `target`, reachable directly like `/hub`
(`Caddyfile` and `cloudron/nginx.conf`: SvelteKit refuses forms from other sites). Posts that
accept webmentions carry `<link rel="webmention">`. Without `RSC_PUBLIC_URL` the whole
feature is off.

Checked at once, 400 if not met:

- both `http(s)`, at most 2,048 characters, not the same, no credentials;
- `source` is not on this site, and its host is a name, not an IP address: an address costs
  nothing, so each would have a site's share and a block would cover one only;
- `target` is `<public url>/post/<id>` (query and fragment ignored), a local post that
  federates (`local_only = 0`), by a visible member.

Then 202 and a job for the page and the post. The same pair again replaces its job.
A blocked site also gets 202 and no job: it does not learn that it is blocked. The same when
webmentions are off, except that a `source` that already has a response there gets its job, so
that its removal arrives. The answer is the same, or it would tell anyone which responses exist.

Limits, 429 beyond them: per client address 120 an hour, and 60 an hour for one site. An IPv6
client is its /64, since one connection has that many addresses; one /48 gets 600 an hour in
total and 120 for one site. All clients together get 600 an hour for one site. Ten clients, or
five networks, can use that up and so keep a site's webmentions out for the hour; it is set high for that reason. A shared
ending (`co.uk`) is one site here. Every request counts for its client and network, but for a
site only if its target is a post of a visible member, whether or not that member takes
responses: otherwise the 429 would tell. Hosts are at most 253 characters. At most 1,000 pages wait to be
read, 50 of them from one site; when full, the oldest retry makes room, otherwise 503.

### Reading the page

In the background, at most four fetches at a time; pages are parsed one by one.

- Fetched with `domain/fetch-page.ts` from the profiles work: address guard on every hop, 10
  seconds, 2 MB, HTML only. Its check for removed feeds is switched off here
  (`isTombstoned: () => false`): that is feed governance.
- Read in the stoppable thread, as a new job beside `feed` and `profile`: find the link, then
  the entry. A link to the post must be in an element's address attribute, found with a
  parser that is already installed; text, comments and scripts do not count. Query and
  fragment are ignored, as on arrival: if the target had to match as sent, a stranger could
  name a target Jane's page does not contain and so have her response removed.
- The entry is the first `h-entry` at the top level or directly inside a top-level `h-feed`:
  many WordPress themes wrap a single post in one. Only the known microformats count as
  items: `h-full` and the like are Tailwind's. The property that holds the target sets the
  kind, in this order: `in-reply-to` reply, `repost-of`, `like-of`, `bookmark-of`. Otherwise,
  and for a page without an entry, a mention. A link that is only in a comment, like or
  repost the page shows of others makes a mention by nobody: it is not its author's.
- Kept: kind, author name (100) and address, content (20,000 characters of HTML), date. A
  date in the future becomes the arrival time. Invisible
  and direction-changing characters are taken out of the name, as from profiles. Without an
  author the feed's author is taken, without a name the site is shown. Without content the
  summary or title is the text. RSC does not
  fetch a second page to find the author.
- Every address taken from a page is `http(s)`, without credentials, at most 2,048
  characters, or it is dropped.
- 404, 410, or a page without the link: a shown or waiting response is deleted. A hidden one
  loses its text but stays on record, so sending again cannot bring it back. Only the page
  itself can do this. If another address that led to it fails, the page is read and decides:
  otherwise a stranger's redirect to someone's reply could later remove it. RSC remembers
  the first such address only.
- **Moved pages.** When the address of a response now leads to another page, the old response
  is removed as above and the new page is decided on its own, like any new address. Nothing is
  carried over. Hide is therefore about one page; against a sender who comes back under new
  addresses there is Block.
- A refused address, a final address that is an IP address, another file type or a page too
  large: dropped at once. Unreachable or
  too slow: tried again after 15 minutes and 1, 4, 12 and 24 hours, then dropped; at once if the
  post is gone or the site has been blocked since. A response
  already stored stays.

### Deciding

Decided on arrival and stored as `waiting`, `shown` or `hidden`. The first that applies:

1. The admin blocks the person or site: not stored.
2. The member blocks the person or site: not stored.
3. The member holds everything: waiting.
4. The member or the admin allows the sender or site, or the site's front page is a verified
   link on the member's profile: shown.
5. Otherwise: waiting.

**Rules** belong to a member or to the admin:

| Rule | Covers |
|---|---|
| Allow a person | that author address **on that site**; on a page without an author, only other pages without one on that site |
| Allow a site | everyone on that host |
| Block a person | that author address on any site; without an author address only the site can be blocked |
| Block a site | that host and everything under it |

- **Blocking** hides what is already there, also what an admin had shown. Lifting a block does
  not bring it back.
- A block also ends what its owner had allowed for the same person or site, so lifting it
  later does not let them straight back in.
- **Allowing** shows what waits from that sender, except for members who hold everything.
- **Back to accept:** when a member saves that choice, what waits is decided again and allowed
  senders are shown. The setting for members who have not chosen does not do this: it would act
  for people who did not ask.
- One owner has at most 1,000 rules (409), with hosts of at most 253 characters. A member can
  act and change rules 300 times an hour (429).
- **Updates.** Hidden stays hidden. If the sender is now blocked, the response is hidden. If
  the text or author changed, it is decided again and any admin decision on it ends, so an
  approved text cannot be swapped once its sender is no longer allowed. While webmentions are
  off, changed text waits.
- **Admin over member.** An admin's Show or Hide on one response cannot be reversed by the
  member with Show or Hide. A member's block still applies.
- **Blocked means not shown.** While a block by the member or the admin covers the sender,
  neither can show or approve the response; the block is lifted first. Only a decision on one
  response is an admin's decision on it: what an admin's block hid, the member may show again
  once that block is lifted.
- **Off,** by member or admin, stops new ones; what is shown stays.
- At most 10 waiting per site and member; more are dropped. At most 200 per member: when
  full, the oldest from the site with the most makes room. Waiting ones are deleted after 30
  days, in the hourly housekeeping.
- For counting, hosts are grouped by their last two labels, so subdomains cannot multiply.

Accepted limit: on a host shared by many people, one of them can pose as another. Blocking
that site is the remedy.

### On the post page

`GET /post/:id/thread` gains `responses` for the post that was asked for and those below it,
as for members' replies: shown replies, oldest first, at most 200; and for the other kinds the count and the newest 20 senders.

- **Replies** sit in the tree under the post they answer, marked with their site, content
  through the one sanitizer like any remote post. They have no page here; "source" leads to
  the original.
- **Likes, reposts, bookmarks and mentions** are one line under the post, with names as
  links. If the author's address is on another host than the response, that host is named:
  "Jane (from shop.example)". Links to senders carry `nofollow noopener`.
- **Seen by feed too:** a response is left out when its page is the permalink of a visible item
  below the post it is about or above it, or of any item that an admin hid or its own site
  removed. `http` or `https` and `www.` make no difference here. Left out of the post
  page, the lists, the number waiting, the places for waiting ones and what an approval reaches.
  A copy counts only if it speaks for the page: the delivery people see (or, for a hidden item,
  would see) comes from a source on the page's own site, which also answered from there, or is
  the verified one (`verified_origin`); for a visible item that source must be allowed. All
  copies with one address are one item, and the first to come usually stays the one shown. Otherwise a member could follow a feed of
  their own that names Jane's page, and her response would vanish. The price: a planet's copy of
  her reply stands beside the response, also when her own feed brings it later.
  This is asked at each reading: either copy may come first, and when the feed's goes, the
  response is back, in the state it had: one that waited still waits, also if its sender has been
  allowed since. Otherwise a hidden post would come back as a
  webmention. This is the one place where feed moderation is read. After a feed is purged RSC
  no longer knows its posts; such a response then waits or shows like any other. A block hides responses, not what came by
  feed.
- Letter tiles instead of the sender's picture.
- Reply counts on cards and in feeds do not include responses.

**Answering:** "Reply" on a response opens the page's reply form with `?to=<response id>`.
Core accepts it only for a shown response to that post. The answer hangs from the post and
its `in_reply_to` is the response's page; the page places it by that address, and under the
post once the response is gone. A waiting member's answer keeps the response id
(`held_answers`, no foreign key to the response, like `in_reply_to_id`); on approval it is dropped if the
response is no longer shown.

In feeds the answer is a reply to the RSC post, because the projector derives that reference
from the parent. Peers that follow by feed therefore keep the conversation together.

## 3. Sending

- `createLocalPost`, `editLocalPost` and `terminallyDelete` add a job in the same
  transaction, due in 30 seconds, so quick edits go out once. Guest posts never get one.
  Waiting posts are created only when approved, so they need no rule. An edit that changes
  nothing adds no job.
- When due, the targets are the reply address and the links in the rendered text, the first
  20 addresses in total, plus those told before, at most 100 for one post. For a deleted post, only those told
  before.
- Skipped: mentions (`@name` that leads to `/u/<that name>`, on any site): their own site
  tells them; this site; a site or person the author or the admin blocks, also when a redirect
  leads there. Notices of deletion go to blocked sites too, so that they can remove our text,
  but only to pages that were told before.
- Discovery follows the W3C order: `Link` header, then the first `<link>` or `<a>` with
  `rel="webmention"`, in the thread. The header counts for any file type, so this uses
  `fetchBounded` directly. The target and the endpoint both pass the address guard. The
  endpoint keeps its query; redirects of the POST are not followed.
- No endpoint: done. So is a linked page that can never be read: 4xx except 429, a refused
  address, too large, or it stalls the parser. The endpoint: 2xx done; 4xx except 429 or a
  refused address failed. Anything else, of the page or the endpoint, is tried again on the
  schedule above, then failed.
- Per hour 100 targets per member, 60 per host and 600 in total; more wait for the next hour.
  The host of the endpoint counts too: pages of many sites may name the same one. A shared
  receiver such as webmention.io therefore gets 60 an hour from one RSC site.
- Nothing is sent for posts that exist before the upgrade, until their author edits one.
- While the admin switch is off, sending pauses; what is due goes out when it is on again. A
  member's "off" concerns receiving only.

## 4. Screens

One list component for both, in the language of `design-system/rsc/MASTER.md`. Every action
is a form.

**Member: `/responses`**, in the account menu with the number waiting, and in the main menu while some wait. Registered members.

- **Waiting**, **Shown**, **Hidden**. Each response: sender, site, kind, text, the post.
- Waiting and hidden text is plain and has no links; the addresses of the page
  and the author are written out. Among the shown ones these two are links.
  So are the addresses the text links to and its pictures, as they appear once it is shown.
  Nothing is cut off without a way to read the rest.
- Waiting: **Approve** (explained once above the list: it shows this and everything else from
  this sender, now and later; for the admin, to all members who accept responses), **Hide**, **Block
  person**, **Block site**. Shown: Hide and the blocks. Hidden: Show.
- **Senders:** allowed and blocked, each removable; allow or block a site by address.
- **New responses:** accept, hold all, or off.

**Admin: `/admin/webmentions`**, a tab in Admin.

- The same lists for the whole site with one search box for member and site; site-wide rules;
  the last 50 decisions; sending failures.
- On or off for the site, and the setting for members who have not chosen (accept).
- The member sees "Decided by an administrator".

An action carries the time the response last changed. If it changed since, it is refused with
"This response changed. Look again.", as approving people does today. Showing something from
a blocked sender is refused with who blocks: "You block this sender. Lift the block first.",
"An administrator blocks this sender.", or for the admin "This member blocks this sender."

**On the post page**, below the reply form: "Answered on your own site? Give the address",
for sites that cannot send webmentions. A plain form to `/webmention`; core answers a
browser with a short sentence.

## 5. Data

One migration, number 31, after profiles (29) and mentions (30).

- `webmentions`: `id`, `post_id` → `posts` ON DELETE CASCADE, `source`, `page`, `site`,
  `kind`, `author_name`, `author_url`, `content`, `published_at`, `changed_at`, `state`,
  `decided_by_admin`; unique `(post_id, page)`.
- `webmention_rules`: `owner_id` → `users` ON DELETE CASCADE, null for the admin; `action`
  allow or block; `covers` person or site; `site`; `author_url`, empty for "no author";
  `created_at`.
- `webmention_jobs`: `kind` read, expand or send; `post_id`; `url` (source or target);
  `state`; `told` (a notice
  was sent to it); `attempts`; `next_attempt_at`; `error`; unique
  `(kind, post_id, url)`. No reference: the post may be gone. "Expand" turns a changed post
  into send jobs. Finished send jobs are the list of those told before; they go with the post
  after its last notice.
- `webmention_audit`: admin decisions: who, when, what, about which page or rule.
- `webmention_modes`: `user_id` (CASCADE), `mode` accept, hold or off. No row: the site's
  setting.
- `held_answers`: `held_post_id` → `held_posts` ON DELETE CASCADE, `webmention_id`.
- Only new tables, no new columns, so the migration can run again after an operator went back
  to an older image.
- The site switch and the setting for members are rows in `instance_settings`.

Addresses of authors are compared as profile links are (`domain/same-page.ts`: `http` or
`https`, `www.` and a trailing slash make no difference), host without a trailing dot.

## 6. Parts

`core/src/webmentions/`, each testable alone:

| File | Does |
|---|---|
| `rules.ts` | decides from rules and settings; no database, no network |
| `read.ts` | page to response, page to endpoint; runs in the thread |
| `store.ts` | the tables |
| `worker.ts` | one loop over the jobs: read, expand, send |
| `send.ts` | finds an endpoint and notifies it |
| `routes.ts` | `/webmention`, `/me/webmentions*`, `/admin/webmentions*` |

Member and admin routes share handlers that take an owner: the member's own id, always from
the session, or none for the admin. The loop starts in `server.ts` and stops with
`stopLoops`. Reused: `fixedWindow` for hourly limits, `normalizeDomain` for typed sites, the
suffix comparison inside `banMatches` (taken out without its Gmail rule), `sweepHousekeeping`
for the 30 days. This shares code, not records.

## 7. Failure behaviour

- A page that stalls the parser ends its thread and is dropped.
- A crash loses nothing: the jobs are in the database and a step repeated is harmless.
- If responses cannot be read, the conversation is still shown, without them.
- Core down: a sender gets a gateway error and tries again by its own rules.

## 8. Tests

- **Rules:** a table of every rule against every setting, in order; approving a page without
  an author does not allow its site; the sender on another site; one person blocked on Bridgy
  while others there are not; a host under a blocked one.
- **Reading:** saved pages: a reply, like, repost and bookmark, a Bridgy like, several
  entries, no entry, author as text, `javascript:` addresses, the link only in a comment, a
  link with a query and a fragment, a hostile page.
- **Arrival:** each 400, each limit, one client cannot use up another's, private address,
  redirect to another host, to a blocked host and to this site, two addresses for one page,
  a stranger's redirect to a reply that later answers 410 (the reply stays), a target with
  a query the page does not contain (the reply stays),
  404, 410, link removed, page down for a day.
- **Moderation:** a member cannot read or act on another member's response; a guest cannot;
  hidden, link removed, link restored: still hidden; an admin decision holds against Show and
  Hide but not against a block; changed text waits again; a stale action is refused; off, and
  a removal still arrives.
- **Isolation:** a response appears in no timeline, feed, firehose or count; a blocked or
  removed feed address can still send webmentions; webmention rules change nothing for feeds.
- **Page:** RSC's own reader reads `/post/<reply>` as the reply, not its root; the reply
  address equals the target sent, also after the response is gone; a deleted post with replies
  answers 410; feed and webmention copy show once; a hidden feed copy hides both; answering
  works without JavaScript and is refused for waiting and hidden responses.
- **Sending:** create, edit with a link removed, delete, guest, waiting post approved, blocked
  site and its deletion notice, hourly limits, endpoint in each of the three places, relative,
  with a query, on a private address, a target that is not HTML.
- **Both ends:** two RSC instances where neither follows the other: reply, approve, answer,
  edit, delete.
- **After deploy:** the cases on webmention.rocks, and a reply from rmendes.net to a post on
  rsc.rmendes.net and back.

## Not included

Everything in the overall design's list, and: notice by email, finding authors on a second
page, re-checking shown responses by ourselves, response counts on timeline cards.
