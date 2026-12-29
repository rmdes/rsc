# Page Markup and Webmentions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Other sites can answer RSC posts and be answered from RSC by webmention, with moderation by the member whose post it is and by the admin.

**Architecture:** `core/src/webmentions/` holds a pure rule module, a page reader that runs in the existing page thread, one store, one background worker over one job table, and the routes. The post page gets shown responses beside the thread; they never enter the item tables, so no timeline or feed can contain them.

**Tech Stack:** Hono, better-sqlite3, microformats-parser, parse5 (declared by the profiles work), SvelteKit 3 / Svelte 5, vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-29-webmentions-design.md` (rev 3, approved). Read the whole spec before any task; where this plan is silent, the spec decides.

## Before Task 1

The profiles work is on `main` (`e68b0f7`), and this plan was checked against it on 2026-12-29. Merge `main` into `worktree-indieweb`, run `npm ci`, and confirm that both suites and both type checks pass. If migration 30 is taken by then, use the next free number everywhere.

What to reuse from it, not rebuild:

| | |
|---|---|
| `core/src/domain/fetch-page.ts` | `createPageFetcher`, `PageAnswer` |
| `core/src/domain/read-page.ts`, `page-worker.ts` | the one page queue; add jobs to its `job` switch |
| `core/src/domain/same-page.ts` | `pageKey`, `samePage` |
| `core/src/domain/profile.ts` | `UNSEEN`, the characters no name may hold |
| `createApp({ profiles })`, `makeTestApp({ profiles })` | the pattern for an optional dependency with test fakes: do the same with `webmentions` |
| `core/src/housekeeping.ts` | `onlyOne` for timers |
| `web/src/lib/Avatar.svelte` | the letter tile, when `author.avatar` is absent |
| `RelativeTime published`, `EditedMarker mf`, `PostBody mf`, `ReplyTree below` | their microformats switches |
| `web/src/lib/link.ts` | `isWeb`, `linkText` (host in ASCII) for every outside address shown |
| `thread.render.test.ts` | reads the post page with the real parser: extend it |

## Global Constraints

- Webmention moderation never reads or writes feed governance or email bans. One exception: a feed copy from the page's own site, or a verified one, keeps the webmention away while it is visible (its source allowed) or has `hidden_at`.
- Nothing received enters a timeline, feed, firehose, journal or reply count.
- A member's id always comes from the session. Every member query filters on `posts.author_id`.
- Off without `RSC_PUBLIC_URL`. The endpoint is `<publicUrl>/webmention`, a post is `<publicUrl>/post/<id>`.
- Addresses: `http(s)`, no credentials, at most 2,048 characters. Author name 100, content 20,000 characters.
- Arrival per client (an IPv4 address or an IPv6 /64) and hour: 120, and 60 for one site; 600 for an IPv6 /48, and 120 for one site; 600 for one site over all clients. A site's share is used only by targets that are posts here. No source on an IP address. Waiting to be read: 1,000, and 50 for one site. Waiting for approval: 10 per site and member, 200 per member, 30 days; what a feed also brought does not count.
- 1,000 rules per owner, hosts of at most 253 characters, 300 actions and rule changes per member and hour.
- Sending per hour: 100 per member, 60 per host, 600 in total. 20 addresses per post, the page answered included; 100 remembered.
- Retries after 15 minutes, 1, 4, 12 and 24 hours; then given up. Fetch: 10 seconds, at most four at a time.
- For counting, a host is its last two labels (`countingHost`). Every host goes through `siteOf` first (lower case, no trailing dot, no `www.`): sites, author keys, typed sites, and the check for our own host.
- A job is finished or retried only if its `next_attempt_at` is still the claimed one; every re-queue changes it. Otherwise news that arrives while the job runs is lost.
- `mf2` and parse5 on strangers' pages only in the page thread: **no module that the main thread loads may import `webmentions/read.ts` or `domain/hcard.ts`** other than for types (the reason `same-page.ts` is a file of its own). `{@html}` only in `PostBody.svelte`. Preview tags only in `MetaTags.svelte`. No raw hex in components.
- `core/src` runs by type stripping: no parameter properties, imports end in `.ts`.
- Test data is invented; no real person's page goes into the repository. Hosts end in `.test` or `.example`.
- Stage explicit paths. No attribution lines in commits. Do not push.
- Each task ends with `npm test -w core && npm run typecheck -w core` (and `npm test -w web && npm run check -w web` when web changed) passing, then its commit.

---

### Task 1: Rules and store

**Files:** Create `core/src/webmentions/rules.ts`, `core/src/webmentions/store.ts`. Modify `core/src/storage/sqlite.ts` (migration 31), `core/src/domain/bans.ts` (export `hostUnder`), `core/src/housekeeping.ts`. Test `core/test/webmention-rules.test.ts`, `core/test/webmention-store.test.ts`; update the pinned migration count in `logical-schema.test.ts`, `migrations.test.ts`, `people.test.ts` and `profiles-store.test.ts` (12 places, all `toBe(29)`).

**Interfaces — Produces:**

```ts
// bans.ts, used by banMatches after its Gmail step
export const hostUnder = (host: string, parent: string): boolean => host === parent || host.endsWith(`.${parent}`)

// rules.ts — no database, no network
export type Mode = 'accept' | 'hold' | 'off'
export type Kind = 'reply' | 'repost' | 'like' | 'bookmark' | 'mention'
export interface Rule { byAdmin: boolean; action: 'allow' | 'block'; covers: 'person' | 'site'; site: string; authorUrl: string } // authorUrl '' = a page without an author
export function decide(sender: { site: string; authorUrl: string }, mode: Mode, rules: Rule[]): 'drop' | 'waiting' | 'shown'
export function authorKey(url: string | null): string // '' for none; else pageKey(url) with the host as siteOf
export function countingHost(host: string): string // last two labels; an IP address whole
export function siteOf(address: string): string // host name, lower case, no trailing dot

// store.ts, class WebmentionStore (constructor takes the better-sqlite3 handle)
export interface ReadResponse { kind: Kind; page: string; site: string; authorName: string; authorUrl: string; content: string; publishedAt: string }
export interface StoredResponse extends ReadResponse { id: string; postId: string; source: string; state: 'waiting' | 'shown' | 'hidden'; decidedByAdmin: boolean; changedAt: string }
export interface Job { id: number; kind: 'read' | 'expand' | 'send'; postId: string; url: string; attempts: number; claim: string } // claim = next_attempt_at when claimed
export type Owner = string | null // a member's id, or null for the admin
siteOn(): boolean
modeFor(userId: string): Mode // 'off' when the site is off, else the member's row, else the site's setting
acceptingPost(postId: string): { ownerId: string; mode: Mode } | undefined // local, local_only = 0, visible author
hasResponse(postId: string, address: string): boolean // as source or as page
rulesFor(ownerId: string): Rule[] // the member's and the admin's
queueRead(input: { postId: string; source: string; now: string }): 'queued' | 'full'
dueJobs(now: string, limit: number, except: ReadonlySet<number>): Job[]
finishJob(job: Job): void // read, expand: deleted; send: 'done'
retryJob(job: Job, error: string, now: string): boolean // false after the last try: read deleted, send 'failed'
postpone(job: Job, until: string): void // no attempt used
apply(input: { postId: string; source: string; read: ReadResponse; now: string }): void
removed(input: { postId: string; source: string }): string | null // gone or no link; a page to read instead, if `source` only led to it
sweep(now: string): number
```

- [ ] **Step 1: Failing tests, rules.** A table with every rule kind against every mode. Named cases: approving a page without an author (`covers: 'person'`, `authorUrl: ''`) shows another authorless page of that site and leaves an authored one waiting; an allowed author on another site waits; a blocked person is dropped on any site; blocking a person with `authorUrl: ''` never matches; blocking `a.example` drops `x.a.example` but not `ba.example`; allowing `a.example` does not cover `x.a.example`; `siteOf('https://A.example./')` is `a.example`, so a trailing dot passes no block; `hold` keeps allowed senders waiting; a block beats an allow, whoever made either.
- [ ] **Step 2: Failing tests, store** (`makeTestApp` for people and posts). `apply`: new, by each decision; the same page from two sources is one row; changed text of an allowed sender stays shown, of another waits and clears `decidedByAdmin`; unchanged text changes nothing, `changedAt` included; hidden stays hidden with changed text; an update whose sender is now blocked becomes hidden; `removed` deletes a shown or waiting row and turns a hidden one into an empty hidden row; hidden, gone, back again: still hidden; **`removed` for an address that is only the `source` of a row changes nothing and returns the row's page**; two rows whose addresses lead to each other, both hidden and emptied, end in `null` and not in a circle. An admin-shown response that becomes hidden through a member's block is not `decidedByAdmin`. Jobs: a job re-queued while claimed survives `finishJob` and `retryJob`; `except` holds back running ones; the retry times. Limits: the 11th waiting from one site is dropped; the 201st for a member removes the oldest of the site with the most, subdomains counted together; `sweep` deletes waiting rows older than 30 days and no others. Mode `off`: a new pair stores nothing, an existing one with changed text waits. `queueRead`: the same pair replaces the job; the 51st of one site and the 1,001st are `'full'`, unless a retried job can make room. Deleting the post or the account removes responses; deleting the account removes its rules and mode. Migration 30 runs a second time on a filled database (`user_version` set back to 29) without an error or a lost row.
- [ ] **Step 3: Migration 31:**

```ts
  // Migration 31 (2026-12-29, spec webmentions). Apart from feed governance and bans.
  [
    `CREATE TABLE IF NOT EXISTS webmentions (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      page TEXT NOT NULL,
      site TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('reply', 'repost', 'like', 'bookmark', 'mention')),
      author_name TEXT NOT NULL,
      author_url TEXT NOT NULL,
      content TEXT NOT NULL,
      published_at TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'shown', 'hidden')),
      decided_by_admin INTEGER NOT NULL DEFAULT 0,
      UNIQUE (post_id, page)
    )`,
    `CREATE INDEX IF NOT EXISTS webmentions_state_idx ON webmentions(state, changed_at)`,
    `CREATE TABLE IF NOT EXISTS webmention_rules (
      id INTEGER PRIMARY KEY,
      owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK (action IN ('allow', 'block')),
      covers TEXT NOT NULL CHECK (covers IN ('person', 'site')),
      site TEXT NOT NULL,
      author_url TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    // One rule per subject and owner; a new one replaces the old. NULLs are distinct in
    // a UNIQUE constraint, and the admin's owner is NULL.
    `CREATE UNIQUE INDEX IF NOT EXISTS webmention_rules_idx ON webmention_rules(ifnull(owner_id, ''), covers, site, author_url)`,
    `CREATE TABLE IF NOT EXISTS webmention_jobs (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('read', 'expand', 'send')),
      post_id TEXT NOT NULL,
      url TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      error TEXT,
      UNIQUE (kind, post_id, url)
    )`,
    `CREATE INDEX IF NOT EXISTS webmention_jobs_due_idx ON webmention_jobs(state, next_attempt_at)`,
    `CREATE TABLE IF NOT EXISTS webmention_audit (
      id INTEGER PRIMARY KEY,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      about TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    // Tables, not columns on users and held_posts: ADD COLUMN fails when run a second time.
    `CREATE TABLE IF NOT EXISTS webmention_modes (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK (mode IN ('accept', 'hold', 'off'))
    )`,
    // A waiting post that answers a response. No foreign key to the response, like
    // in_reply_to_id: approval checks that it is still shown.
    `CREATE TABLE IF NOT EXISTS held_answers (
      held_post_id TEXT PRIMARY KEY REFERENCES held_posts(id) ON DELETE CASCADE,
      webmention_id TEXT NOT NULL
    )`,
  ],
```

  A `covers: 'site'` rule stores `author_url = ''`; a person block stores `site = ''`. Settings rows: `webmentions` (`on` by default, `off`) and `webmentions_default` (`accept` by default).

- [ ] **Step 4: Implement.** `decide`, whole:

```ts
export function decide(sender: { site: string; authorUrl: string }, mode: Mode, rules: Rule[]): 'drop' | 'waiting' | 'shown' {
  const { site, authorUrl } = sender
  const covers = (r: Rule): boolean => r.covers === 'site'
    ? (r.action === 'block' ? hostUnder(site, r.site) : site === r.site)
    : r.action === 'block' ? authorUrl !== '' && r.authorUrl === authorUrl : r.site === site && r.authorUrl === authorUrl
  if (rules.some((r) => r.action === 'block' && covers(r))) return 'drop'
  if (mode !== 'accept') return 'waiting'
  return rules.some((r) => r.action === 'allow' && covers(r)) ? 'shown' : 'waiting'
}
```

  `apply` is one immediate transaction: the row is found by `(post_id, page)` only; `source` stays the one that created it; rules and mode are read again inside. The upsert target of a rule is `ON CONFLICT (ifnull(owner_id, ''), covers, site, author_url)`. `sweep` also deletes the jobs of posts that no longer exist once none of them is pending; `sweepHousekeeping` calls it (Task 3 hands it the store in `server.ts`).

- [ ] **Step 5: Pass, commit** `feat(core): store webmentions and decide about them`.

---

### Task 2: Read a page

**Files:** Create `core/src/webmentions/read.ts`. Modify `core/src/domain/page-worker.ts`, `core/src/domain/read-page.ts` (two more jobs in the same queue). Test `core/test/webmention-read.test.ts`.

**Interfaces — Produces:**

```ts
// read.ts — page thread only
export function readResponse(html: string, page: string, post: string): Omit<ReadResponse, 'site'> | null // null: no link to the post; `post` is its plain address
export function readEndpoint(html: string, page: string): string | null
// read-page.ts
export function readPageResponse(html: string, url: string, post: string, opts?: { limitMs?: number }): Promise<Omit<ReadResponse, 'site'> | null>
export function readPageEndpoint(html: string, url: string, opts?: { limitMs?: number }): Promise<string | null>
```

`content` comes back as HTML; `page` is the address the page was read at, after redirects.

- [ ] **Step 1: Failing tests** on invented pages. `readResponse`: each kind by its property, as a string and as a nested `h-cite`; reply and like on one entry → reply; target only in the text → mention; page without an entry → mention with the host as name; one post inside an `h-feed`, also as WordPress writes it (`hfeed`, `hentry`) → read as itself; an entry nested deeper → not the page's entry; a second entry holding the link while the first does not → mention, attributed to nobody (`authorUrl: ''`); author as a string, as a nested card, missing; name cut at 100, content at 20,000 code points; `UNSEEN` characters taken out of the name; future and broken dates → `now`; `javascript:`, `data:`, credentials and over-long author addresses dropped; the entry's own `u-url` changes nothing. The link itself: compared after `new URL`, without query and fragment (host in capitals, `?x`, `#y` match; another post, another host, a longer path → null; `&amp;` in the attribute matches `&`; a relative link that resolves to the target matches); in a comment, in text, in a `<script>` or `<template>` → null; on `<img src>`, `<video src>`, `<link href>` → found. `readEndpoint`: first of `<link>` and `<a>` in document order; `rel` with several words and any letter case; empty `href` means the page itself; relative; query kept; in a comment → null. The two hostile pages of `read-page.test.ts` are given up at the limit for both jobs.
- [ ] **Step 2: Run, expect failure:** `npm test -w core -- webmention-read`
- [ ] **Step 3: Implement.** Walk parse5's tree once for link attributes (`href`, `src`, `cite`, `poster`, `data`; skip `template` content) and resolve them against the page's `<base>`; only then parse microformats, through the guarded call in `hcard.ts` (`itemsIn`, export it: the parser throws on one unusable address).
  `// ponytail: webmention pages share the one page queue with feed discovery and profile import; at most four wait at a time, so a member waits 20 s at worst. A second queue if that is ever noticed.`
- [ ] **Step 4: Pass, commit** `feat(core): read responses and endpoints from web pages`.

---

### Task 3: Receive

**Files:** Create `core/src/webmentions/worker.ts`, `core/src/webmentions/routes.ts`. Modify `core/src/api/app.ts` (optional dependency `webmentions`), `core/test/approval-helper.ts` (hands it over), `core/src/server.ts`, `Caddyfile`, `cloudron/nginx.conf`. Test `core/test/webmention-receive.test.ts`.

**Interfaces — Consumes:** Task 1 store, Task 2 readers, `createPageFetcher`. **Produces:**

```ts
// worker.ts
export function createWebmentionWorker(deps: {
  store: WebmentionStore; publicUrl: string
  fetchPage: (url: string) => Promise<PageAnswer>
  readPageResponse: typeof readPageResponse
  now?: () => Date
}): { runDue(): Promise<number>; start(): void; stop(): Promise<void> } // runDue: one pass, for tests
// routes.ts
export function mountWebmentionRoutes(app: Hono, deps: WebmentionRouteDeps): void
export interface WebmentionRouteDeps { store: WebmentionStore; publicUrl: string | null; wake: () => void }
```

- [ ] **Step 1: Failing tests, route.** 202 and one job for a good pair; every 400 of the spec, each with its own sentence; a `target` with a query and a fragment is accepted; a guest's, a waiting person's, a remote and a deleted post → 400; mode off → 400, and 202 when the source already has a response; a blocked site → 202 and no job; the 61st for one site from one client → 429 while another client still gets 202; the 121st from one client → 429; a full queue → 503; 404 for the route without `publicUrl`; `Accept: text/html` gets a plain sentence, everything else JSON; no session is read. The client address is the first of `x-forwarded-for`, as at `/rsscloud/pleaseNotify`; without the header it is `'unknown'`, one shared allowance, never none (web's `/api/v1` proxy also reaches this path and sends none).
- [ ] **Step 2: Failing tests, worker,** with fake `fetchPage`: `page` → stored with the site of the final address; a redirect to a blocked site or to this site → dropped; `gone` and a page without the link → `removed`, and a page it returns is queued; **a stranger's redirect to Jane's reply, recorded first or later, that then answers 410: her response stays**; **a stranger who sends Jane's reply with a `target` of `/post/<id>?x` changes nothing**, stored or still queued; `refused` → job deleted, nothing changed; `unreachable` → tried again after 15 minutes, 1, 4, 12 and 24 hours, then the job is gone and an existing response stays; a page that stalls the thread → job deleted; the post deleted meanwhile → job deleted; the same pair sent again during the fetch is read again; four fetches at once and never five; the parser never loads in the main thread (`vi.mock('microformats-parser', …)` that throws, as in `verify-links.test.ts:10`); a job that throws does not stop the others; `stop` waits for the running ones.
- [ ] **Step 3: Implement.** In `server.ts` build the store, and with a `publicUrl` its own fetcher and the worker:

```ts
// Not the feeds' list of removed sources: webmentions have their own rules.
const fetchResponsePage = createPageFetcher({ isTombstoned: () => false })
```

  Without a `publicUrl` the store still goes to `sweepHousekeeping`; a test starts from `server.ts`'s wiring, because an optional argument nobody passes fails silently. The worker wakes on `wake()` and every 15 seconds, holds claimed ids in a `Set`, and is stopped in `stopLoops`. Proxies: `path /webmention` in Caddy's `@core`; in nginx `location = /webmention { proxy_pass http://127.0.0.1:8787; include /app/pkg/proxy_params; }`. Body limit `MAX_FORM_BYTES`.
- [ ] **Step 4: Pass, commit** `feat(core): receive webmentions`.

---

### Task 4: Moderate

**Files:** Modify `core/src/webmentions/store.ts`, `core/src/webmentions/routes.ts`, `core/src/api/app.ts` (`GET /me` gains `waitingResponses`; the two settings), `web/src/lib/api.ts` (`getMe` type only). Test `core/test/webmention-moderate.test.ts`.

**Interfaces — Produces (store):**

```ts
list(owner: Owner, input: { state: StoredResponse['state']; q?: string; cursor?: Cursor; limit: number }): Page<StoredResponse & { postText: string; ownerHandle: string }>
countWaiting(ownerId: string): number
act(owner: Owner, actorId: string, input: { id: string; action: 'approve' | 'hide' | 'show' | 'block-person' | 'block-site'; changedAt: string; now: string }): 'ok' | 'unknown' | 'changed' | 'admin' | 'no-author' | 'blocked-by-you' | 'blocked-by-admin' | 'blocked-by-member'
listRules(owner: Owner): (Rule & { id: number; createdAt: string })[]
addSiteRule(owner: Owner, actorId: string, input: { action: 'allow' | 'block'; site: string; now: string }): void
removeRule(owner: Owner, actorId: string, id: number, now: string): boolean
setMode(userId: string, mode: Mode): void
recentAudit(limit: number): { actorHandle: string | null; action: string; about: string; createdAt: string }[]
failures(limit: number): { postId: string; target: string; error: string }[]
```

**Interfaces — Produces (wire),** the member's behind `authed, registeredOnly()`, the admin's under `/admin/*`:

| Member | Admin | |
|---|---|---|
| `GET /me/webmentions?state=&cursor=&limit=` | `GET /admin/webmentions?state=&q=…` | `{ items, nextCursor }` |
| `GET /me/webmentions/settings` → `{ mode, siteOn, rules, waiting }` | `GET /admin/webmentions/settings` → `{ on, defaultMode, rules, audit, failures }` | |
| `PUT /me/webmentions/settings` `{ mode }` | `PUT /admin/webmentions/settings` `{ on?, defaultMode? }` (`accept` or `hold` or `off`) | |
| `POST /me/webmentions/:id` `{ action, changedAt }` | `POST /admin/webmentions/:id` same | 404 `unknown`, 409 for the rest |
| `POST /me/webmentions/rules` `{ action, site }` | `POST /admin/webmentions/rules` same | 400 for a bad site |
| `DELETE /me/webmentions/rules/:id` | `DELETE /admin/webmentions/rules/:id` | |

- [ ] **Step 1: Failing tests.** Approve: shown, an allow rule for that author on that site, the sender's other waiting responses to the same owner shown, another member's not. Admin approve: also other members' waiting ones from that sender, except those of members who hold everything. Hide, show. A hidden response that was emptied (its page is gone) is left out of the lists and cannot be shown: 404. Block person and site: every shown and waiting response in reach becomes hidden, an admin-shown one too, only the owner's own for a member; blocking a person without an address → 409 `no-author`. Lifting a block changes no response. A block deletes the same owner's allow rules it covers: approve, block, lift → the next one waits. Rules are written with `authorKey`. An admin's hide or show → a member's hide and show answer 409 `admin`, a member's block works. A stale `changedAt` → 409 `changed`. Another member's response, any action → 404; a guest → 403; no session → 401; a member on the admin routes → 403. Lists: newest `changedAt` first, paging without gaps or repeats, `q` matches the owner's handle and the site, `%` and `_` in `q` are literal. `site` typed as `Example.COM.` or `https://example.com/x` is stored as `example.com` (`normalizeDomain` refuses both: take the host out first, then `siteOf`, then `normalizeDomain`). Every admin action writes one audit row, a member's none. `waitingResponses` counts only the caller's. Feed governance and bans: blocking a feed source or an email domain changes no response, and a webmention block changes no source.
- [ ] **Step 2: Fail, implement, pass.** Register `/rules` and `/settings` before `/:id`, or Hono reads them as an id. One pair of handlers for both columns, taking `(owner, actorId)`; the member's owner is `c.get('coreUser').id`, never a parameter. `act` reads the row with the owner condition in the same transaction that writes.
- [ ] **Step 3: Commit** `feat(core): members and admins moderate webmentions`.

---

### Task 5: Responses and answers on a conversation

**Files:** Modify `core/src/logical/types.ts` (`LogicalItemDto.replyAddress: string | null`, thread envelope `deleted: boolean`), `core/src/logical/projector.ts`, `core/src/logical/threading.ts` (`projectThread`), `core/src/logical/local.ts` (`buildDto`, `localRemovals`; delete `synthesizeLocalItem`, which only its tests call; `createLocalPost` takes `answersPage?: string`, the response's page), `core/src/logical/store.ts`, `core/src/domain/service.ts` (`submitPost`, `createLocalPostAs`), `core/src/storage/people-sqlite.ts`, `core/src/api/logical-routes/read.ts`, `core/src/api/app.ts` (`POST /posts`), `core/src/webmentions/store.ts`, `core/test/dto-helper.ts`, `mcp/src/tools.ts`. The read routes get the store through `mountLogicalReadRoutes`. Test `core/test/webmention-thread.test.ts` and the MCP tool's test.

**Interfaces — Produces:**

```ts
// store.ts
export interface PublicResponse { id: string; postId: string; page: string; site: string; authorName: string; authorUrl: string | null; content: string; publishedAt: string; answers: string[] } // ids of members' answers
export interface ResponseLine { postId: string; kind: 'repost' | 'like' | 'bookmark' | 'mention'; count: number; senders: { name: string; url: string }[] }
forThread(postIds: string[]): { replies: PublicResponse[]; lines: ResponseLine[] }
shownPage(id: string, postId: string): string | undefined // the response's page, only while shown and about that post
// GET /post/:id/thread → envelope + { responses: { replies, lines }, webmentionEndpoint: string | null } // null: not accepted here
// a deleted post: status 410 with the FULL envelope and deleted: true; nodes: [] and rootId: null when nothing hangs from it
// POST /posts body gains answers?: string (a response id); needs inReplyTo
```

- [ ] **Step 1: Failing tests.** `forThread`: shown only; replies oldest first, at most 200; lines count everything and name the newest 20; a sender's `url` is the author's, else the page. Left out when `page` (through `normalizePermalink`) is the permalink key of an item in this conversation or of one with `hidden_at`; kept when that item is visible elsewhere. `answers`: a post whose parent is this post and whose stored `in_reply_to` is the response's `page`; none once the response is hidden. `replyAddress`: remote parent with a permalink and another guid → the permalink; local parent → its address; an answer → the response's page, also after the response is gone; opaque reference only → null. `POST /posts` with `answers`: 201 and stored `in_reply_to`; a waiting, a hidden, another post's, an unknown one → 404; without `inReplyTo` → 400. Held: the id is kept in `held_answers`; approved while shown → an answer; hidden meanwhile → dropped and counted. Editing an answer keeps its address. The feed of an answer still names the RSC post as parent. 410 for a deleted leaf and for a deleted post with replies, both passing web's `asLogicalThread`; 404 for an unknown id. MCP: `rsc_thread` still shows a deleted post's conversation (a 410 with nodes is an answer, without nodes it says the post was deleted). Isolation: with shown responses, `/timeline`, `/users/rss.xml`, the member's feeds, `/post/:id/comments.xml`, `/firehose/stream` and `directReplyCount` are byte for byte what they were.
- [ ] **Step 2: Implement.** `replyAddress` for a local post, in `projectLocal`; a remote item uses its parent's permalink, else the `http(s)` address it cited itself:

```ts
// The address a reply points at, on the page and in the webmention: they must be the same.
function replyAddressOf(tx: ReadTx, post: PostRow): string | null {
  const stored = post.in_reply_to && /^https?:\/\//i.test(post.in_reply_to) ? post.in_reply_to : null
  if (!post.in_reply_to_post_id) return stored
  const local = tx.prepare(`SELECT url FROM posts WHERE id = ? AND source = 'local'`).get(post.in_reply_to_post_id) as { url: string | null } | undefined
  if (local) return stored ?? safeUrl(local.url) // another address than the parent's: it answers a response
  return safeUrl(permalinkOf(tx, post.in_reply_to_post_id)) ?? stored
}
```

  `permalinkOf` is the permalink `projectRemote` shows, taken out of it. The deleted check is one read of `logical_deleted_local_v2`.
- [ ] **Step 3: Pass, commit** `feat(core): responses and answers in a conversation`.

---

### Task 6: Send

**Files:** Modify `core/src/webmentions/store.ts`, `core/src/webmentions/worker.ts`, `core/src/logical/local.ts` (`createLocalPost`, `editLocalPost`, `terminallyDelete`), `core/src/server.ts`. Create `core/src/webmentions/send.ts`. Test `core/test/webmention-send.test.ts`.

**Interfaces — Produces:**

```ts
// store.ts
export function queueExpand(tx: WriteTx, postId: string, now: string): void // due in 30 s; again moves it back
outgoing(postId: string): { source: string; authorId: string | null; replyAddress: string | null; content: string | null } | undefined // content null = deleted
expand(postId: string, targets: string[], now: string): void // targets ∪ those told before → pending
// send.ts
export function createSender(deps: { fetchFn?: typeof fetch; lookupFn?: LookupFn; readPageEndpoint; deadlineMs?: number }): (source: string, target: string) => Promise<'sent' | 'none' | { failed: string } | { later: string }>
export function endpointFromLink(header: string | null, page: string): string | null // here, not in read.ts: the main thread calls it
export function linksIn(html: string): string[] // href of <a>, http(s), in order, each once
```

- [ ] **Step 1: Failing tests, targets.** A reply's address and its links, 20 at most, no duplicates, none on this site; code blocks and images give none; a remote parent gets its permalink; an answer gets the response's page. Create, edit and delete each queue one expand job inside the write (a rolled-back write leaves none); two edits within 30 seconds send once; an edit while the first notice is on its way is sent after it; an edit that removes a link still tells the old target; deleting tells exactly those told before, also through account deletion and an admin's removal; a guest's post, a post without a public address and a waiting post queue nothing; approving a waiting post queues it; an old post is sent only once edited. Skipped: a site or person blocked by the author or the admin; not skipped for a deletion.
- [ ] **Step 2: Failing tests, sender,** with fake `fetchFn` and `lookupFn`: `endpointFromLink` with several links in one header, quoted and bare `rel`, relative (`parseLinkHeader` in `domain/ingest.ts` looks only for `hub` and `self`; this one splits on `<` and is linear on any input); endpoint in the header, in `<link>`, in `<a>`, header first; header on a PDF; relative, with a query that stays in the address and out of the body; body exactly `source=…&target=…`, form-encoded; private target, private endpoint, redirect to a private address → `failed`; a redirected POST is not followed; 2xx `sent`; no endpoint `none`; 400 `failed`; 429, 500, timeout `later`; response bodies are not read. Worker: retries on the schedule, then `failed` with its reason; the 101st of a member, the 61st to one host and the 601st in an hour wait for the next hour without using an attempt; with the site switch off nothing is sent and what is due goes out when it is on; a finished deletion leaves no jobs after `sweep`.
- [ ] **Step 3: Implement.** Links come from `renderMarkdown(content)` read with parse5 (our own HTML, so outside the page thread). In `local.ts`, next to each write:

```ts
  // Only posts that other sites can read. Outside this module nothing is sent.
  if (url && !isGuest) queueExpand(tx, id, now)
```

  In `editLocalPost` and `terminallyDelete` the condition is `cur.url && !cur.local_only`; the source of a deleted post is `logical_deleted_local_v2.canonical_permalink`. `createSender` uses `fetchBounded` with `isTombstoned: () => false`, reads `endpointFromLink` before looking at type or size, then `checkFetchHop` on the endpoint and `redirect: 'manual'`.
- [ ] **Step 4: Pass, commit** `feat(core): send webmentions`.

---

### Task 7: The post page and the home timeline

**Also:** the review page's sentence about dropped replies ("because the post they answer is gone") now covers a response that is gone too.

**Files:** Create `web/src/lib/ResponseReply.svelte`, `web/src/lib/ResponseLines.svelte`. Modify `web/src/lib/logical-types.ts`, `web/src/lib/logical-api.ts`, `web/src/lib/types.ts`, `web/src/lib/api.ts` (`createPost` takes `answers`), `web/src/lib/server/render.ts`, `web/src/lib/wedge.ts`, `web/src/lib/ReplyTree.svelte`, `web/src/routes/u/[handle]/+page.svelte`, `web/src/routes/post/[id]/+page.server.ts`, `+page.svelte`, `thread.json/+server.ts`, `edit/+page.server.ts`, `web/src/hooks.server.ts`, `web/src/app.d.ts`, `web/src/routes/+page.svelte`. Test `web/src/routes/post/[id]/thread.render.test.ts` and `web/src/lib/wedge.test.ts` (extend), the page's load and action tests, `web/src/hooks.server.test.ts`, `web/src/routes/page.render.test.ts` (extend). Pages that show a member's name need the `$app/navigation` stub, as in `thread.render.test.ts`.

- [ ] Invoke `ui-ux-pro-max`, `svelte-skills:sveltekit-data-flow` and read MASTER.md first.
- [ ] `getLogicalThread` returns `{ …, responses, webmentionEndpoint, deleted }` and takes 410 as an answer; a missing or malformed `responses` gives none and never fails the page. `load` sets `locals.gone = true` for a deleted post with replies; `hooks.server.ts` then answers with status 410 and the same body, **only when `!event.isDataRequest`**: SvelteKit's in-app navigation shows an error page for a 410. Without replies: `error(410, 'This post was deleted.')`. `thread.json` answers 410 too, and the edit page treats it as not found.
- [ ] `ReplyTree` and the root card place a response under its post after the members' replies, by `publishedAt`; its `answers` go under it and not under the post. A response shows a letter tile, name, site ("from jane.example"), date, content through `PostBody` (sanitized in `render.ts` like remote content), "source" to `page`, and "Reply" to `/post/<postId>?to=<id>#reply`. Links to senders: `rel="nofollow noopener"`.
- [ ] `ResponseLines`: "3 likes · Jane, Bob and 1 more", one line for each kind.
- [ ] `?to=`: the form says "Answering Jane (jane.example)" with a link to cancel, and sends `answers`. An unknown or hidden id shows the ordinary form. The draft key stays per post.
- [ ] `<link rel="webmention" href={webmentionEndpoint}>` in the page's `<svelte:head>` when there is one. Below the reply form a `<details>` "Answered on your own site?" with a plain form to that address: `source`, hidden `target`.
- [ ] `replyTarget()` in `wedge.ts` keeps its name and callers (post page, `ReplyTree`, `/u/:handle`) and loses its second argument and its own rule. All the present microformats tests stay green, except that `/u/:handle` now names a remote parent it could not name before:

```ts
// The address a reply answers, for u-in-reply-to. Core decides: the webmention it sends
// names the same one. Without a public address core names a local parent by its bare id.
export function replyTarget(entry: TimelineEntry): string | null {
	if (isWeb(entry.replyAddress)) return entry.replyAddress
	return entry.inReplyToPostId && entry.inReplyToRef === entry.inReplyToPostId ? `/post/${entry.inReplyToPostId}` : null
}
```

- [ ] An answer to a response says "Replying to Jane (jane.example)" with a visible link to its page, in place of the parent's name, only while that response is shown; else it names the parent as today. The page cannot know this from `responses`, which hold the viewed post and below: core's thread answer gains `answering: { authorName: string; site: string; page: string } | null` for the viewed post (`core/src/webmentions/store.ts`, `core/src/api/logical-routes/read.ts`, test in `core/test/webmention-thread.test.ts`: shown, hidden, removed, an ordinary reply). The hidden `u-in-reply-to` stays in every case. Shown replies are `u-comment h-cite` when they are inside the main entry (`below`), else without classes, like members' replies.
- [ ] Home: `<ul class="timeline h-feed">`, each post `h-entry` with the switches above, `byline-name` as `p-author h-card`, `u-url` on the permalink of a local post and on the "source" link of a remote one, `p-name` with a title only. Folded replies carry no classes. The `h-feed` must be the page's only top-level item: `discoverFeed` looks no further.
- [ ] Tests: each point above without JavaScript; the page parsed by core's `readResponse(html, url, replyAddress)` gives the viewed reply's author and text and kind `reply`; `discoverFeed` on the home page finds the same posts as the page shows; hostile author names and `javascript:` addresses; a response and its answer in the right place, and the answer under the post once the response is gone; 410 with and without replies, and 200 for the same page as a data request; core without the new fields (an older answer) still renders.
- [ ] **Commit** `feat(web): responses in conversations`.

---

### Task 8: The two screens

**Files:** Create `web/src/lib/ResponseList.svelte`, `web/src/lib/SenderRules.svelte`, `web/src/lib/server/response-actions.ts`, `web/src/routes/responses/+page.server.ts`, `+page.svelte`, `web/src/routes/admin/webmentions/+page.server.ts`, `+page.svelte`. Modify `web/src/lib/api.ts`, `web/src/lib/AccountMenu.svelte`, `web/src/routes/admin/+layout.svelte`. Test one file for each route's actions and rendering, `AccountMenu` in its present test.

- [ ] Invoke `ui-ux-pro-max`, read MASTER.md, and look at `/admin/review` and `/admin/bans`: same tables, `confirm-gate` for blocks, notices.
- [ ] `/responses`: redirect to `/login` without a session, a sentence for guests. Tabs Waiting, Shown, Hidden as links (`?state=`), older ones by link. The buttons and texts of the spec, exactly. After an action the same tab, with one line saying what happened: "Shown. Later responses from Jane on jane.example appear directly." Under the lists: senders, "Allow or block a site", and "New responses". `Block person` is absent when the sender has no address.
- [ ] `/admin/webmentions`: the same list with a search box and the member's handle; site-wide rules; on or off; the default; the last 50 decisions; sending failures.
- [ ] `response-actions.ts` holds the actions once, `makeResponseActions(base: '/me/webmentions' | '/admin/webmentions')`; both pages use it. 409 texts, by the codes of Task 4: `changed` "This response changed. Look again.", `admin` "Decided by an administrator.", `blocked-by-you` "You block this sender. Lift the block first.", `blocked-by-admin` "An administrator blocks this sender.", `blocked-by-member` "This member blocks this sender."
- [ ] Account menu: "Responses" for registered members, "Responses (3)" with something waiting.
- [ ] Tests: each action's request; waiting and hidden text contains no `<a>` and no `{@html}`; the page's address is written out; hostile names and content are escaped; every control has a name that says whom it concerns ("Approve Jane, jane.example"); empty lists; both pages work without JavaScript.
- [ ] **Commit** `feat(web): moderate responses`.

---

### Task 9: Both ends, docs, the real image

**Files:** Create `core/test/webmention-both-ends.test.ts`. Modify `CLAUDE.md`, `README.md`, `web/src/routes/about/+page.svelte`, `docs/superpowers/documentation/{RUNNING,API}.md`, `docs/superpowers/ideas.md`, both specs' status, `design-system/rsc/MASTER.md` (responses).

- [ ] Two apps in one test, each with its own database, joined by a fake `fetchFn` that serves the other's `/webmention` and a page built with the post page's markup: a reply on A waits on B; approved, it is in B's conversation; B's member answers, A receives it; an edit on A updates B; a deletion on A removes it from B. Neither follows the other.
- [ ] Docs: "Going back" in RUNNING.md covers version 31 (set `user_version` to 30; the tables stay and are used again after the upgrade; while the old image runs, removals sent by other sites are lost); what members and admins can do; `/webmention` is reachable directly; both proxies; CLAUDE.md: webmention moderation is separate from feed governance, `/webmention` joins the list of paths that reach core directly, a post page has one main `h-entry`, `replyAddress` is the only source of `u-in-reply-to`. README and About: Webmention is no longer "next".
- [ ] Everything: core, web and mcp suites, both type checks; `/ponytail-review`; a security review of the branch.
- [ ] Build the Cloudron image and run it with a throwaway database behind its own nginx: `POST /webmention` reaches core from another origin; a reply page on a local test site arrives, waits, is approved, answered, changed and removed; both screens and a conversation in a real browser, light and dark, 380 px wide, by keyboard, without JavaScript. Look at every screen.
- [ ] **Commit** `docs: webmentions; test both ends`. Then report to the operator before merging: this is the first public address that strangers can write to.
- [ ] After deploy: webmention.rocks (discovery, update, delete, receiver), and a reply from rmendes.net to a post on rsc.rmendes.net and back.
