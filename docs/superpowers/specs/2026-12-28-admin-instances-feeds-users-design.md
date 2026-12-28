# Admin: instances, feeds and users — design

**Status:** implemented · **Date:** 2026-12-28 · **Code read at:** `6e11c99`
**Replaces the page from:** `2026-07-30-admin-source-management-redesign.md`
**Works with:** `2026-12-28-approval-and-bans-design.md` (Users page, bans)

## Problem

`/admin/feeds` is organised by internal state: seven sections, thirteen actions. A
source moves between sections as it is acted on, and nothing on the page is called
Delete. The two things that do delete both refuse most sources:

- **Reap** needs a source that is allowed, unfollowed and not federated.
- **Purge** needs a blocked source, and always bans the address.

So a followed feed takes block, open details, category, confirm, purge. Revoking an
instance leaves its author feeds behind as "orphans" to reap one at a time. On
2026-12-28 this took nine submits on rsc.rmdes.be and left blocked sources behind.

## Decisions (rmdes, 2026-12-28)

1. Organise by thing: **Instances, Feeds, Users**. Three pages that work the same way.
2. The list and the opened item sit side by side.
3. Pause, Quarantine, Block and Revoke stay. Nothing has to be done first to
   unlock an action.
4. Delete is one step. A deleted address can come back unless "Also block" is ticked.
5. "Also delete feeds" on a user is unticked by default.

## Terms

Every source is exactly one of these, first match wins. Core decides, in one place.

1. **Instance:** has a federation relationship, or was created by "Add instance"
   (`provenance = 'admin_federation'`), or has a `revoke` row in its audit history. The
   last part keeps revoked instances here whatever their origin, without a migration.
2. **Author feed:** created by verification (`provenance = 'origin_verification'`) on
   the scheme and host of an instance. Shown under that instance.
3. **Feed:** everything else, including author feeds whose instance is gone. So nothing
   is unreachable and there is no "orphans" section.

Only this classification, and the reads that list an instance's author feeds, count
revoked instances. `approvedInstanceFor` and `approvedInstancePrefixes` stay as they
are: they drive polling, cleanup and what new author feeds inherit, and a revoked
instance must not count there.

## 1. The pages

`/admin/instances`, `/admin/feeds`, `/admin/users`. `?open=<id>` selects the item, so
every item has a link and everything works without JavaScript.

- **Left:** search, the list, "More". Each row has a tick box, a name, one line of
  context and one status word.
- **Right:** the open item: status, name, address, its actions, then its details.
- Below 768px one side shows at a time, with a link back to the list.
- After a delete, the next item in the list opens.
- Follows `MASTER.md`: rules not boxes, square corners, 11px labels. The status is
  always a word, never only a colour.

**Status word**, first match: Blocked, Pending, Quarantined, Paused, Revoked, Active.

**Names.** An instance shows its host. A feed shows its latest known publisher name
from `publisher_names_v2`, else its host.

| Opened item | Details shown |
|---|---|
| Instance | Connected since, last fetch, its author feeds, recent posts |
| Feed | Added by, followers, last fetch, recent posts |
| User | Email or "guest", joined, feeds they added, their posts |

"Added by" is the longest-standing current follower of a feed someone subscribed to:
core does not record who added it. Feeds nobody added say "Found automatically".
Users, feeds and instances link to each other.

"Refresh now", run history and attribution mode sit under a closed "Technical details"
on the item. `/admin/sources/:id` redirects to the item; run history keeps its page.

## 2. Actions

| | Actions | Way back |
|---|---|---|
| Instance | Pause, Quarantine, Block, Revoke, Delete | Resume, Allow, Unblock, Reconnect |
| Feed | Pause, Quarantine, Block, Delete | Resume, Allow, Unblock |
| User | Delete (and "Delete and ban" from the approval spec) | |

An item offers either an action or its way back, never both. A blocked item offers
only Unblock and Delete. Nothing asks for a category: web sends `operator_policy`.

"Pending" is a federation left undecided by the old conversion. It offers Approve and
Reject instead of Quarantine and Revoke.

**Changes in core:**

- `unblock` returns a source to allowed, not quarantined, and activates followers who
  were waiting, as `allow` does.
- When an instance is unblocked, author feeds the admin had moderated individually go
  to quarantined, as today, so a blocked author does not reappear. The rest are allowed.
- Block, Unblock, Quarantine and Allow reach the author feeds of a revoked instance too,
  unless a connected instance covers the same host. Today they stop at revoked ones, and
  Block, Revoke, Unblock, Reconnect would leave the authors blocked for good.

The key-authed API shares these rules, so `API.md` documents the new `unblock`.

**Reconnect** is the existing establish command on the instance's own address. It is
not offered while the instance is blocked; Unblock is.

**Author feeds under a connected instance have no Delete.** Their posts also arrive
through the instance's own feed, so deleting the author feed would hide nothing and
the feed would be created again. The page says so in one line, and core refuses it
(`409`).

**Several at once.** Ticked rows can be paused, quarantined, blocked or deleted from
the foot of the list. Each row reports its own result.

## 3. Delete, in core

`POST /admin/sources/:id/delete` with `{ commandId, block }`. One transaction, one
ledger entry, one journal reset. The only refusal is the author feed of a connected
instance (section 2).

1. If `block`, write the block record first (`writePurgeTombstone`, category
   `operator_policy`). An address already on record is not an error.
2. Remove the source with `removeSourceEvidence`, the code Purge and Reap use today.
   Subscriptions, federation, push lease and audit rows go with it.
3. **For an instance**, do the same for each of its author feeds, first. Without
   `block`, an author feed someone here follows is kept and becomes an ordinary feed.
   If another instance on the same host remains, its author feeds are left alone.

**A block is not lost by accident.** For an item that is already blocked, "Also block" starts
ticked. An author feed blocked by itself stays blocked when its instance is deleted, and
so does a blocked feed deleted along with a user.

What survives: local posts, posts another remaining source also delivers, and replies
by local users, which hang under the existing "Post unavailable" placeholder.

The stored result names the address and the counts, because the ledger is all that
remains afterwards.

**Two existing faults this would expose, fixed here:**

- **Deleting during a fetch throws.** `recordHealth` inserts a row for a source that no
  longer exists, and does so again in the scheduler's error handler, which breaks that
  polling round. It must do nothing when the source is gone; `failAcquisition` likewise
  when its run is gone.
- **A blocked author feed can return.** Verification can reuse a response up to 10
  minutes old and create the source without checking the block list.
  `resolveVerificationBatch` must check it before creating anything.

The confirmation states what goes: number of posts and followers, and for an instance
the number of author feeds and how many are kept. `GET /admin/sources/:id` returns
those counts; they use the same rules as the delete.

`/reap` and `/purge` are removed with their web code. Only `/admin/feeds` and
`/admin/sources/:id` called them.
The automatic cleanup after the last unsubscribe keeps its own rules.

**Blocked addresses.** Deleted-and-blocked addresses are listed in a closed section at
the foot of the Feeds list. Unblock lets an address be added again. Several can be ticked,
since blocking an instance records each of its authors separately.

**Fetch history.** On a copy of a live database the largest instance took 5.2 s to delete:
every fetch ever made was on record, 880,000 for 1,645 posts. Records older than "Keep
fetch history for" (Admin -> Settings, 1 to 30 days, default 7) are now cleared a little at
each scheduler pass (`core/src/logical/fetch-history.ts`). Kept regardless: the fetch a post
arrived in, without which the post would vanish, and each source's newest fetch and newest
parsed one, which holds its push endpoint. At the same scale the delete then takes 0.09 s,
or 0.6 s with 30 days. The first clean-up of such a database takes about 7 hours.

## 4. Deleting a user

Account deletion already removes the feeds that only this person follows, except those
an admin has acted on or that back other content. The confirmation says how many go,
counted with the same rules.

The tick box covers the rest: "Also delete the 2 other feeds they added." That means
sources on the Feeds page they added, whoever else follows them. Never an instance or
an instance's author feed. The list is made before the account goes, and everything
happens in one transaction.

The guest rows, "waiting" status and "Delete and ban" belong to the approval spec. This
page takes them over as they are; whichever lands second adapts.

## Known limits

- One author of a connected instance cannot be muted. Separate feature.
- "Also block" on an instance covers its address and its known author feeds. A new
  author can still appear if another instance passes their posts on.
- An instance on http does not match authors on https, as everywhere else in core. They
  count as ordinary feeds.
- Deleting is final. The command ledger keeps who and when, not the content.
- Unticked, a feed followed again is fetched again, with whatever posts it still lists.

## Testing

- Every source is in exactly one group, for a mixed database with converted, revoked,
  pending and same-host instances.
- Delete succeeds from every state: followed, paused, quarantined, blocked, pending,
  federated, revoked, with audit history, with verified evidence.
- Instance delete: author feeds go, followed ones stay, and with `block` all go. A
  second instance on the same host keeps its author feeds.
- A failure part-way leaves everything in place. Repeating the command id does nothing.
- A fetch, push delivery or verification running during the delete neither crashes nor
  brings the source back.
- Blocked addresses cannot return by subscribe, OPML, redirect or verification.
- Local posts and replies survive, including posts a deleted source had echoed back.
- Block, Revoke, Unblock, Reconnect leaves an instance and its authors active.
- Quarantine, Block, Unblock leaves nobody's subscription waiting.
- The three pages work with JavaScript off, by keyboard, and at 375px.

**Speed.** The delete blocks core while it runs. Measure it on a copy of a live
database against the largest feed and the largest instance. Over 2 seconds, stop and
revise this spec rather than ship it.

## Rollout

No migration. Sources left blocked on 2026-12-28 appear on the new pages with Unblock
and Delete. Old `/admin/feeds` links keep working and open the list.
