# Profiles, h-cards and the hover card — design

**Status:** rev 2, built · **Date:** 2026-12-29
**Mock-up:** https://claude.ai/artifact/WebCEYeu8RWC2DGQhGd3To

Step 1 of 3. Step 2 is `@mentions` and people on other sites; step 3 is "For you"
(replies and mentions). Backlog: "The card is the identity surface" (CS-2),
"Confirmed elsewhere", "The page is the feed".

## Problem

A person on RSC is a handle and a display name. `/u/:handle` has no picture, bio or link,
and no microformats, so neither a visitor nor another site can learn who it is.

## Decisions (operator, 2026-12-29)

1. Every member has a native h-card, filled in by hand or imported from their website.
2. Anyone may import any website. A link is marked **verified** only while the page behind
   it links back to the profile with `rel="me"`.
3. A small card opens on a member's name, by hover, focus or tap.
4. The profile page leads with the name; the handle is under it.

## First, on its own: reading web pages safely

`mf2()` runs in one go and its time grows with the square of the page: 298 KB of `rel=me`
links blocks core for 0.5 s, 50 KB of nested `<div>` for 0.3 s, and 5 MB is allowed.
`discoverFeed` has this exposure today for any followed address that answers with a web
page. It ships before the rest.

Pages are parsed in a worker thread with a 5 second limit and a memory limit; at the limit
the thread is ended and the page counts as unreadable. HTML over 2 MB is not parsed. One
page at a time. Feeds in RSS, Atom and JSON are not affected. `parseCandidates` becomes
asynchronous for its two callers (`acquisition.ts`, `verification.ts`).

## What a profile holds

All optional. Registered accounts only; guests keep a name.

| Field | Limit |
|---|---|
| Picture | stored as a 256×256 JPEG |
| Bio | 500 characters, plain text, line breaks kept |
| Job title | 100 |
| Pronouns | 40 |
| Place | 100 |
| Links | 10, `http(s)`, 2,048 characters each, no credentials |

Text refuses the invisible and direction-changing characters the site name refuses
(`validateSite`); the bio may hold line breaks.

Migration 29:

- `profiles`: `user_id` primary key, `bio`, `role`, `pronouns`, `place`, `picture` (blob),
  `picture_version` (short hash), `updated_at`.
- `profile_links`: `user_id`, `position`, `url`, `verified_at`, `checked_at`; primary key
  `(user_id, url)`.

Both reference `users(id) ON DELETE CASCADE`, so every way an account goes away takes the
profile with it. `updated_at` changes only when the person edits, never by a link check.

- `retired_handles`: `handle` primary key, `user_id` (kept after the account is deleted), `retired_at`.

## Saving and importing

`GET /me/profile`, `PUT /me/profile` (whole profile), `POST /me/profile/import`. Cookie
session, registered accounts. They work while waiting for approval; nobody else sees the
result. An hour allows 30 saves and 10 imports per account and 60 imports in total. A failed
import counts too (`fixedWindow` without release): it made a request to an address the
person chose.

The display name moves into the profile form, so that an import needs one Save. It keeps its
own route and limit of 5 changes an hour: the profile is saved first, and a refused name is
reported without losing it. The username keeps its own form.

**Import** takes a website address and returns a draft. It stores nothing.

- The page is fetched with `fetchBounded` (private addresses refused on every redirect) with
  an HTML `Accept` header, a 10 second deadline of the caller's own covering the body, and
  a check for a 2xx answer; then read as above.
- Which h-card: the representative one (its `uid` and `url` are the page; else its `url` is
  one of the page's `rel=me`; else the only one whose `url` is the page), else the only
  h-card on the page. Cards are looked for at every level: in `items`, `children` and
  properties such as an entry's `author`. None: the page's `rel=me` links still
  fill in the links ("No h-card on that page, but these links"); without those either, "No
  h-card found on that page. You can fill in the form."
- Taken: `name`, `photo`, `note`, `pronoun(s)`, `job-title` or `role`, `locality` and
  `country-name` (on the card or inside its `adr`), `url`, and the page's `rel=me` links. White space is collapsed and each
  value cut to its limit. `photo` may be a string or `{ value, alt }`.
- Never taken, even when published: street address, postal code, birthday, telephone,
  email, keys, location coordinates.
- Links: `http(s)` only, the website first, without duplicates or the RSC profile itself.

The settings form shows the draft, with the picture as a small preview core made, and the
person presses Save. It works without JavaScript.

**Picture.** Save sends an address, never bytes: from the import, or typed. Left out means
keep the present one, `null` removes it. Core fetches it with the guts of the card photo
loader, split out so that it reports why it failed and takes the minimum size as an option: `https`, 5 MB, 16 megapixels, JPEG/PNG/WebP/GIF, one decode at a
time, no 5 KB minimum here. It draws it to 256×256. Drawing it anew also drops the
location data a phone photo carries; its orientation is applied first (link preview cards
too, which draw upright phone photos lying down today). If it cannot be fetched, the save is refused with the
reason and the form keeps what was typed. The address itself is not stored.

## Verified links

A link is verified when its page has a `rel="me"` link to `<public address>/u/<handle>`
(compared without trailing slash, letter case of host and handle ignored).

- Checked when saved, new links first, then those still without a mark, in the background; the page shows them
  unverified until then. A result is dropped if the handle or the link changed meanwhile.
- Checked again weekly by the housekeeping sweep. All checks together: 60 an hour.
- Redirects may only go from `http` to `https`, add or drop `www.`, or add or drop a trailing
  slash. Anything else, even on the same host, could be a page that sends visitors
  wherever its address says, and would lend its name to anyone.
- Links to this instance's own address are refused: profile pages carry `rel="me"`
  themselves, so one could verify itself.
- The mark stands beside the host and path, the host in its plain ASCII form, so
  `github.com/someone` never reads as `github.com`.
- A 2xx HTML page without the link, a 404 or a 410 loses the mark at once. Any other answer,
  or none, keeps it for 30 days since the last success.
- **Handles.** The website keeps linking to the old address after a rename or deletion, so
  the next owner of that handle would inherit the mark. A handle that ever had a verified
  link is retired when it is given up: only the same account may take it again. Renaming
  clears every mark and checks again.

## Where it shows

**Profile page `/u/:handle`:** picture, name, handle, job title · pronouns · place, bio,
links with their marks, Follow, feed link, the three counts, posts. Someone without a
picture has their letter tile, larger. The page description in link previews becomes the bio.

**Names.** `PersonName.svelte` replaces the plain handle link wherever a local author is
named: the home timeline, post page, replies, profile, following. It stays a link to the
profile. With JavaScript it opens the hover card after 300 ms of hover or on focus; a tap
opens it instead of following the link. Escape, leaving, or scrolling closes it. The card is
fetched once per person and page visit from `/u/:handle/card.json`; if that fails, the link
just works. It shows picture, name, handle, the first 150 characters of the bio, the first
verified link (else the first link, else the place) and Follow.

**Avatar.** `Avatar.svelte` shows the picture when there is one. The local author in every
item gets `avatar: string | null`, the picture's version (both builders: `projector.ts`
`projectLocal` and `logical/local.ts` `buildDto`). `GET /users/:handle/avatar.jpg`
serves it, passed on by web as `/u/:handle/avatar.jpg?v=<version>`, with a day of caching
and `nosniff`. Pictures are greyscale by CSS, as MASTER.md asks of every photograph.

**Live pages.** Saving a profile does not reload open timelines, as a rename does; the new
picture shows on the next load.

**Follow** posts to `/u/:handle?/follow` or `?/unfollow`, so it works from the page and the
card, with or without JavaScript. Not shown to yourself or to guests.

**Links out** carry `rel="me nofollow noopener"`, verified or not: a mark shows who, not
whether they are worth following.

## Microformats

- `/u/:handle`: the header is the page's representative `h-card` (`p-name`, `p-nickname`,
  `u-photo`, `p-note`, `p-job-title`, `p-pronouns`, `p-locality` for the place, `u-url`
  with `u-uid` for the profile, `u-url` and `rel="me"` for links).
- Posts on `/u/:handle` are `h-entry` in an `h-feed` (`u-url`, `dt-published`, `dt-updated`,
  `p-name` only when there is a title, `e-content`, `p-author h-card`, `u-in-reply-to`).
- `/post/:id` has one top-level `h-entry`: the post that was asked for, also when it is a
  reply shown under its conversation. A site that receives a webmention reads the first
  `h-entry` of the page, and must not get the root's author and text. Posts below it are
  `u-comment h-cite` inside it (`p-author h-card`, `u-url`, `dt-published`, `e-content`).
  Posts above it and side branches carry no microformats.
- `u-in-reply-to` is the parent's original address: a remote parent's own link, a local
  parent's address here, or the address the reply names when the parent is not known.
  On `/u/:handle` the parent is not loaded: a remote one is named by the address it gave as
  its id, and has no `u-in-reply-to` when that is no web address.
- Remote authors on a post page are marked with the name and address RSC shows, nothing
  more.

## Approval and moderation

- The card and the picture use `getPublicUser`: someone waiting, or deleted, answers 404.
  The page keeps `resolvePublicUser`, so a waiting person still sees their own.
- An approved guest keeps the page they have today, without profile fields.
- The review page shows a waiting person's picture (inline), bio and links as plain text,
  not clickable. Approving refuses if the profile's `updated_at` changed since the page was
  shown, like names and posts today.
- Admin → Users → person gets "Remove profile": it empties the profile and leaves the
  account.

## Failure behaviour

- Core down: the settings page says so; names stay links; the profile page answers as now.
- Import errors name the cause: address not usable, page not reachable, no h-card.

## Tests

- Import, from invented pages built like real ones (the repository is public, and real
  pages hold addresses and birthdays): a full card, private fields left out, several cards,
  a card inside an entry, `rel=me` only, nothing, and hostile text in every field. The real
  rmendes.net, aaronparecki.com, tantek.com, john.philpin.com and manton.org are read by
  hand before release.
- Page reading: the two shapes above at 2 MB end at the limit while core still answers other
  requests; the next page is read normally.
- Verified: link back, none, other handle, each kind of redirect, own instance, unreachable
  for 1 and 31 days, handle changed during a check, a retired handle asked for by someone
  else and by its former owner.
- Picture: stored size and format, no EXIF, refused kinds, version changes with the picture.
- Visibility: waiting and deleted people answer 404 to others on page, card and picture; the review
  page shows them; approving a changed profile is refused.
- Microformats: RSC's own import reads an RSC profile page back to the same values, line breaks in the bio aside.
- Hover card: link without JavaScript, keyboard, Escape, failed fetch.
- After deploy: import rmendes.net for `rmdes` on rsc.rmendes.net (the operator presses the
  button and adds the `rel="me"` link).

## Not included

Cards and mentions for people on other sites, a people list for other sites, notifications,
uploading a picture, automatic re-import, the picture on link preview cards, profiles in RSS.
