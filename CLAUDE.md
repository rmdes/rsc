# RSC — project conventions

A feeds-native social timeline: local posts and remote feed items are equal
citizens; posts/replies/conversations travel as RSS. Full picture in
`README.md`; founding design in `docs/superpowers/specs/2026-07-15-textcaster-design.md`.

## Establishing facts about this code

This file holds **conventions and invariants**, never point-in-time findings —
a bug recorded here becomes a lie the moment it is fixed. Dated observations
about current behaviour go in `docs/superpowers/reviews/`.

**A claim about what the code does needs a `file:line` you opened in the current
session.** Not a memory, not a subagent's report, not a spec's own description
of the code. Line numbers drift, so re-open before relying on one.

**Traps this repo sets** — each has cost a session:

- **Subsystems are often derivations, not tables.** Membership is a URL-prefix
  range query (`core/src/logical/membership.ts` —
  `instancePrefix`/`prefixUpperBound`/`approvedInstanceFor`), so
  `grep 'CREATE TABLE .*member'` finds nothing and "there is no membership" is
  the wrong conclusion. Search for the **behaviour**, not a table name.
- **A function a design proposes is not existing behaviour.** Never write "the
  code already handles X" about something you are about to build.
- **A route existing is not a route being used.** Check callers in `web/` and
  `mcp/` before "fixing" one.
- **The same concept can have two implementations that disagree.** Finding one
  predicate does not mean you found the one that runs on your path — verify
  which is reached from the surface you care about.

## Architecture

Four npm workspaces in one repo:

- **`core/`** — headless Hono/Node service, SQLite (better-sqlite3 + Kysely),
  `better-auth` for identity. Owns feeds, federation (WebSub/rssCloud),
  ingest/threading, the timeline API. **Never browser-facing.** Runs on Node
  24+ **native type stripping** — no build step, and therefore **no TypeScript
  parameter properties** in `core/src` (constructors assign fields plainly).
- **`web/`** — SvelteKit (Svelte 5 runes, `adapter-node`). The whole UI and
  the only thing browsers talk to; proxies auth + the SSE stream to core
  server-side via `CORE_API_URL`.
- **`render/`** — the XSS gate (`@rsc/render`) and the text rules a page's
  preview tags (web) and its drawn card (core) share (`src/card-text.ts`,
  `src/plaintext.ts`, which also runs in the browser), and what an attachment is
  (`src/enclosure.ts`). Source only: `src/`
  plus a `package.json`; no build, no tsconfig, no test runner of its own.
  core and web import it by deep path (`@rsc/render/src/render.ts`) without
  declaring it — it resolves through the npm-workspace link, exactly like
  `@rsc/mcp`. Its tests run in core's suite (`core/test/render.test.ts`) and
  core's `tsc` type-checks it.
- **`mcp/`** — a Model Context Protocol server, a thin stdio client over
  core's `/api/v1`: read a timeline/thread, post/reply. Same native-type-
  stripping, no-build-step convention as `core/`. Not deployed — run from
  source via `claude mcp add`, see README.

Load-bearing invariants — don't break these without understanding why:

- **The sanitizer is the XSS gate, and there is exactly one.** It lives in
  `render/src/render.ts` (`@rsc/render`); core (`domain/feed.ts`) and web
  (`lib/server/render.ts`) both import it — there is no second copy, and
  `SANITIZE_CONFIG` is unexported, so change it only there. Its two entry
  points are deliberately NOT equivalent: `renderMarkdown()` parses as
  markdown, so a raw-HTML block dies at the parser before the sanitizer runs;
  `sanitize()` cleans untrusted HTML directly, so benign text survives.
  `{@html}` appears in exactly one web component (`PostBody.svelte`). The
  DOMPurify preview in `MarkdownComposer.svelte` is cosmetic, not a gate.
  **web keeps declaring the gate's runtime dependencies on purpose:**
  adapter-node externalizes only web's `dependencies`, so removing them from
  `web/package.json` would inline the sanitizer into the production bundle.
- **`/api/auth/*` is served by web, never core directly.** Emailed
  verify/magic-link clicks are native GETs with no `Origin`; better-auth 403s
  those, so `web/src/routes/api/auth/[...path]/+server.ts` injects `Origin`
  and relays cookies. Keep it.
- **Both catch-all proxies match the RESOLVED upstream path, never the raw
  `params.path`.** SvelteKit hands rest params percent-decoded, so `..%2f` is a
  real `../` that a string match misses and `fetch` then normalizes away —
  checking the segment instead of the path actually sent turned the auth proxy
  into a general-purpose core proxy (fixed 2026-08-04). Build the URL from an
  **absolute** string (never `new URL(params.path, base)` — that permits
  `//evil.host`), match on `target.pathname`, and keep the auth proxy confined
  to `/api/auth/`.
- **Core says whether a post is from a person or a feed** (`core/src/logical/person-of.ts`); web never guesses.
  A feed that names several authors is a feed, whoever has proven the site.
- **The whole post is in the page in every view, with the same microformats** (`web/src/lib/PostFrame.svelte`):
  other sites read our timelines, and a first visitor gets a list.
- **Pages from strangers are parsed only in the page thread.** `mf2` blocks for seconds on
  a hostile page, so nothing outside that thread may load it; use
  `core/src/domain/read-page.ts`.
- **Profile text is plain text.** Strangers write bio, job title, pronouns, place and
  links. Never pass them to `{@html}` or the markdown renderer. Admins see the links as text.
- **A retired handle stays with its account**, also after a rename or deletion: links, feeds and
  perhaps a website's `rel="me"` still use it, and the next owner would inherit them. Its addresses
  forward (`movedTo` in `people-sqlite.ts`): `/users/:old/*` in core, `/u/:old` in web.
- **Names are linked once, when a post is saved** (`linkNames` in `core/src/logical/mentions.ts`,
  called by `createLocalPost` and `editLocalPost`). The stored text is the authority; nothing
  resolves `@name` on reading. A failure there never costs the post.
- **One site, one post.** Two entries of ONE feed are never the same post, whatever they link to (all
  episodes of a podcast can have one link). Entries of two feeds are the same post only if both
  feeds are `/users/…` feeds of the same site and the entries have the same guid, or the same link where
  a guid is missing (`core/src/domain/same-page.ts`, `hasOtherEntry` in `reconcile.ts`).
  Every other entry is a post of its own, also one about a post written here. Do not add rules
  for whose copy wins between sites: no other site's copy gets into a post. What an address
  answered from another site is not the first site's (`answersItself`, `away` in `acquisition.ts`).
- **A picture in a post is drawn anew before it is stored** (`fitPicture` in `core/src/cards/draw.ts`):
  no byte a member sent is ever served. It belongs to one post, goes with it (`post_pictures`), and is
  public only while that post is. Pictures show in their own colours, never through a filter.
- **Opening an address never posts.** Anybody can link to `/share` and `/new?shared=1`: they fill in New, and a person presses the button. `/share` sets a cookie only for a real page
  load. What was shared has a draft of its own (`shareKey` in `share.ts`). What a phone shares is a POST that the service worker takes (`service-worker/take.ts`): photos become a draft, and New opens it by its id, unless
  it waits to be sent.
- **The service worker asks the server first, always** (`web/src/service-worker/`), and nothing of its stores may hold up an answer. It keeps whole pages, only those in `rules.ts`, for ONE member: `x-rsc-page`
  (`hooks.server.ts`) says whose a page is, another one deletes them all, and `down` (core did not answer) is never kept and no change of member. So a load that cannot load sets `locals.down`. It fetches pages quietly
  by itself: a GET must never count as seen or read.
- **With JavaScript every post goes out as a draft, by `POST /drafts`** (`web/src/lib/drafts.ts`, `outbox.ts`), from a page or the worker; the forms' own actions are for who has none. A draft is open in one place, goes only
  to the account it was written in, and a network that somebody unticked is never ticked again.
- **A post's number** (`once`, `core/src/logical/once.ts`) is written with the post in one transaction: in `createLocalPost`, in `hold`, and where `createAct` adds words. A known number is answered before anything is checked.
- **The installed app's `id`, `start_url` and `scope` are `/`, for good:** phones know it by them. While core is down the manifest and the icon answer 503; the defaults would be taken for
  the site's new name and icon.
- **Channels belong to what one member follows, never to a feed** (`core/src/logical/channels.ts`): everything followed is in at least one, People is derived and has no rows, and what stands only in the first channel has none. What is read (`logical/unread.ts`)
  is kept for each post and member. Nothing counts as read by a GET: pages are loaded ahead and kept offline, so only a POST after somebody opened or played a post says it (`web/src/lib/read.svelte.ts`). Both are told to nobody else,
  except a channel its owner shows on the profile, and its OPML feed for whoever has the address (`channel_opml`): neither ever holds more than `publicFollowing`, never a tag, and never the name of another channel.
- **A page's load never returns a name that the layout's load has** (`copies` twice broke whole pages: the New window on every page reads it; `routes/layout-keys.test.ts`).
- **An address is read before it is saved** (`core/src/domain/check-feed.ts`, inside `subscribeByUrl`),
  and every address RSC does not take (private, unknown, blocked, deleted, connected) gets one answer,
  `unavailable`, without a request. Core sends codes, never `diagnostic` text; the sentences are in
  `web/src/lib/feed-reasons.ts`.
- **The plain `permalink` key means the post of the link's own site** (`claimAddress` in
  `reconcile.ts`). Replies from other sites, mentions and webmentions look posts up by it.
- **Reading `/for-you` changes nothing.** SvelteKit loads pages when somebody points at a
  link, so only its `POST` marks as seen. What somebody wrote is one query (`WRITTEN` in `core/src/logical/projector.ts`), read by the page, the number and the apps alike. Likes, reposts, bookmarks and answers to events
  without words are lines of the page only (`acts-for-you.ts`): they never count, and no app gets them. Nothing stands there twice, whatever ways it came (`CAME_BEFORE`, `TOLD_AT` in `seen-by-feed.ts`), and nothing of one's own.
- **What waits for approval stands on top of For you** and counts in its number, for websites and networks alike; the rules are under Settings > Moderation. In core the two moderations stay separate: neither allows or blocks anything in the other. Nothing of a sender is loaded before they are approved.
- **Preview tags have one writer, cards one drawing file.**
  `web/src/lib/MetaTags.svelte` writes every `og:`/`twitter:`/`description`/
  `canonical` tag from the `meta` a page's `load` returns (Svelte keeps both
  copies if a page writes its own). `core/src/cards/draw.ts` is the only runtime
  import of Takumi, which must keep `emoji: false` and get images as bytes, or it
  fetches from the network. A photo reaches it only through `cards/photo.ts`:
  strangers choose the address.
- **A post page has one main `h-entry` (`h-event` for an event): the post that was asked for.** Posts and responses
  below it are its `u-comment h-cite`; what stands above or beside it carries no
  microformats, or another site would read the wrong post. The home page is one `h-feed`. A member's page is an `h-card` with their `h-feed` beside it, not around it: a site that logs somebody in looks for a person there.
  `replyAddress` (core) is the only source of `u-in-reply-to` and of the address a webmention
  is sent to: the receiver looks for exactly the one it was sent.
- **Whom a post answers has one source** (`core/src/logical/answered.ts`, drawn by `web/src/lib/Answered.svelte`): lists, For you, both moderation lists and the page of a
  reply. Not for every post of a conversation: there the order says it. It reads posts by `gist`, never by `projectItem`, which counts all replies. A page in that order must hold all it shows as answered, so the thread answers
  for the whole conversation, not only from the opened post down.
- **Our feeds say whose post is answered** (`feedUrl` and `feedTitle` of `source:inReplyTo`, `withParentFeeds` in `domain/feed.ts`; feedsmith knows neither), and a text in
  them begins right after its tag: Dave's threadwalker shows only the first line.
- **A page card's words come only from what core read; the browser sends its id**
  (`core/src/domain/page-lookup.ts`). Its reader, `page-card.ts`, runs in the page thread.
- **A link card is what the page says of itself (OpenGraph), nothing more**
  (`core/src/link-cards/`): no filters for "bad" cards, no copy of the picture (the browser loads it
  from its site, as pictures in posts). It writes no journal entry, and nothing is read for what a
  visitor cannot see.
- **A link keeps its #** in what people see and in our feeds; only comparisons leave it out
  (`normalizePermalink`). Where the guid itself has the #, as on scripting.com with one page a day and a #
  for each note, it names the post (`partOfPage`).
- **A website logs in to an account that added it, and never creates one**
  (`core/src/website-login-plugin.ts`; the protocol is in `domain/website-login.ts`). The address
  counts only if its own page names the server that vouched for it, and only the browser that
  started may finish (the signed `website_state` cookie). A `rel="me"` mark is an offer, not a login.
- **A like, repost, bookmark or quote is a post** (`item_acts` says what it does and with which address), never a tick. Its
  address is found by core from the id of the post; the browser sends the id of the post or of the card core made of a page, and an address only where the page could not be read. Without words it stands only in Following, on its
  author's page and in their feed (a repost everywhere).
- **A hashtag in the text is the tag** (`render/src/hashtags.ts` has the one rule, also for the copies). `item_tags` is only an index of it, made when a post is saved (`core/src/logical/tags.ts`), plus what a feed sends apart from its text: that never enters the
  fingerprint, or a later tag would make a post look edited. Links are made when a page is shown, never in what our feeds send. Which tags somebody follows is told to nobody else: their posts are in a personal timeline only for its owner.
- **An event's time is kept as it was written** (`core/src/domain/event.ts`): the clock at the place, with its zone only if one was given; never turned into UTC. It is known from a followed list of `h-event`s or from the post's own page. An RSVP is an act
  (`item_acts` with `item_answers`): one for each member and event, public like a like.
- **An event made here is a post with a title and a row in `post_events`.** On its own page the post is an `h-event` and no `h-entry`, in lists both: XRay, which many sites use, sees no event where there is an entry. In our feed its date and place stand in the HTML as an `h-event` (`core/src/logical/event-text.ts`), which another RSC reads when it shows the post; `source:markdown` has them too, for
  older sites. Cancelling is for good. Who goes (`core/src/logical/going.ts`) joins two answers to one person only by the address of the answer, a proven front page, or an author's address or name on the answer's own site: any page can claim any author.
- **The numbers at the buttons add up what the separate moderations let through** (posts, webmentions, other networks), each like once by its
  own address. They are counted when asked and tell nothing of what is hidden; how many bookmarked stands at no button, but who did stands below the post and in its author's For you.
  The rows with people below a post come from the same gathering (`gather` in `core/src/logical/numbers.ts`), or they would say another number.
- **What a bridge sends of Mastodon or Bluesky and RSC reads there itself stands once:** what RSC read wins (`core/src/webmentions/bridged.ts`, `ALSO_THERE` in `seen-by-feed.ts`), known by the id in the bridge's address, a like or share also by the address of the person's profile, never by text or name.
- **Pictures of people elsewhere are addresses, never copies:** https only, and a page shows them only of what is already shown, or whoever waits for approval would learn who looked.
- **Webmention moderation is separate from feed governance and from bans**
  (`core/src/webmentions/`): neither allows or blocks anything in the other. The only
  exception: a post that came by feed from the page's own site keeps its webmention away while
  it is visible, its source allowed, or while it has `hidden_at` (`SEEN_BY_FEED` in `store.ts`);
  another site's copy never does. Nothing received by webmention enters a timeline, a feed of posts, the
  firehose or the reply count of a post (`directReplyCount`). The one feed it is in is the comments feed of the post it answers, see the next point.
- **The site of a post tells its whole conversation, and only connected sites ask** (`core/src/conversations/`): `comments.xml` also carries the shown answers from websites, Mastodon
  and Bluesky (`told.ts`), marked with `rsc:` elements that only RSC reads, and a change of them is pushed like a post (`teller.ts`). Another RSC asks only when `rsc:version` in a feed of that site has changed, and again after a day, then less and less, never when somebody opens a
  page, and never at an address the feed gives. What it learns stands in `conversation_answers` and only in the conversation: never read those tables for a timeline, a feed, a number or
  For you. `farBelow` is the only place that decides what may be seen of it: not what stands in the same conversation here already (by address; the same page elsewhere on this site does not count), nor whom an admin blocked in any of the three moderations. A site says only of its own posts what they answer.
- **Nothing on the server can open a member's Mastodon, Bluesky or website keys** (`core/src/networks/`). What opens
  them is only on the member's devices, which share one random key: each has it sealed with its own cookie `rsc.unlock` (`devices.ts`), which web hands to core as `x-rsc-unlock` on the calls
  that need it and on no others (`web/src/lib/server/unlock.ts`; `cookieHeader` and `handleFetch` keep it out).
  What comes back to the copies is therefore read in public, without any key (`answers.ts`), and is a stranger's plain text.
  Its moderation is separate from webmentions, feeds and bans; what may be seen is decided in `networks/shown.ts` only.
  Never store or log the cookie, an opened key, or an error of the OAuth package, which holds the request with its key.
- **An app that posts for a member has a key of its own** (`core/src/apps/`), of which only a hash is stored, and becomes the same `Entry` as New (`submitPost`): no rule for posts of its own.
  If it may post on, it is one of the member's devices (`devices.ts`), sealed with that key. A site that only asks who somebody is (`scope=profile`) gets name and address, no key, and nothing is stored. Only a POST from `/apps/allow` allows either; the answer goes to its own site or to an address its own page
  names, and to nobody RSC could not check. What RSC would show to everybody although the author asked for something else (drafts, private posts) is refused, never ignored.
  An app that reads (`core/src/apps/microsub.ts`) sees and changes the member's own channels and read marks, the same rows as RSC's pages, and needs rights of its own: an app allowed to post reads nothing.
  Its HTML becomes markdown in `core/src/apps/markdown.ts`; an upload in its text becomes a picture of the post, or nobody could see it.
- **A post on its author's own site (Micropub, `core/src/networks/site.ts`) is known only by the address the site gave for it** (`own-site.ts`): that alone leaves its feed entry out where the post here
  stands, counts its like once and keeps webmentions single. The entry stays a post of its own in the database. Never a title, text or other link.
  That site also tells others by webmention, and RSC stays silent; but an RSVP only if its page there says the answer (`answerThere` in `webmentions/worker.ts`), as many themes leave it out.
- **Feeds/federation are the only core paths reachable DIRECTLY** (`Caddyfile`'s
  `@core` matcher / `cloudron/nginx.conf`: per-user feeds, comments feeds,
  following OPML, WebSub+rssCloud callbacks, `/hub`, `/webmention`, and for apps `/micropub`, `/microsub`, `/indieauth/*`, `/.well-known/oauth-authorization-server`). Everything else reaches
  core **only through web** — which is a real, internet-facing path, not
  "internal": `web/src/routes/api/v1/[...path]` forwards the whole key-authed
  surface (`/me/*`, `/admin-api/*`) and `web/src/routes/api/auth/[...path]`
  forwards auth. Do NOT read "core is internal" as "core is unreachable" and
  under-protect a core route on that basis; equally, the v1 proxy is by design,
  not a perimeter breach. Both proxies match the RESOLVED upstream path (below).

## Core building blocks — Hono + better-auth

These two carry the whole backend; lean on them for everything, and never
reach for a new dependency where they already solve it.

- **Hono is core's entire HTTP layer.** Any task in `core/` that touches
  routing, middleware, request/response, SSE, error handling, or route tests
  MUST invoke the project **`hono` skill** (`.claude/skills/hono/SKILL.md`)
  first — it encodes the house style (hand-rolled validators over
  `zValidator`, `c.json({error}, status)` over `HTTPException`, global
  `ContextVariableMap`, `app.request` tests, no RPC client). Follow it.
- **better-auth owns identity.** Before using any better-auth API, use the
  **`better-auth` MCP** (`search_docs` → `get_doc`) for the current shape —
  don't write it from memory (many bugs here came from an assumed API). Config
  lives in `core/src/auth.ts`; the web proxy (`/api/auth` invariant above) is
  load-bearing. Plugins ACTUALLY in use (`core/src/auth.ts`): `emailAndPassword`
  (hard verify), `magicLink`, `anonymous`, `multiSession` (max 4), `apiKey`
  (ONE call, an ARRAY of two configs — `user` and `admin`; a second `apiKey()`
  call would REPLACE the first, the plugin registry keys on a fixed id), and
  `openAPI` dev-only. Plus three hand-rolled `hooks.before` plugins:
  `reject-anon-api-key-create`, `reject-non-admin-admin-key`,
  `cap-mail-volume` — copy that shape for any new gate.
  Still backlog in `docs/superpowers/ideas.md` (NOT adopted): passkey,
  username, `@better-auth/mongo-adapter`.
  Dev-only: `RSC_AUTH_OPENAPI=on` mounts the better-auth OpenAPI
  reference at `/api/auth/reference`; it is **never public** — the flag
  defaults off in prod AND the web proxy hard-404s `/api/auth/reference` +
  `/api/auth/open-api/*` (both guards load-bearing; keep both).

## Working here

- **Dev runs in Docker:** `docker compose up` (core + web + Mailpit, live
  reload). This is the dev environment — not host `npm run dev`. Details in
  `README.md`. `docker/`, `compose.yaml`, `compose.prod.yaml`, `Caddyfile`.
- **Read the installed source before using an API** (Hono, better-auth,
  carta-md, feedsmith, Caddy) — or the `better-auth` MCP / context7 MCP for
  docs. Probe against the real version; never from memory. Many bugs here came
  from an assumed API shape or assumptions without first reading the code 
  and its existing patterns, always read the code first. 
- **Git:** shared checkout — a parallel session commits on `main` too, so
  **never `git add -A`**; stage explicit paths. End commit messages with "developed with the help of AI tools". remote is github.com/rmdes/rsc

## How work gets done here

Milestone flow: **brainstorm → spec → plan → subagent-driven execution.**
Specs (`superpowers:brainstorming`) and plans (`superpowers:writing-plans`)
land in `docs/superpowers/`; a **parallel Claude session reviews** specs and
plans, dropping findings into `docs/superpowers/reviews/` — fold them in as
numbered revs before proceeding. Execute with
`superpowers:subagent-driven-development` (fresh implementer per task, a
review after each, a whole-branch review on the most capable model at the
end). Bug fixes go through `superpowers:systematic-debugging` (root cause
before fix).

## Ponytail workflow

Ponytail mode (lazy/minimal, plugin `ponytail`) is auto-active every session;
the ladder (YAGNI → reuse → stdlib → native → one line → minimum) governs all
code written here. Use the sub-skills systematically:

- `/ponytail-review` — run on the diff after finishing any task that changed
  code, before committing.
- `/ponytail-debt` — run before planning a debt batch; it harvests every
  `ponytail:` shortcut comment into a ledger. Mark every deliberate
  simplification with a `ponytail:` comment so this stays accurate.
- `/ponytail-audit` — whole-repo over-engineering audit; run before large
  refactors or when the codebase feels heavy, not routinely.
- `/ponytail-gain`, `/ponytail-help` — informational, on demand.

Written reports from audit/debt/review runs follow the documentation layout
below: `docs/superpowers/reviews/YYYY-MM-DD-<topic>.md`.

## UI and design system

`design-system/rsc/MASTER.md` is the source of truth for all UI:
five palettes in light and dark, typography, spacing, the five views, component rules, and what must hold on
every page (no-JS first-class, live posts that move nothing, person or feed at a glance).

- Any task that touches UI — pages, components, styles, layout, colors,
  typography, accessibility — MUST invoke the `ui-ux-pro-max:ui-ux-pro-max`
  skill first, and MUST follow MASTER.md. Page-specific overrides go in
  `design-system/rsc/pages/<page>.md` and beat MASTER.md.
- When writing or reviewing SvelteKit/Svelte 5 code in `web/`, consult the
  relevant `svelte-skills` first — `svelte-runes` (state/derived/effect/
  props/bindable — the reactivity traps), `sveltekit-data-flow` (loads vs
  form actions, fail/redirect, serialization), `sveltekit-structure`
  (routing, layouts, SSR/hydration), `svelte-template-directives`
  (`{@html}`, `{@render}`, `{@attach}` over `use:`). They're pattern
  references, not a mandate to adopt every feature (we don't use remote
  functions or component libraries — YAGNI).
- No raw hex in components: every color comes from a `--color-*` variable
  defined in `web/src/app.css` (which mirrors MASTER.md). Change palette in
  both places or not at all.

## Documentation layout

`docs/guide/` is the documentation for people who install and run RSC. Keep it current with
the code, run its commands before changing them, and write no history in it.

All other generated markdown is the work log, under `docs/superpowers/`, by kind:

- `specs/` — design documents
- `plans/` — implementation plans
- `reviews/` — code-review findings, improvement suggestions, audits
- `documentation/` — operator/user docs (RUNNING.md, …)
- `ideas.md` — a single running backlog of vetted, not-yet-specced improvement
  ideas (name · mechanism · why-novel · grounding · tradeoff · status). Append
  new ones here; promote to a `specs/` doc when one is picked up.

Dated documents are named `YYYY-MM-DD-<topic>.md`. Don't create markdown at
the repo root or directly in `docs/` — `README.md` is the only exception.
Executed plans/specs are historical records: don't rewrite paths inside them
when files move; update live references (README, newer specs) instead.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
