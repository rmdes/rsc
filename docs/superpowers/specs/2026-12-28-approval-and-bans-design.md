# Approval, bans and reserved names — design

**Status:** rev 4, implemented on feat/spam-limits · **Date:** 2026-12-28
**Builds on:** `2026-12-28-spam-limits-design.md` (branch `feat/spam-limits`),
`2026-12-28-deleted-means-deleted-design.md`

## Problem

One registered account wrote 158 of the 336 local posts on rsc.rmdes.be. Posting
limits slow such an account down; they do not stop it. A new account's first post is
public and federated at once, a guest never appears in the admin user list, and
deleting an account leaves no record, so the same address can register again.

## Decisions (rmdes, 2026-12-28)

1. A new person's posts are visible only to them until an admin approves the
   person, once. Guests follow the same rule; approval carries over on registration.
2. A ban blocks an email address and its variants, and optionally a whole domain.
   No IP bans.
3. Waiting posts live in their own table, which no public read path knows about.

## Terms

- **Person:** a `users` row with `kind = 'local'`, guest or registered.
- **Approved:** `users.approved_at` is set.
- **Waiting:** not approved, while the setting "New people need approval" is on. A
  signed-in account with no `users` row yet counts as waiting. A `users` row with no
  login at all (an old system account) never waits: nobody can sign in as it.

## 1. Data (migration 28)

- `users.approved_at TEXT NULL`. The migration sets it for every existing local
  person, guest or registered, who has a public post. Everyone else waits, including
  registered people who never posted: they may be sleeper accounts. They keep the
  feeds and API keys they already have. Admins are approved when they next sign in.
- `held_posts (id, author_id, content, in_reply_to_id, created_at)`. `author_id`
  references `users` with `ON DELETE CASCADE` and is indexed, so account deletion and
  the guest sweep clear it. `in_reply_to_id` has no foreign key: a waiting reply must
  not block its target's deletion.
- `bans (kind, value, created_at)`, `kind` is `email` or `domain`, primary key
  `(kind, value)`.

Approval lives on `users`, not on better-auth's `user`: registering re-points the
same `users` row at the new auth user (`auth.ts` `onLinkAccount`), which is what
carries approval over.

**Invariant: whoever has a public post is approved.** Publishing always stamps
`approved_at`, also when the setting is off. So nobody waiting has public text that an
edit or a rename could turn into spam, and no surface needs a special case for it.
`sessionAuth` stamps a person it derives as admin, so admins never wait and a fresh
instance works.

## 2. What a waiting person can do

| Action | Result |
|---|---|
| Post or reply (web, API key, MCP) | Stored in `held_posts`; core answers `202 { held: true }`. |
| An 11th waiting post | `409`, "You already have 10 posts waiting for review." |
| A waiting post over 10,000 characters | `400`, "Until your account is approved, a post can have at most 10,000 characters." Approved people keep 100,000. |
| See and delete their own waiting posts | `GET /me/held-posts`, `DELETE /me/held-posts/:id` |
| Edit a waiting post | Not offered. |
| Change name or handle, follow people | Allowed. |
| Add a feed, import OPML | `403`, "available once your account is approved". Gated in `SourceService`, which all three routes use. |
| Create an API key | `403`, in the app's own route and in better-auth's `/api-key/create` hook. |

The gate for posts is `service.submitPost`, the one function both create routes
call. `createLocalPostAs` stays the plain publishing step behind it. The posting limits and the "Guests can post" switch run before it,
unchanged.

## 3. What everyone else sees

Nothing: a waiting person's handle answers like an unknown one. One predicate,
"approved, or the setting is off", applied where a handle or name is looked up for
the public:

- `service.getUserByHandle` callers: stats, follows, OPML, per-user feeds, following.
- `resolveLocalAccount` in `projector.ts`: `/timeline?author=` and `?followed_by=`.
  (`/handles/:handle` reads reserved publisher handles, not people.)
- The WebSub/rssCloud topic check in `domain/push.ts`.
- Subscribe by URL and OPML import in `source-service.ts`. A hidden local handle
  answers "unavailable"; it must not fall through and be fetched as a remote feed.
- The joined names in `localFollowsFor` (`source-sqlite.ts`), for someone followed
  while the setting was off.

Two exceptions. Admin routes and **unfollow** still find everyone. And **a person
always finds themselves**: a registered person's home page opens on their own
"personal" timeline, so core lets the signed-in owner through and web sends the
session with that request. Without this, every newcomer's home page shows an error.

## 4. Review (Admin → Review)

Lists anyone with a waiting post, whatever the setting, plus registered people who
are waiting without one. Oldest first, paged like the Users page. Each entry shows
name, handle, email or "guest", join date and the waiting posts. A reply shows a link to
what it answers.

Waiting posts are shown as plain text, here and on their author's home page, for three
reasons. Cost: markdown is rendered inside the request, and 96 KB of table rows took
25 seconds, during which the web server answered nobody. Links: the admin sees where a
link really goes. Images: nothing loads from a stranger's server.

A guest who logs in to an existing account leaves the guest identity behind; the next
hourly sweep deletes it. Until then it has no auth user: it is not listed, and Approve
refuses it. (Published, its posts would no longer count as a guest's and would
federate.)

A filter shows registered people only. "Delete all waiting guests" empties the rest in
one confirmed step: the posting limit still admits about 4,300 guest posts a day.

Actions, by user id, single or bulk:

- **Approve** covers only what the admin saw. The form submits the handle, display name
  and waiting-post ids it showed. If the name differs or there is a post it did not
  show, core refuses with `409` and the page shows the person again. A post the person
  has deleted meanwhile is no reason to refuse. In bulk, each person succeeds or fails
  alone.

  In one transaction it sets `approved_at`, publishes the waiting posts oldest first
  through `createLocalPost`, and empties the queue. Each post gets the approval time
  plus one millisecond per position, since equal times sort by random id. Peers are
  notified once. Each reply's target is checked again with `itemOrdinaryVisible`, which
  `createLocalPost` does not do itself: a reply to a deleted or hidden post is dropped,
  and the result says how many were. Whether a post federates is decided at publication
  by the existing rule, so posts written as a guest and approved after registration do.
- **Delete:** the existing account deletion.
- **Delete and ban:** section 5.

The admin menu shows the number waiting.

**Email.** The existing hourly sweep mails the admin addresses when anyone is on the
list and the last such mail is at least 24 hours old, then stores the time in
`instance_settings`, only after a successful send. So: at most one mail a day, repeated
while someone is waiting. It keeps no "already mailed" flag, because every path that
empties the list would have to clear it, and one person left undecided would silence it
for good. Without a mailer or admin addresses, nothing is sent.

**Setting.** "New people need approval", on by default, in the "Who can take part"
section. While it is off, posts publish directly, and that approves their author.
Posts already waiting stay in Review until handled. Turned back on, people who have
not posted yet wait again.

## 5. Bans

"Delete and ban" records the ban and deletes the account, core and auth rows, in one
transaction. Plain account deletion moves into one transaction too: today a crash
between its two steps leaves a working login. A guest has no address, so for a guest
it only deletes. An admin cannot be banned (`409`). A checkbox, "Also block
everyone at example.com", names the domain it would ban. It is not offered for large
mail providers (Gmail, Outlook/Hotmail, Yahoo, iCloud, Proton) or in bulk; such a
domain can still be banned on the Bans page.

Adding a ban, from either page, also deletes matching sign-ups that were never
verified (never guests, which carry a placeholder address). Otherwise someone who signed up as `a+1`, `a+2` and `a+3` loses one and
verifies the next. Verified accounts that match are not deleted; the result lists them
by handle, so the admin can deal with each.

**Matching.** Lower-case, drop `+tag`; for `gmail.com` and `googlemail.com` also drop
dots and treat the two domains as one. A domain ban covers its subdomains.

**Enforcement** sits beside the closed-registration checks in `auth.ts`:

- Sign-up: `403`, "Registration isn't available for this address."
- Magic link to a banned address without an account: the usual answer, no mail.
- User creation hook: the backstop for links mailed before the ban.

A ban stops registration only. Verified accounts on a banned domain keep working.

Admin → Bans lists bans, adds an address or domain, and lifts them.

## 6. Users page

Guests are listed, marked "guest", and waiting people are marked "waiting".
"Delete and ban" joins "Delete account", single and bulk.

## 7. Reserved names

Reserved words: admin, administrator, mod, moderator, support, help, root, system,
staff, official, security. A non-admin cannot take a handle or display name in which
one of these is a whole word (names are NFKC-normalised, lower-cased and split on
anything that is not a letter or digit). Checked in the one rename path,
`service.updateUserProfile`, and only for a value that changes: the settings form
always sends both fields, and a current holder must still be able to change the other
one. The admin exemption applies on the web route; the API-key route does not know
who is an admin, so there reserved words are refused to everyone.

## 8. Other limits

Per person, shared by web and API key: 5 renames an hour, 60 follows an hour. Same
`fixedWindow` counter as posting. Subscribing by URL counts as a follow, an OPML
import as one; both can create follows. Each new follow makes every open page reload
its timeline, and so does each rename, which is why they are worth limiting. Guests are
free to create, so all guests together also share 60 of each an hour, like
`ALL_GUESTS` for posting.

## Clients

- **Web:** `createPost` returns whether the post was held; the home and reply actions
  then return to the same page with "Your post is waiting for review. Only you can see
  it."
- Home shows a "Waiting for review" panel with the person's own waiting posts and a
  Delete button each. Works without JavaScript.
- "Your lens" is hidden while waiting.
- **MCP:** `rsc_post` reports "Waiting for review" instead of "Posted. id=unknown",
  and its description stops promising that every post is public.
- `API.md` documents the `202`. `core/src/smoke.ts` expects a `201` from a guest post;
  it and any walkthrough that repeats it accept the `202`.

## Testing

- A waiting person's text and name appear on no public surface: timeline, thread,
  every feed, stream, firehose, profile, stats, follows, OPML, handle lookup. One test
  walks the list.
- Approve publishes in order, once, and drops replies to deleted or hidden posts. It
  refuses when a post or a rename arrived after the page was shown.
- A newcomer's home page loads and shows their own waiting posts.
- Guest registers before and after approval; a guest left behind by a login cannot be
  approved.
- Posting while the setting is off approves; the setting off, then on again.
- Ban variants, subdomain, early magic link, unverified sign-ups, lift, admin refusal.
- The sweep mails at most once in 24 hours, again the next day while someone waits, and
  retries after a failed send.
- "Delete all waiting guests" leaves registered and approved people alone.
- Migration 28 on a populated version-27 database.

## Rollout

1. Merge `feat/spam-limits` and this together; deploy rsc.rmendes.net first.
2. Remove remaining spam accounts with "Delete and ban", so the address is recorded.
   (Ailoot, koivo and luroastudio were deleted on 2026-12-28, before bans existed. If
   they return, they wait for approval like anyone new. The kavel account is left, with
   no posts, so it will be waiting.)
3. Approve the genuine registered people who have never posted.
4. An admin who only uses an API key opens the site once. Admins are approved when they
   sign in; until then their posts wait like anyone's.

## Known limits

- A waiting person's follow still counts in the public follower number of whoever they
  follow.
- A waiting person's own feed answers `404`. A peer that polls only that feed therefore
  keeps its copy of posts deleted just before the upgrade.
- The review mail comes up to an hour late, and the first check is an hour after a
  restart.
- Reserved names do not cover look-alike letters from other alphabets, or `adm1n`.
  Review shows the name before approval; a later rename is not reviewed.
- Someone whose login was revoked while a page was open posts as a new guest instead
  of getting an error. The "waiting for review" notice is their only hint.

## Left out

CAPTCHA, link and keyword filters, IP bans, editing waiting posts, approving single
posts, and a reason given to people who are refused.
