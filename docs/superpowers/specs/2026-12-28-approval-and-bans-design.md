# Approval, bans and reserved names — design

**Status:** rev 1, awaiting review · **Date:** 2026-12-28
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
- **Waiting:** not approved, while the setting "New people need approval" is on.

## 1. Data (migration 28)

- `users.approved_at TEXT NULL`. The migration sets it for every local user except
  those whose auth user is anonymous. Existing guests are therefore waiting.
- `held_posts (id, author_id, content, in_reply_to_id, created_at)`; `author_id`
  references `users` with `ON DELETE CASCADE`, so account deletion and the guest
  sweep clear it with no extra code.
- `bans (kind, value, created_at, created_by)`, `kind` is `email` or `domain`,
  primary key `(kind, value)`.

Approval lives on `users`, not on better-auth's `user`: registering re-points the
same `users` row at the new auth user (`auth.ts` `onLinkAccount`), which is what
carries approval over.

`sessionAuth` stamps `approved_at` for a person it derives as admin, so admins never
wait and a fresh instance works.

## 2. What a waiting person can do

| Action | Result |
|---|---|
| Post or reply (web, API key, MCP) | Stored in `held_posts`; core answers `202 { held: true }`. |
| An 11th waiting post | `409`, "You already have 10 posts waiting for review." |
| See and delete their own waiting posts | `GET /me/held-posts`, `DELETE /me/held-posts/:id` |
| Edit a waiting post | Not offered. |
| Change name or handle | Allowed, unless they have a public post (below). |
| Follow local people | Allowed. |
| Add a feed, import OPML, create an API key | `403`, "available once your account is approved". better-auth's own `/api-key/create` is covered too. |

The gate for posts is `service.createLocalPostAs`, the one function every create
route uses. The posting limits and the "Guests can post" switch run before it,
unchanged.

**Frozen public content.** A waiting person can have public posts: an existing guest,
or anyone who posted while the setting was off. Until approved they cannot edit those
posts or change their name or handle (`403`), or both would be ways to publish
unreviewed text. They can still delete.

## 3. What everyone else sees

Nothing. A waiting person with no public post does not exist publicly: profile,
stats, follows, OPML, per-user feeds, handle lookup, and following them all answer as
for an unknown handle. One new lookup, `service.getPublicUser(handle)`, implements
the rule; every non-admin caller of `getUserByHandle` switches to it.

Visible = approved, or has a public post, or the setting is off.

## 4. Review (Admin → Review)

Lists waiting people who are registered, or who are guests with a waiting post,
oldest first, paged like the Users page. Each entry shows name, handle, email or
"guest", join date and the waiting posts, rendered through the existing sanitizer.
A reply shows a link to what it answers.

Actions, by user id, single or bulk:

- **Approve:** in one transaction, set `approved_at`, publish the waiting posts oldest
  first through `createLocalPost` with the approval time, and empty their queue.
  Peers are notified once. A reply whose target is gone is dropped, and the result
  says how many were. Whether a post federates is decided at publication by the
  existing rule, so posts written as a guest and approved after registration do.
- **Delete:** the existing account deletion.
- **Delete and ban:** section 5.

The admin menu shows the number waiting.

**Email.** The existing hourly sweep mails the admin addresses when someone is
waiting and no mail has gone out since the list was last empty. So at most one mail
per filled queue, up to an hour late. A flag in `instance_settings` records it; it is
set only after a successful send and cleared when the list is empty. Without a mailer
or admin addresses, nothing is sent.

**Setting.** "New people need approval", on by default, in the "Who can take part"
section. Turning it off publishes new posts directly; posts already waiting stay in
Review until handled. Turning it back on makes everyone the admin has not approved
wait again.

## 5. Bans

"Delete and ban" records the ban, then deletes the account. In that order: a crash in
between leaves a ban without a deletion, never the reverse. A guest has no address,
so for a guest it only deletes. An admin cannot be banned (`409`). A checkbox also
bans the whole domain; bulk actions do not offer it.

**Matching.** Lower-case, drop `+tag`; for `gmail.com` and `googlemail.com` also drop
dots and treat the two domains as one. A domain ban covers its subdomains.

**Enforcement** sits beside the closed-registration checks in `auth.ts`:

- Sign-up: `403`, "Registration isn't available for this address."
- Magic link to a banned address without an account: the usual answer, no mail.
- User creation hook: the backstop for links mailed before the ban.

A ban stops registration only. Existing accounts on a banned domain keep working.

Admin → Bans lists bans, adds an address or domain, and lifts them.

## 6. Users page

Guests are listed, marked "guest", and waiting people are marked "waiting".
"Delete and ban" joins "Delete account", single and bulk.

## 7. Reserved names

Reserved words: admin, administrator, mod, moderator, support, help, root, system,
staff, official, security. A non-admin cannot take a handle or display name in which
one of these is a whole word (names are NFKC-normalised, lower-cased and split on
anything that is not a letter or digit). Current holders keep theirs. Checked in the
one rename path, `service.updateUserProfile`.

Not covered: look-alike letters from other alphabets, and `adm1n`. Review shows the
name before approval; afterwards this is a known gap.

## 8. Other limits

Per person, shared by web and API key: 5 renames an hour, 60 follows an hour. Same
`fixedWindow` counter as posting.

## Web

- Posting while waiting returns to the same page with "Your post is waiting for
  review. Only you can see it."
- Home shows a "Waiting for review" panel with the person's own waiting posts and a
  Delete button each. Works without JavaScript.
- "Your lens" is hidden from a waiting person with no public post.

## Testing

- A waiting person's text and name appear on no public surface: timeline, thread,
  every feed, stream, firehose, profile, stats, follows, OPML, handle lookup. One test
  walks the list.
- Approve publishes in order, once, and drops replies to deleted posts.
- Guest registers before and after approval.
- Frozen edit and rename; the setting off, then on again.
- Ban variants, subdomain, early magic link, lift, admin refusal.
- The sweep mails once per filled queue and retries after a failed send.
- Migration 28 on a populated version-27 database.

## Rollout

1. Delete the Ailoot account first; the migration approves existing accounts.
2. Merge `feat/spam-limits` and this together, then deploy rsc.rmendes.net first.

## Left out

CAPTCHA, link and keyword filters, IP bans, editing waiting posts, approving single
posts, and a reason given to people who are refused.
