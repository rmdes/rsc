# Spam limits and emergency stops — design

**Status:** implemented · **Date:** 2026-12-28

## Problem

Posting had no limit (one guest published 500 posts in 1.9 s), sign-up, resend and
reset mail could be aimed at strangers without a cap, and an admin had no way to
stop an attack short of taking the site down.

## Limits

| What | Limit | Where |
|---|---|---|
| Create/edit a post or reply, per guest | 5 / 10 min | `core/src/api/post-limit.ts` |
| Same, all guests together | 30 / 10 min | same |
| Same, per account (cookie and API key share it) | 30 / 10 min | same |
| Sign-up, resend, reset, magic link: site-wide, each | 20 / hour | `core/src/auth.ts` `MAIL_ROUTES` |
| Same, per IP, each | 5 / hour | same |
| Sign-up, resend, reset: per recipient, each | 3 / hour | same |

- A refused post gives its slot back; slots are taken before the write, so parallel
  requests cannot overshoot.
- Magic links have no per-recipient cap: they expire in minutes, so spending a
  victim's allowance would lock them out.
- Counters are per process and in memory, like the existing caps.

## Switches (Admin → Settings)

- **Guest posting off:** guests can read and follow, not post or edit.
- **Registration closed:** enforced where better-auth creates a user, so it covers
  every route, including a magic link mailed before closing. A magic-link request
  for an unknown address gets the usual answer but sends nothing.

Both default to on. Web hides the matching forms; core enforces.

## Accepted costs

A site-wide limit can be used up by an attacker with several IPs. That blocks other
guests' posts, or one kind of mail, until the window rolls; accounts and password
login are unaffected.

## Not done

Guests in the admin user list, ban on delete, reserved names, holding new users'
feeds back from Explore, limits on renames and follows, CAPTCHA.
