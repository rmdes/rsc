# Log in with your website

Status: approved 2026-12-30 (screens: https://claude.ai/artifact/JxrDVXv2pKNxrbgA1Vhthc, private).
Replaces piece 6 of the IndieWeb overall design: no IndieLogin. RSC speaks
[IndieAuth](https://indieauth.spec.indieweb.org/) with the member's own login server.

## Why without IndieLogin

Every RSC site would have to be registered there by its operator, and would depend on one free
service that promises no uptime. Pieces 8 and 10 have to find a member's login server anyway.
People whose site has no login are pointed to IndieKey. IndieLogin can be added later.

## Rules

- An extra way in, to an account that exists. It never creates one. Email and password stay.
- A member adds the website once, logged in, on Settings → Your website. RSC sends them to their
  site, which confirms it. They get an email that a website was added.
- One website per member and one member per website, on each RSC site. The same website can open
  the member's account on several RSC sites.
- Admins may use it. The page says that whoever controls the website can log in as you.
- If the profile has a verified link to the front page of a site, the page offers that one. It is
  never switched on by itself: `rel="me"` says "my site", not "whoever runs it may log in as me".

## Flow

1. `POST /api/auth/website/start` with the address, from the log-in page or the settings page. RSC
   reads the page (guarded fetch, page thread) for `indieauth-metadata`, in the Link header or in
   `<head>`. Only https. Sites with only the older `authorization_endpoint` get "no login found".
2. It stores what it needs for ten minutes under a random `state`, ties that to the browser with a
   signed cookie, and answers with the address to go to. No `scope`: RSC gets the address and no token.
3. `GET /api/auth/website/callback/<server>`: cookie and `state` match, used once; the address is the
   one of this login server; `iss` is there and is the server's own; the code is exchanged at the
   authorization endpoint with the PKCE verifier.

   `<server>` is a hash of the endpoint. Without it, somebody could have a member start with their
   site, pass them on to the member's real login server, and use the code in a login of their own.
   `iss` is meant against that, but a name can be claimed; the address helps only if the server
   ties its code to it, and Indiekit 1.0.0-beta.29 does not. So both are checked, and
   servers of before 2022, which send no `iss`, are not supported.
4. The answer `me` is the website. If it is not the address RSC read, that page must name the same
   login server. Otherwise any server could claim any site.
5. Adding: the same member must still be logged in. Logging in: better-auth opens a session for the
   member who added the site.

Kept in better-auth's `account` table (`providerId` `website`, `accountId` the address), which
account deletion already empties. No migration. A small better-auth plugin, not `genericOAuth`:
that one needs a fixed server in its settings.

RSC describes itself at `/client-metadata.json`, which is its `client_id`.

## When it fails

The page says which: no login found, site not reachable, not confirmed, nobody here uses it,
another account has it, took too long. That nobody uses it is said only after the site confirmed,
so that nobody can ask RSC which websites have an account.

## Limits

20 starts an hour for one address and 120 for the site, because each fetches a page a stranger
chose. Adding has 10 an hour per member of its own, so strangers cannot use it up.

## Accepted

A password reset leaves the website in place, as it does API keys: the email about it is the warning.
