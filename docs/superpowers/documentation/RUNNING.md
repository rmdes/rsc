# Running RSC

RSC is two deployables: **core** (headless API) and **web**
(SvelteKit client). The web app talks to core only over plain HTTP, from its
own server-side code — core is never exposed to browsers, and there is no
CORS to configure. Browsers only ever talk to the web app.

Every routine command is wrapped in the repo `Makefile`. Run `make` with no
argument to list the targets; this guide uses them, and each target's exact
command is visible in `make help` and in the `Makefile` itself.

## Two ways to run

|                | Docker (Option A)                         | Local Node (Option B)                                |
| -------------- | ----------------------------------------- | ---------------------------------------------------- |
| **Best for**   | trying it, self-hosting, one-command start | hacking on core/web with host tooling (tests, LSP)   |
| **Needs**      | Docker + Compose v2                       | Node.js 22.18+ and npm                               |
| **Start**      | `make up`                                 | `make install`, then `make dev-core` + `make dev-web` |
| **Mailpit**    | bundled                                   | separate `docker run` (or real SMTP)                 |

Both serve the same app at <http://localhost:5173>. Pick one — you don't need
both.

## Option A — Docker (recommended)

One command brings up core, web, and Mailpit with live reload: edits to
`core/` and `web/` on the host hot-reload inside the containers
(`node --watch` + `vite`). No host Node install needed.

**Prerequisites:** Docker Engine and the Compose v2 plugin — check with
`docker compose version`.

### Dev stack

```bash
git clone https://github.com/rmdes/rsc.git && cd rsc
make up
```

- The **first** boot runs `npm ci` inside the container to populate the shared
  `node_modules` volume — it takes a minute (core's healthcheck allows a 60s
  start window). Later boots are fast.
- App: <http://localhost:5173>
- Mailpit — every outgoing email (verification, magic-link, reset):
  <http://localhost:8025>
- Both ports are bound to `127.0.0.1` only.

```bash
make logs      # follow all three services
make down      # stop the stack
```

Federation push is off in dev (no public URL). Writable state — the dev
SQLite DB, `web/.svelte-kit`, web's `node_modules` — lives in **named
volumes**, not the bind mount, so the containers (which run as root) never
leave root-owned files in your checkout. Removing the stack's volumes resets
the dev database.

### Auth API reference (dev only)

The dev stack serves a live [OpenAPI](https://swagger.io/specification/) /
[Scalar](https://scalar.com/) reference for every better-auth route (sign-in,
sign-up, verify, magic-link, reset, anonymous, …) — an interactive "Try it out"
console plus the raw spec. It is gated by `RSC_AUTH_OPENAPI` (set to `on`
in `compose.yaml`, unset everywhere else) and is **never reachable in
production** (see the boundary below).

**Access it (browser):**

- Interactive console: <http://localhost:8787/api/auth/reference>
- Raw OpenAPI 3.1.1 JSON: <http://localhost:8787/api/auth/open-api/generate-schema>
  (feed this to a client generator or any OpenAPI tool)

Note the port: **8787 is core directly**, not the app on 5173. Core is bound to
`127.0.0.1` only, so the reference is local to your machine.

**One-time step after pulling this change.** The flag is read from the
environment, which Docker fixes when the container is *created* — `node --watch`
hot-reloads code but not env. So a stack that was already running won't have it
until you recreate core:

```bash
docker compose up -d core      # or: make up  — recreates core with the new env
docker compose exec core printenv RSC_AUTH_OPENAPI   # → on
```

**Why it's safe (the two-guard boundary).** The reference lives under
`/api/auth/*`, which the web app proxies to browsers — so on its own the plugin
would publish an auth-docs console. Two independent guards prevent that, and
they hold live:

| URL | Result |
| --- | --- |
| `http://localhost:8787/api/auth/reference` (core, dev) | **200** — the console |
| `http://localhost:8787/api/auth/open-api/generate-schema` (core, dev) | **200** — the JSON spec |
| `http://localhost:5173/api/auth/reference` (via the web app) | **404** — proxy hard-blocks it |
| `http://localhost:5173/api/auth/open-api/generate-schema` (via the web app) | **404** — proxy hard-blocks it |
| `http://localhost:5173/api/auth/sign-in/anonymous` (via the web app) | **200** — normal auth still forwards |

So: reach it through **core on 8787** (internal/dev); through the **public web
app it is 404**. Guard 1 — the flag defaults off in prod and Cloudron, so the
plugin is never registered there. Guard 2 — the web auth proxy
(`web/src/routes/api/auth/[...path]/+server.ts`) returns 404 for
`/api/auth/reference` + `/api/auth/open-api/*` in **every** environment. A
single misconfiguration (flag flipped on in prod) still cannot leak it.

### Production

See [Install with Docker](../../guide/install-docker.md) and
[Run and maintain RSC](../../guide/operate.md). For developers:

- core publishes **no** host ports. It's reachable only through Caddy's
  public-path split (per-user feeds, the firehose, comment feeds, federation
  callbacks, `/webmention`) and internally via web. `/api/auth/*` deliberately routes through
  web: emailed link clicks are native GETs with no `Origin` header, and
  web's proxy supplies the one better-auth requires.
- `.env.example` documents the settings of this stack.

## Option B — Local dev (host Node)

Run core and web directly with your own Node — best when iterating with host
tooling (test runner, typechecker, editor LSP).

**Prerequisites:** Node.js 22.18+ (or 24+) — core's dev script runs the
TypeScript sources directly via Node's native type stripping (default from
22.18 / 23.6) and loads `.env` via `--env-file-if-exists`. npm is used with
workspaces, so run all commands from the repo root.

### Install and seed env files

```bash
make install       # npm install, then copy core/.env + web/.env from the
                   # examples if they don't exist yet (never overwrites)
```

Then set the one required value — the auth secret — in `core/.env`:

```bash
# core/.env
RSC_AUTH_SECRET=$(openssl rand -hex 32)   # paste the output as the value
```

All settings are listed in [configuration.md](../../guide/configuration.md). For development only
`RSC_AUTH_SECRET` and `RSC_TOKEN` are required.

`web/.env`:

| Variable | Required | Notes |
|---|---|---|
| `CORE_API_URL` | yes | Base URL of core, e.g. `http://localhost:8787`. |
| `BODY_SIZE_LIMIT` | for the built app | Largest form web accepts. Set it to `11M`: 10 MB of pictures and the text (the longest is about 900 KB); the default is `512K`. Docker and Cloudron set it. |

Web no longer needs a shared token — it forwards the visitor's own session
cookie to core instead. Nothing core-related is marked `PUBLIC_*` — the
browser never holds a core URL. Live updates reach the browser through web's
own `/stream` route, which proxies core's SSE endpoint server-side.

### Mailpit for local email

Optional — only if you want to exercise the email flows; the anonymous guest
flow needs no mail at all. (Option A bundles Mailpit; here you run it
yourself.)

```bash
docker run -p 1025:1025 -p 8025:8025 axllent/mailpit
```

Set `RSC_SMTP_URL=smtp://localhost:1025` in `core/.env`, then read
captured verification/magic-link/reset emails at <http://localhost:8025>.

### Run

Two terminals, from the repo root:

```bash
make dev-core      # terminal 1
make dev-web       # terminal 2
```

Then open <http://localhost:5173>.

### Tests and checks

```bash
make test          # core + web test suites
make check         # typecheck core + svelte-check web
```

---

The rest of this document is **shared reference** — it applies however you
launched the instance.

## Link previews

A shared link shows a card core draws for the post: author, text, site name and the
post's own photo if it has one. Admin → Settings → "Site and link previews" sets the site
name, its description and the image for pages without a card (`https`, best at 1200 × 630).
Posts in alphabets the bundled fonts lack use that image too.

- Core downloads the photo from the author's server when a card is first asked for; if it
  cannot, the card is drawn without it and tried again after 10 minutes.
- Cards live in memory only; a restart draws them again.
- Apps keep the previews they fetched. An edited post gets a new picture address, but an
  app may show the old one until it looks again.
- To change the default image, edit and run `core/scripts/site-card.ts`.

## Profiles

Registered members can fill in a profile under Settings: picture, bio, job title,
pronouns, place and up to 10 links. Everything is optional and plain text. Guests only
have a name. The profile shows on `/u/<handle>`, which is also an h-card that other sites
can read.

**For members**

- *Import from my website* reads the h-card on that page and fills in the form. Nothing
  is saved until you press Save. Address, birthday, phone and email are never taken.
- The picture is an `https` address, not an upload. RSC downloads it once and keeps its
  own small copy. Changing the picture on your website does not change it here.
- To get a link marked **verified**, put a link back to your profile on that page:
  `<a rel="me" href="https://rsc.example.org/u/ann">@ann</a>`. Settings shows the line to
  copy. Then save your profile again: RSC looks at once at every link that has no mark yet.
- After a rename every mark is cleared and the links are checked again. Change the link on
  your website to the new address.

**For operators**

- There is nothing to configure. Links can only be verified when `RSC_PUBLIC_URL` is set.
- Pictures over 5 MB or 16 megapixels are refused. JPEG, PNG, WebP and GIF are read.
- A link is checked when it is saved, at every later save while it has no mark, and about once a week. If the page
  answers without the link back, is gone, or redirects to another page, the mark goes away. If the page cannot be
  reached, the mark stays for 30 days after the last good check. While someone waits for
  approval, their links are not checked.
- One hour allows 30 saves and 10 imports per account, 60 imports in total and 60 link
  checks in total (20 per member). Checks that do not fit wait for a later hour.
- Once a link was verified, the handle belongs to that account for good. Nobody else can
  take it after a rename or after the account is deleted, because the website still links
  to it.
- Somebody who changes their name keeps the old one too: `/users/<old>/…` answers 301 and
  `/u/<old>` forwards. Up to 10 names for each account, not for guests or people who wait for
  approval. Names given up before 2026-12-30 were not kept.
  To free the names of an account:
  `DELETE FROM retired_handles WHERE user_id = '…'`.
- Admin → Review shows the profile of someone who is waiting, as plain text. If the person
  changes their name or profile, or posts again, after you opened the page, Approve is
  refused and the page shows what is there now.
- Admin → Users → a person → *Remove profile* empties the profile. The account, its name
  and its posts stay, and the person can fill it in again.

## Pictures in posts

- Stored as JPEGs of about 300 KB in the table `post_pictures`, so they are in every backup of the database.
  How much there is: `SELECT count(*), sum(size) FROM post_pictures`.
- Core opens one picture at a time and holds at most 3 uploads in memory. A member can upload 40 an hour;
  somebody who waits for approval has 20 MB at most. An upload that no post used is deleted after a day.
- `/pictures/<id>.jpg` answers only for a published post of a visible person, and browsers keep it for an
  hour at most. Feeds carry it as `<enclosure>` and at the end of the HTML.

## Mentions and "For you"

Typing `@` in a post opens a list of people. A name that is known when the post is saved
becomes a link to that person's profile; any other `@word` stays text. The person mentioned
finds the post under **for you** in the menu, with direct replies to their own posts and the
number of new ones.

**For members**

- You can mention members of your own site and of sites that are **connected both ways**:
  each has added the other under Admin → Instances. Feeds cannot be mentioned.
- A mention always shows as `@name`. The card on the name says which site someone is on.
- At most 10 different people in one post. `\@name` stays text. Guests can only mention
  people on this site.
- Opening *for you* sets the number to zero; without JavaScript, *Mark all as seen* does.
  Pointing at it does not.

**For operators**

- There is nothing to configure, but `RSC_PUBLIC_URL` must be set.
- **The list of members is public** at `/api/v1/people`: handle, name, picture, short bio,
  first link and place of every registered, approved member, also of those who never posted.
  Connected sites need it. Guests, people waiting for approval and e-mail addresses are never
  on it. Somebody deleted or banned can still appear there for up to 6 minutes.
- Each connected site is asked about once an hour whether it lists this one, and who its
  people are; also when you connect it. Somebody banned there disappears from the list here
  within about an hour. If a site cannot be reached, its last list is used for 24 hours.
- After *Allow*, *Unblock* or *Resume* it can take up to an hour until its people can be
  mentioned again. The same goes for the side that connected first, and after upgrading
  two connected sites to the first version with mentions: restart the app that was first to
  have it read the other one at once. After disconnecting and connecting a site again, old mentions from it can
  count as new once.
- Replies from anywhere they show in a conversation appear under *for you*; mentions only from
  this site and from sites connected both ways.

**When two entries are one post.** An RSC site publishes a post in two feeds: everybody's
(`/users/rss.xml`) and the author's. rss.chat does the same. If you read both, you see the post
once. Every other entry is a post of its own, also when it has the same link: a link blog or a
Hacker News feed shows its own entry about a page, next to the page's own post if you read that
site too. So a story can appear once for each feed that has it, and a site read through two of
its own feeds (its blog and its podcast, say) shows a post in both twice.

A feed is stored and read once, however many members follow it. That also holds when they enter
another address of the same site that permanently forwards to it, by hand or in an OPML import.

Nothing in another site's feed can change a post, remove it or mention people with it. If the
address of a `/users/…` feed starts to forward to another site, the posts that are here stay as
they were. A reply goes below the post it names if both came by feeds of the same site, or if
that post came from its link's own site. Otherwise it stands alone, with a link to what it
answers. An author is marked as verified only if their feed is on the site the post came from.

Posts that were joined before version 32 of the database stay joined.

## Logging in with a website

A member can add their own website under Settings → Your website and then log in with its
address instead of a password. The website must have a login of its own that speaks
[IndieAuth](https://indieweb.org/IndieAuth): Indiekit has one, WordPress has a plugin, and
[IndieKey](https://indiekey.id) gives one to any site. There is nothing to set up or to register for
the operator, but RSC must be reachable over https under `RSC_WEB_ORIGIN`: login servers read
`/client-metadata.json` there.

It opens the account that added the website and never creates one, so approval, bans and closed
registration work as before. A website belongs to one member here; the same website can be used
on several RSC sites. Members get an email when a website is added. Whoever controls the website
can log in as that member, also when that is an admin.

## Responses from other sites

Someone can answer a post on their own website. Their site then sends RSC a short notice, a
"webmention", with two addresses: their page and our post. RSC reads their page and shows what
it says: a reply, a like, a repost, a bookmark or a mention. It works the other way too: when a
member answers or links to a page, RSC tells that site if it takes webmentions. Neither side
has to follow the other.

Nothing received this way enters a timeline, a feed or the firehose. It is shown only on the
page of the post it answers.

**For members**: *Responses* in the account menu, and in the main menu with their number while some wait.

- A response from a new sender waits. **Approve** shows it, and everything else from that
  sender from then on. **Hide** hides one response; it stays hidden when the page is sent
  again. **Block** hides every response from a person or a site and drops what they send later.
  It does not touch what comes by feed: if you follow that site, its posts stay.
- Your own site does not wait: while its front page (`https://ann.example/`) is marked verified on
  your profile, what comes from that host is shown at once. A page on a shared site, such as
  `https://github.com/ann`, does not do this. What was already waiting still waits for you.
- An answer that also came by feed, from the site it is on, is shown once, as the feed's post. It
  does not wait and is in no list, for as long as the feed's post is there. When that goes, the
  response is back; one that was not shown before waits, even if you have allowed its sender since.
  A copy in another site's feed, such as a planet, does not count: both are there, also if the
  site's own feed follows later and the planet's copy stays the one shown.
- A changed page changes the response. If its sender is no longer allowed, it waits again. When
  the page is gone or no longer links to the post, the response goes too.
- *New responses* has three choices: accept (new senders wait), hold everything, or off. What
  is shown stays. Back on accept, what waits from senders you allow is shown at once.
- Below every post that takes responses is a form for people whose site cannot send webmentions: they give the
  address of their answer.
- A post you publish or edit goes out about 30 seconds later, to at most 20
  addresses: the page it answers, then the links in it. Mentions of people are not among them.
  When you delete it, everyone who was told is told again. Posts by
  guests are never sent.

**For operators**: Admin → Webmentions.

- It needs `RSC_PUBLIC_URL`. Without it nothing is received or sent. There is no other
  variable: the switch for the whole site and the choice for members who made none (accept)
  are on that page.
- It lists the responses to all members' posts. A member cannot undo what an admin hides or
  shows. A site blocked there is blocked for everyone, and your members' posts are not
  announced to it.
- These rules are separate from feeds, bans and approval of members. Blocking a feed does not
  block webmentions from that site, or the reverse. One exception: a post you hid does not
  come back as a webmention, if it came by feed from its own site. If you hid a post because
  a feed had forged it, block that feed and then show the post again: the real one takes its place.
- Turning the switch off pauses sending as well. What is due goes out when it is on again.
- The page also shows the last 50 decisions of admins and the sites whose webmention address refused or did not answer.
- **`POST /webmention` is open to everyone.** Both proxies in this repository (`Caddyfile`,
  `cloudron/nginx.conf`) send it straight to core. If you use your own, do the same and pass
  on `X-Forwarded-For`, or all senders share one limit.
- Limits for senders, by the hour: 120 notices from one address (an IPv6 /64 counts as one), 60 of
  them about one site; 600 from one IPv6 /48, 120 of them about one site; 600 about one site from everybody together. 1,000
  pages wait to be read, 50 from one site. At most 10 responses from one site and 200 in all wait
  for a member, for 30 days. A page on an IP address instead of a name is refused.
- A site is counted by the last two labels of its name, so everybody under a shared ending such
  as `github.io` or `co.uk` shares the hourly limit, the 50 pages that wait to be read and the 10
  waiting responses. Decide about those that wait, and others can come in.
- `www.example.com` and `example.com` are one site, in rules and in limits.
- One owner, a member or the admin, can have 1,000 rules. A member can make 300 decisions an hour.
- A blocked site is told "accepted" like any other, and so is everybody who writes to a member
  who takes no responses. But the owner of a blocked site can work it out from its own log: RSC
  never fetches the page.
- Limits for sending: 60 an hour to one site, 100 for
  one member and 600 in total; the rest goes out later.
- RSC reads a page of at most 2 MB, for at most 10 seconds, and refuses private addresses. If a
  site cannot be reached, it tries again after 15 minutes and 1, 4, 12 and 24 hours.
- Core starts with `UV_THREADPOOL_SIZE=10` in both images: five names are looked up at a time
  instead of two, so that one or two slow name servers do not hold up the feeds. If you start core yourself, set it too.

## Identity & sessions

RSC uses [better-auth](https://www.better-auth.com/), mounted in core
at `/api/auth/*`, with cookie-based sessions (`rsc.session_token`,
host-only, `httpOnly`, `SameSite=Lax`). There is no separate sign-up step to
start using the app:

- **Visitors act first.** The first write from a fresh browser (e.g.
  submitting the compose form) transparently mints an anonymous better-auth
  session and, with it, a local RSC identity handled `@guest-XXXXXX`.
  No form, no page reload.
- **Register to keep it.** Signing up while holding a guest session
  re-points that same identity at the new account — same handle, same
  posts, same follows — rather than creating a second one. Log in as an
  *existing* different account instead, and the guest identity is abandoned
  (its posts stay put; nothing is merged).
- **Idle guests are swept.** An anonymous identity untouched for
  `RSC_ANON_TTL_DAYS` (and abandoned guests from the above) are
  deleted, cascading their posts and follows, by an hourly background sweep.
- **Never-verified sign-ups are swept too.** The same hourly sweep deletes
  accounts that were created but never verified their email, once they are
  older than `RSC_UNVERIFIED_TTL_DAYS`. Nothing is lost: this instance runs
  hard verification, so an unverified account can never sign in, and therefore
  has no posts, follows or subscriptions to cascade — the row is an email
  address and a password hash. This is what bounds the accumulation left
  behind by abandoned sign-ups, an SMTP outage, or sign-up spam (the mail
  *rate* is capped separately, see below).
- **New people wait for approval.** Posts and replies from a new account or guest
  are visible only to their author until an admin approves the person, once, under
  Admin → Review. Someone who is waiting can have 10 posts waiting, of at most
  10,000 characters each, shown to them and to admins as plain text. They cannot add
  feeds or create API keys, and their handle answers like an unknown one. Approval
  carries over when a guest registers. If mail is configured, the addresses in `RSC_ADMIN_EMAIL` get at most one
  mail a day while anyone is waiting. "Delete and ban" (Review and Users) also stops
  the address and its variants from registering again; Admin → Bans lists bans, adds an
  address or a whole domain, and lifts them. "New people need approval" under Admin →
  Settings turns all this off; while it is off, whoever posts counts as approved.
- **Posting is limited.** Creating or editing posts and replies: 5 per guest, 30
  from all guests together, 30 per registered account, per 10 minutes. API-key
  writes share the account's allowance. Name changes are limited to 5 an hour and
  follows to 60 an hour per person; all guests together share 60 of each.
- **Account mail is limited.** Sign-up, verification resend, password reset and
  magic link each have their own allowance: 20 an hour site-wide and 5 an hour per
  IP; all but magic link also 3 an hour per recipient. Counters are in memory and
  reset on restart.
- **Emergency stops.** Admin → Settings → "Who can take part" turns off guest
  posting and new registrations. Existing accounts keep working.
- **Adding a feed requires registration.** `POST /me/subscriptions`
  (subscribe by URL) and OPML import (`POST /me/follows/opml`) 403 for
  anonymous sessions — each new feed is a standing polling cost, so only
  registered accounts can create them. Posting, replying, and following
  existing users work anonymously.
- **Behind a reverse proxy**, core's per-IP rate limiting (e.g. on anonymous
  sign-in) keys on `x-forwarded-for` as forwarded by the web server —
  production deployments must ensure the web server sets it to the real
  client address.

## Email (verification, magic link, password reset)

Email accounts require SMTP. Set `RSC_SMTP_URL` to enable them; leave
it unset and the instance runs guest-only for email purposes (see below).
For where to point it, see the Mailpit notes in Option A/B above.

- **Hard verification.** `POST /register` (email + password) never signs the
  visitor in — an account can't sign in until its verification link (emailed
  on sign-up) is clicked. Guests keep working the whole time; only that one
  account is blocked until verified.
- **Magic link both logs in and verifies.** Requesting a login link
  (`POST /api/auth/sign-in/magic-link`) and clicking it is a full sign-in
  *and* marks the account verified in the same step — it's the recovery path
  for a registered-but-unverified account, not just an alternative to a
  password. NOTE (better-auth `revokeUnprovenAccountAccess`): when a magic
  link unblocks a *still-unverified* password registration, better-auth
  revokes that unproven password so a pre-verification hijacker can't keep
  it — the user's next password sign-in then fails, and they set a new one
  via `/forgot` → `/reset`. Expected, not a bug.
- **Guest → account carry-over is same-browser.** Registering while browsing
  as a guest keeps the guest's posts only if verification and the first
  sign-in happen in the SAME browser (the anon cookie is what links them).
  Verify on one device and first sign in on another → the guest is not
  carried over. Same-browser is the normal path; cross-device merge waits on
  IndieAuth.
- **Password reset** (`POST /api/auth/request-password-reset` then
  `POST /api/auth/reset-password`) needs mail for the same reason: the reset
  link is emailed.
- **Without SMTP, email accounts are unavailable.** `RSC_SMTP_URL`
  unset means `GET /health` reports `mailEnabled: false`; core refuses
  `POST /sign-up/email`, `POST /sign-in/magic-link`, and
  `POST /request-password-reset` with `503` before any account row is
  created (no half-registered accounts), and the web app hides those forms
  behind a "post as a guest instead" message. The anonymous guest flow is
  entirely unaffected — it needs no email at all.

**Cloudron:** the mail addon injects its own SMTP env vars — point
`RSC_SMTP_URL` at them (e.g. build it from `MAIL_SMTP_SERVER`,
`MAIL_SMTP_PORT`, `MAIL_SMTP_USERNAME`, `MAIL_SMTP_PASSWORD`) in the
package's start script or manifest env mapping; core itself only ever reads
`RSC_SMTP_URL`.

## Feeds & push

**Very large feeds.** At most 5 MB of a feed is read. A longer one, usually a podcast with
every episode it ever had, is read up to its last whole item: feeds list the newest first.
It shows as "completed truncated" in the source's run history. A longer feed that starts
with its oldest item, or is not RSS or Atom, is refused ("body_limit").

Every local user's posts are published as standard feeds:

- `GET /users/<handle>/feed.xml` — RSS 2.0
- `GET /users/<handle>/feed.json` — JSON Feed 1.1

Another RSC instance can add either URL as a remote user — that is
the federation loop. A remote user's handle redirects (302) to their
canonical feed instead.

- `GET /users/rss.xml` — the firehose: every local post from every local
  user, newest first, RSS 2.0. Each item carries a core RSS `<source url=…>`
  naming its author and pointing at their personal feed (the same element
  our own ingest reads for attribution), so a subscriber can tell items
  apart even though they share one feed. It's a first-class push topic too —
  WebSub and rssCloud subscribers can register on it exactly like a
  per-user feed. Named divergence from the rss.chat/Dave convention
  (deliberate): rss.chat emits `guid isPermaLink="true"` where the guid IS
  the permalink; we instead put the shareable permalink in `<link>` and
  keep `<guid>` an opaque, stable UUID — changing guid values would make
  every existing post reappear as new to subscribers.

Push is **opt-in** (default: plain feeds, polling only):

| Variable | Values | Meaning |
|---|---|---|
| `RSC_PUBLIC_URL` | `https://your.host` | Public origin; required for any push mode. |
| `RSC_WEBSUB` | `off` (default) \| `self` \| hub URL | `self` runs a WebSub hub at `POST /hub`; a URL advertises that external hub and pings it on every local post. |
| `RSC_RSSCLOUD` | `off` (default) \| `on` | Adds `<cloud>` to RSS feeds and serves `POST /rsscloud/pleaseNotify` (thin pings). |

Notes:
- Subscriber callbacks are verified with a challenge and must be public
  hosts — loopback/private addresses are rejected by design.
- Behind a reverse proxy, forward `X-Forwarded-For` — the rssCloud
  no-`domain` registration path needs the requester's address.
- Delivery is best-effort (one retry). Subscribers that miss a ping catch
  up on their next poll.

### Feed discovery

Before a member subscribes, core reads the address (`core/src/domain/check-feed.ts`). A feed is saved
at once. For a page it lists the feeds the page names, or tries `/feed/`, `/feed.xml`, `/rss.xml`,
`/atom.xml` and `/index.xml`, and adds the page itself if it has `h-entry` posts. Nothing is saved
until the member ticks one. *Add instance* makes the same check, but only refuses.

A check reads at most 9 addresses, 3 at a time, in 20 seconds. Limits: 30 checks an hour for each
member, 200 for the site, one at a time for each member. An OPML import and the routes for scripts
(`/ops/sources/federation`, `/admin-api/sources`) are not checked.

Private, blocked, deleted and unknown addresses all get one answer, without a request. Why a poll
failed is stored as a code in `acquisition_runs_v2.failure_category`
(`core/src/domain/fetch-reason.ts`); the sentences are in `web/src/lib/feed-reasons.ts`. A followed
feed shows as not working after 3 failures in a row, or after the first if it was never read.

### Receiving push (push-in)

When a followed feed advertises WebSub (`rel="hub"`, also honored from HTTP
`Link` headers) or an rssCloud `<cloud>` element, core subscribes
automatically and new items arrive by push instead of waiting for the next
poll. Push-subscribed feeds still poll as a safety net, at 10× the normal
interval.

| Variable | Values | Meaning |
|---|---|---|
| `RSC_PUSH_IN` | `on` (default) \| `off` | Kill-switch. Effective only when `RSC_PUBLIC_URL` is set (subscriber callbacks need a public address); without it, push-in stays dormant and polling continues. |

Callback endpoints (public, no auth — verified by construction):
`GET|POST /websub/callback/<token>` (token is per-subscription and
unguessable; fat pings must carry a valid `X-Hub-Signature`, any of
sha1/sha256/sha384/sha512 — invalid pings are discarded silently) and
`GET|POST /rsscloud/notify` (thin pings only trigger a re-fetch of the
already-stored feed URL, floored at once per 30 seconds per feed).

The rssCloud `<cloud>` element has no scheme field, so an https instance
registering on a non-443 public port still advertises an `http` callback;
serve push on `:443` when running behind https.

## Stale DB warning

**Schema changes are now migration-gated.** Core refuses to start against a
database it cannot handle, with a clear error instead of silent 500s:

- `pre-migration database — delete it (dev data only) and restart` — the file
  predates the migration system. **The first boot after this change will say
  exactly that for every existing dev DB, including freshly recreated
  spine-era ones.** Delete it:

  ```bash
  rm -f core/data/rsc.db
  ```

- `database is newer than this build` — the file was created by a newer
  checkout; update your checkout (or delete the dev DB).

From now on, schema upgrades apply automatically at startup.

**Going back to the image before cards showed what a like or reply is about** (database version 39). Do the
same as below, under webmentions, with `user_version = 39`. Nothing is lost.

**Going back to the image before pictures in posts** (database version 38). Do the same as below, under
webmentions, with `user_version = 38`. Posts show without their pictures there, and the pictures are back
after the next upgrade. Do not approve anyone whose waiting posts have pictures meanwhile: they would be lost.

**Going back to an image before link cards showed the page's own picture** (database versions 36 and 35;
from 38 to 37 set `user_version = 37`, nothing changes).
Do the same as below, under webmentions, with `user_version = 35` for both. Nothing is lost, but the
cards show broken pictures there.

**Going back to the image before entries of one feed were told apart** (database version 34). Do the
same as below, under webmentions, with `user_version = 34`. Posts stay as they are. Entries with one link that
arrive while the older image runs are joined again, and told apart by the next upgrade.

**Going back to the image before link cards** (database version 33). Do the same as below, under
webmentions, with `user_version = 33`. While the older image runs, no page is read for a card and none is
shown. After the next upgrade the cards and all switches are back, except the cards of members'
posts that were edited meanwhile; posts written or received meanwhile get none.

**Going back to the image before replies to web pages** (database version 32). Do the same as
below with `user_version = 32`. Published replies keep the address they answer and only lose
the card above them; the cards are back after the next upgrade. While the older image runs, do not
approve anyone whose waiting posts answer a web page: the older image does not show that they do,
and would publish them without the address. If unsure, approve nobody until you have upgraded again.

**Going back to the image before "one site, one post"** (database version 31). Do the same as
below with `user_version = 31`. No post is lost. Entries that arrive while the older image runs
are joined by its rule, and an entry whose link another one already has can show twice.

**Going back to the image before webmentions** (database version 30). The older image does
not start on a version 31 database. Webmentions only added tables, so set the number back
first, with the newer image still running, and then update the app to the older image:

```bash
cloudron exec --app <app> -- node -e "require('/app/code/node_modules/better-sqlite3')('/app/data/textcaster.db').pragma('user_version = 30')"
```

Do not restart the newer image in between: it would set the number to 31 again. The tables
stay and are used again after the next upgrade. While the older image runs, no responses are
shown or received. If another site removes an answer in that time, RSC does not hear of it, and
the answer is shown again after the upgrade. Hide it by hand. All this also applies when you go
further back.

**Going back to the image before mentions** (database version 29). Do the same as below with
`user_version = 29`. Mentions and what was seen are kept; names written meanwhile stay plain
text, and mentions arriving meanwhile do not appear under *for you* later.

**Going back to the image before profiles** (database version 28). The older image does
not start on a newer database. Profiles, mentions and webmentions only added tables, so set the number back
first, with the newer image still running, and then update the app to the older image:

```bash
cloudron exec --app <app> -- node -e "require('/app/code/node_modules/better-sqlite3')('/app/data/textcaster.db').pragma('user_version = 28')"
```

Do not restart the newer image in between: it would set the number forward again. Profiles
are kept and come back with the newer image. While the older image runs, handles kept for
their former owner can be taken.

**Before deploying migration 11** (per-user feeds): verify no duplicate remote
`feed_url` exists, or the `UNIQUE(feed_url)` index build will fail. On each
instance, run:

```sql
SELECT feed_url, count(*) FROM users WHERE kind='remote' GROUP BY feed_url HAVING count(*)>1
```

This must be empty. If duplicates exist, merge/delete them before upgrading.

## Feature notes

- Posts carry an optional title: remote feed items keep the title from
  their feed; posts composed locally are untitled.
- Handles are lowercased and restricted to `[a-z0-9-]{1,64}`.
- Remote feeds accept RSS 2.0, Atom, or JSON Feed — whichever the URL
  serves.
- A newly added remote user's first poll backfills its existing feed items
  silently (no flood into the live timeline). From the second poll onward,
  new items appear live, the same as local posts.
- Feeds no longer poll on a fixed `RSC_POLL_SECONDS` cadence for every
  source. The scheduler self-paces: it targets cycling the whole catalog
  once every `RSC_INGEST_CYCLE_MINUTES` (default 30), so per-feed cadence
  scales with catalog size — at a handful of feeds it's close to
  `RSC_POLL_SECONDS`; at hundreds, an individual feed may go 20-30 minutes
  between polls. A feed added just now still gets polled on the very next
  tick regardless of catalog size or cycle position — never-polled sources
  are always the most overdue and go to the front of the line.
- Local composes are **Markdown** (GFM — bare URLs autolink). With
  JavaScript on, the composer is a Markdown editor with live preview
  (Carta); without it, the same plain textarea as always — posts are
  identical either way. Single newlines are line breaks, like a chat or
  microblog, not classic Markdown. `:shortcode:` emoji work (e.g. `:tada:`
  → 🎉); type `:` in the editor for autocomplete. Fenced code blocks with a
  language tag are syntax-highlighted; without a tag they render plain.
  Typing literal HTML (e.g. `<div>x</div>`) is not supported — the tag
  vanishes and the text remains; this is deliberate. Type `/` in the editor
  for the slash command menu. Feeds emit the
  Textcasting dual contract: `<source:markdown>` carries your source
  verbatim, `<description>`/`content_html` the rendered (and sanitized)
  HTML, so readers that don't know `source:markdown` still see rich posts.
- Incoming `source:markdown` is preferred for display, per the Textcasting
  contract. Post bodies render a safe HTML subset — paragraphs, links,
  emphasis, quotes, headings, code, lists, lazy images — everything else is
  stripped at render time, server-side. Feeds always re-emit remote
  content untouched (pass-through); only display is sanitized.
- Post edits are tracked in the `post_revisions` table + `edited_at` column (migration 9). Local posts can be edited by their author; all revisions are retained and queryable via `GET /posts/<id>/revisions`.
- Instance-wide settings live in the `instance_settings` table (migration 11), keyed by name. Admin-only `GET/PATCH /admin/settings` exposes configurable knobs (e.g., `max_subs_per_user` for the per-user subscription cap).

## Following & lenses

A local user can follow remote feeds and other local users. The web app offers
two lens views of the timeline:

- `GET /u/<handle>` — author lens: timeline filtered to posts by `<handle>`
  only.
- `GET /u/<handle>/following` — followed lens: followed users' posts, with
  forms to manage follows (follow/unfollow), export following as OPML (`GET
  /users/:handle/following.opml`), and import follows from OPML.

**Self-serve subscriptions** (`POST /me/subscriptions`): registered sessions
only. Subscribe by feed URL (`{ url, type }`, where `type` is `"person"` or
`"webfeed"`); creates a follow edge. The endpoint is SSRF-guarded and enforces
a per-user cap (configurable via `GET/PATCH /admin/settings`, key
`max_subs_per_user`, default 500). Exceeding the cap returns `429`.
The cap is editable in the web UI at `/admin/settings`.

**Feed type taxonomy**: remote feeds carry a `feed_type` field (`"person"`,
`"webfeed"`, or `"instance"`). `"person"` and `"webfeed"` are self-serve
(created via `POST /me/subscriptions` or OPML import); `"instance"` is
governed — created via `POST /admin/sources` (admin session) or
`POST /ops/sources/federation` (ops token). On migration 11, existing rows
were classified as `"instance"` if their ingested items carried
`source:markdown` (Textcasting peer signal), else `"webfeed"`.

**Cleanup on orphaned feeds**: unfollowing the last follower of a self-serve
(`"person"` or `"webfeed"`) feed cascades deletion (polling stops); `"instance"`
feeds are never auto-cleaned, even if unused.

**Polling note:** Following an OPML import, feeds are picked up by the next
poller cycle — no synchronous fetch on import.

### API: query parameters and OPML routes

The timeline query supports two mutually exclusive lens filters:

| Query param | Meaning |
|---|---|
| `author=<handle>` | Posts by author `<handle>` (404 if unknown). |
| `followed_by=<handle>` | Posts by users followed by `<handle>` (404 if unknown). Requests both on the same query return `400`. |

Example:
```bash
curl http://localhost:8787/timeline?author=alice
curl http://localhost:8787/timeline?followed_by=alice
```

**Pagination — `?before=` and `?limit=`.** The timeline pages backwards through
time with an opaque cursor. Every `GET /timeline` response carries a
`nextCursor`; pass it back as `?before=` to get the next page. (Don't confuse it
with the sibling `journalCursor` in the same envelope — that one is the SSE
replay position, documented under "Feature notes".)

| Query param | Meaning |
|---|---|
| `before=<cursor>` | Opaque cursor from the previous response's `nextCursor`. Malformed input is a hard `400 {"error":"invalid cursor"}`. |
| `limit=<n>` | Page size, **clamped to 1..100**; default 50. Unlike `before`, a non-integer `limit` is *not* an error — it silently falls back to the default. |

```bash
# page 1, then follow the cursor
curl 'http://localhost:8787/timeline?limit=2'
curl 'http://localhost:8787/timeline?limit=2&before=WzEsIjIwMjYtMDgtMDZUMTk6...'
```

The same `?before=`/`?limit=` pair paginates the `GET /me/*` personal-timeline
routes — one shared decoder (`core/src/api/logical-routes/shared.ts`) serves
both. Note that the **admin** listings use a *different* codec and parameter
name (`?cursor=`, `pageArgs` in `core/src/api/app.ts`), and that one *does*
`400` on a non-integer `limit`.

OPML routes (import requires a registered session; export is public):

| Method | Route | Notes |
|---|---|---|
| `GET` | `/users/<handle>/following.opml` | Export followed feeds as OPML. Public (no auth). |
| `POST` | `/me/follows/opml` | Import OPML. Registered session required (403 for anonymous — each imported feed is a new one). Core accepts up to 1 MB, flattens nested outlines, skips duplicates and non-`http(s)` feed URLs. |

**Web import upload size:** the browser import form POSTs through the
SvelteKit server, whose body limit (`BODY_SIZE_LIMIT`) is `11M` on Docker and
Cloudron and `512K` where it is not set.

## Replies & conversations

Every post in the timeline links to its own `/post/<id>` page, labeled
"View conversation" when the post is itself a reply or a thread descendant
(`inReplyToPostId` or `threadRootId` set) and "Reply" otherwise — including
for a thread root that already has replies, since the timeline view never
fetches reply counts per post. That page is a plain HTML form — replying
needs no JS. An ingested reply whose ref never resolved to a local post
shows "in reply to ↗" pointing at the raw ref instead, when the ref itself
is an http(s) URL — a locally-composed reply's target is always a known
local post at compose time, so it never falls into this case.

Replies federate over the same plain feeds as everything else:

- Outgoing: a reply's feed item carries both `<source:inReplyTo>`
  (Textcasting) and `<thr:in-reply-to>` (RFC 4685) — dual-emit, no reader
  left behind.
- Incoming: ingest reads `source:`/`thr:` from RSS and Atom feeds (Atom
  exposes `thr:` only), and `u-in-reply-to` from IndieWeb `h-entry`
  microformats — a reply resolves to its parent by matching the parent's
  `url` (or, failing that, its `guid`) across instances.

Every post with at least one reply advertises the conversation in its own
feed item as `<source:comments count="N" feedUrl="…"/>`, pointing at:

| Method | Route | Notes |
|---|---|---|
| `GET` | `/post/<id>/comments.xml` | RSS feed of direct replies to `<id>` — the Winer-native "threadwalker" pull side. Always serves regardless of `RSC_PUBLIC_URL`; only the `<source:comments>` advertisement pointing at it requires `RSC_PUBLIC_URL` and is omitted without it. |
| `GET` | `/post/<id>/thread` | The whole conversation (root + all descendants) as JSON. `404` if unknown, `410` for a deleted post, with the conversation around it if there is one. |
| `PATCH` | `/posts/<id>` | Edit your own local post (session auth required, owner + source=`local` gate). No-op on unchanged content; records edit with prior version retained. |
| `GET` | `/posts/<id>/revisions` | Edit history for `<id>`; returns `{ post, revisions }` (prior versions oldest→newest, then the current post). Public; 404 if unknown. |

## Legacy data conversion

The source-governance model (formerly gated behind `RSC_SOURCE_MODEL_V2`) is
now the only model — the flag was removed once all live instances were
converted and soaked (see the environment table above: the variable no longer
exists). A **fresh** instance has nothing to convert. An **existing pre-v2
database** is converted automatically, exactly once, in the same pre-listen
transaction that used to be the manual flag-flip cutover: preflight, then the
conversion, before core starts accepting traffic — no flag, no manual step
beyond upgrading the image.

**There is still no downgrade path.** No reverse migration, no
re-materialization of the legacy shape from converted state. If an instance
still carries pre-v2 data, take a backup (a Cloudron app backup, or a copy of
the SQLite file) before upgrading it — that backup is the only way back if the
automatic conversion surfaces a problem. An aborted conversion (preflight
failure, crash before commit) leaves the old schema and data intact by
construction and simply retries on the next boot; a completed conversion is
final, and moderation tools (re-review, hide, delete) are how post-conversion
problems get fixed forward from there.

To check a live database for conversion problems **before** upgrading it,
run the read-only preflight check against it (see `core/src/migration/preflight-cli.ts`
and `npm run preflight -w core`); it prints one line per finding (unnormalizable
or colliding feed URLs, manifest problems, handle-reservation collisions) and
exits non-zero until the data is clean.

### `RSC_MIGRATION_MANIFEST` and the manifest schema

Optional. Without it, every pre-v2 `feed_type = 'instance'` row converts to the
safe default — `aggregate`, **quarantined**, federation `pending` — and an
administrator reviews it afterwards through the ordinary quarantine queue.
Person and webfeed rows never need a manifest.

The manifest pre-approves instance rows, keyed by **exact legacy source id plus
exact legacy feed URL** (the value in `users.feed_url`, not its normalized
form). Anything unknown, duplicated, mismatched or malformed aborts preflight:

```json
{
  "schemaVersion": 1,
  "entries": [
    {
      "sourceId": "u_7f3c…",
      "feedUrl": "https://peer.example.com/feed.xml",
      "attributionMode": "aggregate",
      "note": "reviewed peer, operator approved 2026-07-24"
    }
  ]
}
```

| Field | Notes |
|---|---|
| `schemaVersion` | Must be `1`. Any other value aborts. |
| `entries[].sourceId` | Exact `users.id` of a legacy **remote** row with `feed_type = 'instance'`. |
| `entries[].feedUrl` | Exact `users.feed_url` of that same row. A mismatch aborts. |
| `entries[].attributionMode` | `single_publisher` or `aggregate`. |
| `entries[].note` | **Required** — a missing or non-string `note` aborts preflight. Free text, stored as the source's provenance note. |

Approved entries convert to `allowed` + federation `approved`; every unlisted
instance row still takes the quarantined default.

## Deployment note

The `/stream` route proxies core's SSE endpoint and needs a streaming-capable
host. The web app is already configured with `@sveltejs/adapter-node`
(`web/vite.config.ts`), which holds the long-lived SSE response open — the
Docker prod image (`make prod-up`) runs exactly this. Serverless/static hosts
that buffer or time out responses won't sustain the live stream; a plain Node
host or the bundled Docker stack will.

Serve production traffic over **HTTP/2** (any modern reverse proxy with TLS —
Caddy in the prod stack does this): over HTTP/1.1, browsers allow only 6
concurrent connections per origin and every open timeline tab holds one SSE
stream. The web app releases a hidden tab's stream and replays missed posts
when the tab returns, so tab count isn't fatal — but HTTP/2 removes the
ceiling entirely.

## Manual verification

### Two-tab live test

1. Open `http://localhost:5173` in two browser tabs.
2. In tab A, submit the compose form (handle + content).
3. Tab B's timeline updates with the new post immediately, with no reload —
   proof that the SSE proxy delivers live posts across sessions.

### JS-disabled test

1. Disable JavaScript in the browser (or use `curl`/a text browser).
2. Load `http://localhost:5173`.
3. The timeline, composer, and "add remote user" form all render and work:
   the compose and add-remote forms are plain HTML `<form>` posts handled by
   SvelteKit form actions, and the timeline itself is server-rendered. Only
   the live (no-reload) update is JS-only; everything else works without it.

## curl cheat sheet

Health check:

```bash
curl http://localhost:8787/health
```

Read the timeline (no auth required):

```bash
curl http://localhost:8787/timeline
```

Tail the public firehose — every local post/reply as an SSE stream, public,
anonymous, no key: `GET /api/v1/firehose/stream` via web, or
`GET /firehose/stream` directly on core in dev. Capped per source IP
(default 5 concurrent connections; 429 past the cap). Resume with
`Last-Event-ID` or `?last=` from a prior frame's `id`; a missing cursor is
the normal first-connection case and just starts tailing live (no reset):

```bash
curl -N http://localhost:8787/firehose/stream
```

Posting requires a session — without one, `POST /posts` 401s:

```bash
curl -i -X POST http://localhost:8787/posts \
  -H "Content-Type: application/json" \
  -d '{"content":"hello, rsc"}'
```

Mint an anonymous session (the same one a fresh browser visitor gets on
their first action) — note the `Origin` header, required or better-auth
403s — and save the cookie:

```bash
curl -i -X POST http://localhost:8787/api/auth/sign-in/anonymous \
  -H "Origin: http://localhost:5173" \
  -H "Content-Type: application/json" -d '{}' \
  -c cookies.txt
```

Post under that session, then read the identity it minted:

```bash
curl -X POST http://localhost:8787/posts \
  -b cookies.txt -H "Content-Type: application/json" \
  -d '{"content":"hello, rsc"}'
# → 202 {"held":true}

curl http://localhost:8787/me -b cookies.txt
```

Subscribe to a remote feed, self-serve — anonymous sessions are 403'd, since
each feed is a standing polling cost, so this needs a **registered** session
(the anonymous session minted above is not enough):

```bash
curl -i -X POST http://localhost:8787/me/subscriptions \
  -b cookies.txt -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/feed.xml","commandId":"'"$(uuidgen)"'"}'
# → 403 (anonymous session)
```

A **governed** ("instance") feed is added by an admin session
(`POST /admin/sources`) or the ops bearer token (`POST /ops/sources/federation`)
— the same handler underneath, only the audited actor differs. `commandId`
travels in the body and makes the call idempotent; replaying the same id with
a different URL or mode is a 409. Neither route is part of the public Caddy
exposure set — both are called internally:

```bash
curl -i -X POST http://localhost:8787/ops/sources/federation \
  -H "Authorization: Bearer $RSC_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/feed.xml","attributionMode":"aggregate",
       "category":"operator_policy","note":"configured peer",
       "commandId":"'"$(uuidgen)"'"}'
# → 201
```
