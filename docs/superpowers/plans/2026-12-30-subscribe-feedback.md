# Subscribe feedback — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** RSC reads an address before subscribing, shows a website's feeds to choose from, and says why a feed cannot be read, when subscribing and later.

**Status:** rev 3, checked against main `d13fd93` on 2026-12-30. Tasks 1 and 2 were run there as written: all tests pass, and ma.tt, 404media.co, udemy.com, example.com, rmendes.net and simonwillison.net answer as expected. What main has changed since rev 2:

- `sourceAt` exists (93adc4f) and finds a forward only within one site. Rev 2's version did not ask for that, so a stranger's address that forwards to a feed would have got its followers, and blocking the stranger would have blocked the feed. Task 3 builds on the one that exists.
- The poller has the same gap today: Task 0.
- "One site, one post" (6f506ed) knows an RSC feed by `/users/`. A profile page names `/u/<handle>/feed.xml`, and with this plan people will subscribe to it: Task 0.
- `typedAddress` exists: `ma.tt` without `https://` can work. Task 3 and Task 5.
- The page thread has two more users (reply cards, website login). `readPage` still gets what is left of the 20 seconds.
- The database is at version 33. This plan still needs no migration.

**Spec:** `docs/superpowers/specs/2026-12-30-subscribe-feedback-design.md` (rev 2, approved). It wins where this plan is silent.

**Architecture:** A new `checkFeed` in core reads an address through the existing guarded fetch and stores nothing. `subscribeByUrl` calls it as one step, after the ledger and the guards. The background fetcher records the same reason codes; web turns codes into sentences.

**Tech stack:** Hono, better-sqlite3, feedsmith, SvelteKit (Svelte 5 runes), vitest. No new dependency. No database migration.

The code of Tasks 1 and 2 was run as a prototype on 2026-12-30: its tests pass, and it gave the expected answer for ma.tt, wordpress.org/news, 404media.co, udemy.com, g2.com, openai.com, rmendes.net and example.com.

## Global constraints

- User agent everywhere: `Mozilla/5.0 (compatible; RSC/0.1; +https://github.com/rmdes/rsc)`.
- `Accept` of the check and of the poller is the same constant, without `application/json`.
- A private address, an unknown name, a blocked, deleted or connected feed: one answer, `unavailable`, without a request.
- That one answer also holds with `check: false`, inside the list, in *Find the feed again*, and on the following page.
- Never send `diagnostic` text to a member. Only the code and the HTTP status.
- Pages from strangers are parsed only through `core/src/domain/read-page.ts`.
- No TypeScript parameter properties in `core/src`. No raw hex in components.
- Core tests run on the host: `npm test -w core -- test/<file>`, then `npm run typecheck -w core`. Web: `npm test -w web -- <path>`, then `npm run check -w web`. If the dev stack is up, see `docs/superpowers/documentation/TESTING.md`.
- `core/test/read-page.test.ts` ("deep nesting", "profiles have the same limits") fails now and then on unchanged code: timing. Run it alone before calling it a regression.
- Any route work: `hono` skill first. Any page or component: `ui-ux-pro-max:ui-ux-pro-max` and `design-system/rsc/MASTER.md` first.
- Commit with `GRAPHIFY_SKIP_HOOK=1 git commit`, explicit paths, no attribution lines.

## Files

| File | Responsibility |
| --- | --- |
| `core/src/domain/fetch-reason.ts` (new) | The codes, and how a status or failure becomes one. Separate from `acquisition.ts` because `types.ts` and web-facing code need the codes without the fetcher |
| `core/src/domain/check-feed.ts` (new) | Read an address: feed, choices or failed. The hourly limit |
| `core/src/domain/user-agent.ts` (new) | One constant |
| `core/src/domain/discovery.ts`, `ingest.ts` | All feeds of a page with titles; the format of a feed |
| `core/src/logical/acquisition.ts` | Records reasons; shares `readBody` and the headers |
| `core/src/domain/source-service.ts`, `storage/source-sqlite.ts` | The check inside `subscribeByUrl`; `sourceAt`, `peekCommand`, the problem of a source, find again |
| `core/src/api/app.ts`, `logical-routes/personal.ts` | 422 and 429 answers |
| `web/src/lib/feed-reasons.ts`, `FeedChoices.svelte` (new) | Sentences; the list |
| `web/src/routes/+page.*`, `u/[handle]/following/+page.*`, `lib/SourceAdmin.svelte` | Where they show |

---

### Task 0: Two addresses of one feed

**Files:** `core/src/logical/acquisition.ts` (`aliasOwner`), `core/src/domain/same-page.ts` (`usersSite`), `core/test/feed-forwards.test.ts`, `core/test/takeover.test.ts`.

- [x] **Step 1:** `aliasOwner` takes an alias only within its site, like `sourceAt`. Test: a stranger's address forwards to `news.test/feed.xml` and is read first; `news.test/feed`, which forwards there too, is read all the same.
- [x] **Step 2:** `usersSite` also takes `/u/<handle>/feed.xml`, which RSC serves with the same content as `/users/<handle>/feed.xml`. Test in `takeover.test.ts`: `/u/ann/feed.xml` and the feed of everybody give one post. `/u/ann/other` does not count. No live site has such a feed yet, so no migration.
- [x] **Step 3:** commit, together with Task 1, and deploy before this plan is pushed: Step 1 is a gap on the live sites.

---

### Task 1: Reasons, one user agent, and a poller that records why

**Files:** create `core/src/domain/fetch-reason.ts`, `core/src/domain/user-agent.ts`, `core/test/fetch-reason.test.ts`; modify `core/src/logical/acquisition.ts`, `core/src/logical/types.ts`, `core/src/cards/photo.ts:9`, `core/src/domain/peer-people.ts:9`, `core/src/domain/fetch-page.ts:8`, `web/src/lib/logical-api.ts:134`; tests `logical-acquisition.test.ts`, `logical-bounds.test.ts`.

**Produces:** `FetchReason`, `isFetchReason(v)`, `MAY_PASS`, `reasonFor(res, body)`, `reasonForFailure(diagnostic)`; `USER_AGENT`; from `acquisition.ts` the exports `FEED_FETCH_HEADERS` and `readBody(res): Promise<{ body: string | null; cut: boolean }>`. A failed run has `failure_category` = the code, and `diagnostic` = `HTTP <status>` when the status explains it.

- [x] **Step 1: failing tests.** `core/test/fetch-reason.test.ts`:

```ts
import { test, expect } from 'vitest'
import { reasonFor, reasonForFailure } from '../src/domain/fetch-reason.ts'

const res = (status: number, headers: Record<string, string> = {}) => ({ status, headers: new Headers(headers) })

test.each<[string, ReturnType<typeof res>, string, string | null]>([
  ['Udemy', res(403, { 'cf-mitigated': 'challenge', server: 'cloudflare' }), 'Just a moment...', 'cloudflare'],
  ['a challenge with status 200', res(200, { 'cf-mitigated': 'challenge' }), '', 'cloudflare'],
  ['Cloudflare block page', res(403, { server: 'cloudflare' }), '<title>Attention Required! | Cloudflare</title>', 'cloudflare'],
  ['G2: DataDome behind Cloudflare', res(403, { server: 'cloudflare', 'x-datadome': 'protected' }), '{"url":"captcha"}', 'refused'],
  ['OpenAI: works behind Cloudflare', res(200, { server: 'cloudflare' }), '<rss/>', null],
  ['401', res(401), '', 'refused'], ['451', res(451), '', 'refused'],
  ['404', res(404), '', 'not_found'], ['410', res(410), '', 'not_found'],
  ['429', res(429), '', 'too_many'], ['500', res(500), '', 'site_error'], ['522', res(522, { server: 'cloudflare' }), '', 'site_error'],
])('%s', (_n, r, body, reason) => expect(reasonFor(r, body)).toBe(reason))

test('every guard gives the same reason', () => {
  for (const d of ['blocked callback host is private', 'blocked callback host does not resolve', 'blocked tombstoned']) expect(reasonForFailure(d)).toBe('unavailable')
  expect(reasonForFailure('too many redirects')).toBe('redirects')
  expect(reasonForFailure('ECONNRESET')).toBe('no_answer')
})
```

Append to `core/test/logical-acquisition.test.ts`, with that file's own `setup`/seed helpers (see the test at line 340 for the shape of a run that fails to parse):

```ts
test('a refused poll records why, and an error page is not read for posts', async () => {
  const page = '<html><body><div class="h-entry"><p class="e-content">x</p></div></body></html>'
  const { raw, engine } = setup(async () => new Response(page, { status: 403, headers: { 'cf-mitigated': 'challenge' } }))
  await engine.acquireSource('s1', { kind: 'scheduled' })
  expect(raw.prepare(`SELECT outcome, failure_category, diagnostic FROM acquisition_runs_v2 WHERE source_id = 's1'`).get())
    .toEqual({ outcome: 'operational_failure', failure_category: 'cloudflare', diagnostic: 'HTTP 403' })
})
```

- [x] **Step 2:** `npm test -w core -- test/fetch-reason.test.ts test/logical-acquisition.test.ts` → fails: module missing; category `feed_parse`.

- [x] **Step 3: code.** `core/src/domain/user-agent.ts`:

```ts
// Shaped as simple filters expect, and still says who asks.
export const USER_AGENT = 'Mozilla/5.0 (compatible; RSC/0.1; +https://github.com/rmdes/rsc)'
```

Use it in place of the four literals `'RSC/0.1 (+https://github.com/rmdes/rsc)'` (`git grep -n "RSC/0.1" core/src` must then find only this file).

`core/src/domain/fetch-reason.ts`:

```ts
// Why a feed could not be read. Core stores and sends the code; web writes the sentence.
export const FETCH_REASONS = ['cloudflare', 'refused', 'not_found', 'not_a_feed', 'too_large', 'redirects', 'too_many', 'site_error', 'timeout', 'no_answer', 'unavailable'] as const
export type FetchReason = (typeof FETCH_REASONS)[number]
export const isFetchReason = (v: unknown): v is FetchReason => (FETCH_REASONS as readonly unknown[]).includes(v)

// These may pass by themselves, so a member can subscribe all the same.
export const MAY_PASS: ReadonlySet<FetchReason> = new Set<FetchReason>(['too_many', 'site_error', 'timeout', 'no_answer'])

// `server: cloudflare` alone says nothing: most sites behind Cloudflare can be read.
const CLOUDFLARE_BLOCK = /Attention Required! \| Cloudflare|error code: 10\d\d|cf-error-details/

// Null: nothing in the status or headers explains it. Ask only when the body is no feed:
// some feeds work with an odd status.
export function reasonFor(res: { status: number; headers: Headers }, body: string): FetchReason | null {
  const { status, headers } = res
  if (headers.has('cf-mitigated')) return 'cloudflare'
  if (status < 400) return null
  if (status === 403 && /cloudflare/i.test(headers.get('server') ?? '') && CLOUDFLARE_BLOCK.test(body.slice(0, 20_000))) return 'cloudflare'
  if (status === 404 || status === 410) return 'not_found'
  if (status === 401 || status === 403 || status === 451) return 'refused'
  if (status === 429) return 'too_many'
  return 'site_error'
}

// What fetchBounded says when no answer came. `blocked …` is the guard for private
// addresses, unknown names and removed feeds: one reason for all, so nobody can tell which.
export function reasonForFailure(diagnostic: string): FetchReason {
  if (diagnostic.startsWith('blocked ')) return 'unavailable'
  return diagnostic === 'too many redirects' ? 'redirects' : 'no_answer'
}
```

`core/src/logical/types.ts`: in `AdminFetchProjection.failureCategory`, add `FetchReason` to the union and keep the old names, which older runs and `verification.ts` still have. Add to `CommitAcquisitionInput`: `failureCategory?: FetchReason // why an operational_failure failed`. In `web/src/lib/logical-api.ts:134` the type becomes `string | null`.

`core/src/logical/acquisition.ts`:
1. `export const FEED_FETCH_HEADERS`, with `'user-agent': USER_AGENT` and without `application/json, `.
2. Before `raceDeadline`:

```ts
// A feed's text, or as much as fits. Null: over the cap with nothing usable in that part.
export async function readBody(res: Response): Promise<{ body: string | null; cut: boolean }> {
  const read = await readUpToCap(res)
  const text = read.bytes.toString('utf8')
  return { body: read.exceeded ? endCutFeed(text) : text, cut: read.exceeded }
}
```

   and use it in `acquireSource` where `readUpToCap` and `endCutFeed` are called now.
3. `parseCandidates(doc, pageUrl, readPages = true)` hands `readPages` to `extractRawItems`, whose `catch` begins with `if (!readPages) throw err`.
4. In `commitFromBody`: `const ok = !res || res.status < 400`, call `parseCandidates(body, effectiveUrl, ok)`, and in its `catch`:

```ts
const reason = (res && reasonFor(res, body)) ?? 'not_a_feed'
const message = ok ? (err instanceof Error ? err.message : 'unparseable body') : `HTTP ${res!.status}`
```

   with `category: reason, diagnostic: message`. For a 200 with `cf-mitigated` the diagnostic stays the parser's message.
5. `failFetch`: `category: timeout ? 'timeout' : 'no_answer'`. The `result.kind === 'failure'` branch: `category: reasonForFailure(result.diagnostic)`. The `loop` branch: add `failureCategory: 'redirects'`.
6. In `commitAcquisition`: `const failureCategory = input.outcome !== 'operational_failure' ? null : input.failureCategory ?? (counters.bodyLimitExceeded ? 'too_large' : 'no_answer')`.

Change the pinned expectations that this renames: `logical-acquisition.test.ts:364` `feed_parse` → `not_a_feed`; `logical-bounds.test.ts:127` `network` → `no_answer`; `:210` and `:223` `body_limit` → `too_large`. Change no other expectation: any other failure is a finding.

- [x] **Step 4:** the whole core suite and typecheck pass: `npm test -w core && npm run typecheck -w core && npm run check -w web`.
- [x] **Step 5:** commit `feat(core): record why a feed could not be read`.

---

### Task 2: Read an address before subscribing

**Files:** create `core/src/domain/check-feed.ts`, `core/test/check-feed.test.ts`; modify `core/src/domain/discovery.ts`, `core/src/domain/ingest.ts`, `core/test/read-page.test.ts:63` (its expected value gains `feeds: []`).

**Consumes:** Task 1. **Produces:** `createFeedChecker({ fetchFn?, lookupFn?, isRefused, deadlineMs?, pageMs? }): FeedChecker`, `FeedCheck`, `FeedChoice`, `createCheckGate(clock?): CheckGate`, `isCommentFeed`.

- [x] **Step 1: failing tests.** `core/test/check-feed.test.ts`:

```ts
import { test, expect, vi } from 'vitest'
import { createCheckGate, createFeedChecker, isCommentFeed } from '../src/domain/check-feed.ts'

const lookupFn = async (host: string) => {
  if (host === 'nowhere.test') throw new Error('ENOTFOUND')
  return [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
}
const item = (link: string, date = 'Mon, 01 Dec 2025 10:00:00 GMT') => `<item><title>t</title><link>${link}</link><pubDate>${date}</pubDate></item>`
const rss = (title: string, links: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://a.test/</link><description>d</description>${links.map((l) => item(l)).join('')}</channel></rss>`
const atom = (title: string, links: string[]) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>${title}</title><id>x</id><updated>2025-12-01T10:00:00Z</updated>${links.map((l) => `<entry><title>t</title><id>${l}</id><link href="${l}"/><updated>2025-12-01T10:00:00Z</updated></entry>`).join('')}</feed>`
const link = (href: string, title = '', type = 'rss') => `<link rel="alternate" type="application/${type}+xml" title="${title}" href="${href}">`
const page = (head: string, body = '<p>hi</p>') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
const entry = (n: number) => `<div class="h-entry"><p class="e-content">note ${n}</p><a class="u-url" href="https://a.test/${n}">l</a><time class="dt-published" datetime="2025-12-0${n}T10:00:00Z"></time></div>`
const POSTS = ['https://a.test/1', 'https://a.test/2']

type Answer = string | (() => Response | Promise<Response>)
function setup(site: Record<string, Answer>, over = {}) {
  const fetchFn = vi.fn(async (u: string | URL | Request, _i?: RequestInit) => {
    const a = site[String(u)]
    if (a === undefined) return new Response('<html><body><p>no</p></body></html>', { status: 404 })
    return typeof a === 'string' ? new Response(a) : a()
  })
  const check = createFeedChecker({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isRefused: (u) => u.includes('blocked.test'), ...over })
  return { check, asked: () => fetchFn.mock.calls.map((c) => String(c[0])) }
}
const redirect = (to: string) => () => new Response(null, { status: 301, headers: { location: to } })

test('a feed is a feed, also one without posts', async () => {
  const { check } = setup({ 'https://a.test/f': rss('Ann', POSTS), 'https://a.test/empty': rss('Ann', []) })
  expect(await check('https://a.test/f')).toMatchObject({ kind: 'feed', choice: { url: 'https://a.test/f', format: 'rss', title: 'Ann', posts: 2, newestAt: '2025-12-01T10:00:00.000Z' } })
  expect(await check('https://a.test/empty')).toMatchObject({ kind: 'feed', choice: { posts: 0, newestAt: null } })
})

test('a WordPress page: the feed of posts is picked, the feed of comments never, whatever the order', async () => {
  const { check } = setup({
    'https://a.test/': page(link('/comments/feed/', 'Ann » Flux des commentaires') + link('/feed/', 'Ann » Flux') + link('/atom', 'Ann', 'atom')),
    'https://a.test/comments/feed/': rss('Commentaires', ['https://a.test/1#comment-7', 'https://a.test/2#comment-8']),
    'https://a.test/feed/': rss('Ann', POSTS),
    'https://a.test/atom': atom('Ann', POSTS),
  })
  const r = await check('https://a.test/')
  if (r.kind !== 'choices') throw new Error(r.kind)
  expect(r.choices.map((c) => [new URL(c.url).pathname, c.comments, c.samePosts, c.picked])).toEqual([
    ['/comments/feed/', true, false, false], ['/feed/', false, false, true], ['/atom', false, true, false],
  ])
})

test('a feed of comments typed directly is shown, not subscribed', async () => {
  const { check } = setup({ 'https://a.test/x': rss('X', ['https://a.test/1#comment-7']) })
  expect(await check('https://a.test/x')).toMatchObject({ kind: 'choices', choices: [{ comments: true, picked: false }] })
})

test('a page that names no feed: the usual addresses are tried, and one feed behind two of them is shown once', async () => {
  const { check, asked } = setup({ 'https://a.test/blog': page(''), 'https://a.test/feed/': redirect('https://a.test/rss.xml'), 'https://a.test/rss.xml': rss('Ann', POSTS) })
  const r = await check('https://a.test/blog')
  expect(r).toMatchObject({ kind: 'choices', choices: [{ url: 'https://a.test/feed/', landedOn: 'https://a.test/rss.xml', hops: ['https://a.test/rss.xml'], picked: true }] })
  expect(r.kind === 'choices' && r.choices).toHaveLength(1)
  expect(asked()).toContain('https://a.test/index.xml')
})

test('posts on the page itself: picked without a feed if there are two, offered beside a feed', async () => {
  const bare = setup({ 'https://a.test/': page('', entry(1) + entry(2)), 'https://b.test/': page('', entry(1)) })
  expect(await bare.check('https://a.test/')).toMatchObject({ choices: [{ url: 'https://a.test/', format: 'hfeed', posts: 2, picked: true, reason: null }] })
  expect(await bare.check('https://b.test/')).toMatchObject({ choices: [{ format: 'hfeed', posts: 1, picked: false }] })
  const undated = setup({ 'https://a.test/': page('', '<div class="h-entry"><p class="e-content">x</p></div>') })
  expect(await undated.check('https://a.test/')).toMatchObject({ choices: [{ posts: 1, newestAt: null }] })
  const both = setup({ 'https://a.test/': page(link('/f'), entry(1) + entry(2)), 'https://a.test/f': rss('Ann', POSTS) })
  expect(await both.check('https://a.test/')).toMatchObject({ choices: [{ format: 'rss', picked: true }, { format: 'hfeed', picked: false, samePosts: true }] })
})

test('a feed the page names but nobody can read is listed with its reason', async () => {
  const { check } = setup({ 'https://a.test/': page(link('https://inside.test/f') + link('https://blocked.test/f') + link('/gone') + link('/hop')), 'https://a.test/hop': redirect('https://inside.test/x') })
  const r = await check('https://a.test/')
  if (r.kind !== 'choices') throw new Error(r.kind)
  expect(r.choices.map((c) => [c.reason, c.status, c.picked])).toEqual([['unavailable', null, false], ['unavailable', null, false], ['not_found', 404, false], ['unavailable', null, false]])
})

test('a private address, an unknown name and a blocked feed give one and the same answer, without a request', async () => {
  const { check, asked } = setup({})
  const answers = await Promise.all(['https://inside.test/f', 'https://nowhere.test/f', 'https://blocked.test/f', 'http://localhost/f'].map(check))
  for (const a of answers) expect(a).toEqual({ kind: 'failed', reason: 'unavailable', status: null })
  expect(asked()).toEqual([])
})

const html = (status: number, headers = {}, body = '<html><body><p>no</p></body></html>') => () => new Response(body, { status, headers })
test.each<[string, Answer, string, number | null]>([
  ['Cloudflare asks for a browser', html(403, { 'cf-mitigated': 'challenge', server: 'cloudflare' }), 'cloudflare', 403],
  ['Cloudflare block page', html(403, { server: 'cloudflare' }, '<html><title>Attention Required! | Cloudflare</title></html>'), 'cloudflare', 403],
  ['another bot check behind Cloudflare', html(403, { server: 'cloudflare', 'x-datadome': 'protected' }), 'refused', 403],
  ['login', html(401), 'refused', 401],
  ['gone', html(410), 'not_found', 410],
  ['busy', html(429), 'too_many', 429],
  ['Cloudflare cannot reach the site', html(522, { server: 'cloudflare' }), 'site_error', 522],
  ['a page without a feed', page(''), 'not_a_feed', null],
  ['a loop', redirect('https://a.test/'), 'redirects', null],
  ['a dead connection', () => { throw new Error('ECONNRESET') }, 'no_answer', null],
  ['over the limit', 'x'.repeat(5 * 1024 * 1024 + 1), 'too_large', null],
  ['never answers', () => new Promise<Response>(() => {}), 'timeout', null],
])('%s', async (_n, answer, reason, status) => {
  const { check } = setup({ 'https://a.test/': answer }, { pageMs: 200 })
  expect(await check('https://a.test/')).toEqual({ kind: 'failed', reason, status })
})

test('one slow feed does not lose the others', async () => {
  const { check } = setup({ 'https://a.test/': page(link('/slow') + link('/f')), 'https://a.test/slow': () => new Promise<Response>(() => {}), 'https://a.test/f': rss('Ann', POSTS) }, { pageMs: 200 })
  expect(await check('https://a.test/')).toMatchObject({ choices: [{ reason: 'timeout', picked: false }, { posts: 2, picked: true }] })
})

test('a feed with an odd status is a feed; a page with one is not read for posts', async () => {
  const { check } = setup({ 'https://a.test/f': html(404, {}, rss('Ann', POSTS)), 'https://a.test/p': html(500, {}, page('', entry(1) + entry(2))) })
  expect(await check('https://a.test/f')).toMatchObject({ kind: 'feed' })
  expect(await check('https://a.test/p')).toEqual({ kind: 'failed', reason: 'site_error', status: 500 })
})

test('a long podcast feed over the limit is read as far as it goes', async () => {
  const long = rss('Pod', POSTS).replace('</channel></rss>', item('https://a.test/0', 'Mon, 03 Nov 2025 10:00:00 GMT') + `<!--${'x'.repeat(5 * 1024 * 1024)}--></channel></rss>`)
  expect(await setup({ 'https://a.test/f': long }).check('https://a.test/f')).toMatchObject({ kind: 'feed', choice: { posts: 3 } })
})

test('comment feeds by name or address, when they have no posts yet', () => {
  const f = (url: string, name: string | null) => isCommentFeed({ url, names: [name], items: [] })
  expect([f('https://a.test/comments/feed/', null), f('https://a.test/x', 'Comments for Ann'), f('https://a.test/x', 'Ann » Comments Feed')]).toEqual([true, true, true])
  expect([f('https://a.test/feed/', 'Ann'), f('https://a.test/feed/', 'No Comments')]).toEqual([false, false])
})

test('one check at a time, 30 an hour, and a failed one counts', async () => {
  let now = 0
  const gate = createCheckGate(() => now)
  let release = () => {}
  const first = gate('u', () => new Promise<string>((r) => { release = () => r('ok') }))
  expect(await gate('u', async () => 'no')).toMatchObject({ kind: 'limited' })
  release()
  expect(await first).toBe('ok')
  for (let i = 0; i < 29; i++) await gate('u', async () => { throw new Error('x') }).catch(() => {})
  expect(await gate('u', async () => 'no')).toMatchObject({ kind: 'limited' })
  expect(await gate('other', async () => 'yes')).toBe('yes')
  now = 60 * 60_000
  expect(await gate('u', async () => 'yes')).toBe('yes')
})
```

- [x] **Step 2:** `npm test -w core -- test/check-feed.test.ts` → fails: module missing.
- [x] **Step 3: code.** Changes to the two parsers:

```diff
diff --git a/core/src/domain/discovery.ts b/core/src/domain/discovery.ts
index 32483dd..92a5c1c 100644
--- a/core/src/domain/discovery.ts
+++ b/core/src/domain/discovery.ts
@@ -5,6 +5,7 @@ import type { ParsedItem } from './ingest.ts'
 
 export interface Discovered {
   feedUrl: string | null
+  feeds: { url: string; title: string | null }[]
   hentries: ParsedItem[]
 }
 
@@ -64,18 +65,14 @@ export function discoverFeed(html: string, pageUrl: string): Discovered {
   try {
     parsed = mf2(html, { baseUrl: pageUrl })
   } catch {
-    return { feedUrl: null, hentries: [] }
+    return { feedUrl: null, feeds: [], hentries: [] }
   }
 
   // Autodiscovery: first alternate link whose type is a feed type (rel-urls is
   // populated in document order; hrefs are already absolute against baseUrl).
-  let feedUrl: string | null = null
-  for (const [url, info] of Object.entries(parsed['rel-urls'])) {
-    if (info.rels.includes('alternate') && info.type && FEED_TYPES.has(info.type)) {
-      feedUrl = url
-      break
-    }
-  }
+  const feeds = Object.entries(parsed['rel-urls'])
+    .filter(([, info]) => info.rels.includes('alternate') && info.type && FEED_TYPES.has(info.type))
+    .map(([url, info]) => ({ url, title: info.title?.trim() || null }))
 
   // h-feed: convert to JF2 (which drops implied p-names — H1) and map entries.
   // A typed single entry is always itself, even when it carries children from nested
@@ -99,5 +96,5 @@ export function discoverFeed(html: string, pageUrl: string): Discovered {
       return { ...toParsedItem(e.uid ?? e.url, title, content, e.url ?? null, rawDate, now, ref, undefined, null, null, { author: contextAuthor, snippet: contextSnippet }), uid }
     })
 
-  return { feedUrl, hentries }
+  return { feedUrl: feeds[0]?.url ?? null, feeds, hentries }
 }
diff --git a/core/src/domain/ingest.ts b/core/src/domain/ingest.ts
index 53541e2..d5fe75b 100644
--- a/core/src/domain/ingest.ts
+++ b/core/src/domain/ingest.ts
@@ -79,7 +79,7 @@ function linksToDiscovery(links: ChannelLink[] | undefined): Pick<FeedDiscovery,
 // { value, type } instead of a string.
 export const atomText = (t: { value?: string } | undefined): string | null => t?.value || null
 
-export async function parseFeedWithMeta(body: string): Promise<{ items: ParsedItem[]; discovery: FeedDiscovery; title: string | null }> {
+export async function parseFeedWithMeta(body: string): Promise<{ items: ParsedItem[]; discovery: FeedDiscovery; title: string | null; format: 'rss' | 'atom' | 'json' }> {
   // feedsmith's format detection chokes on a BOM, so strip it first.
   const cleanBody = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body
   const now = new Date().toISOString()
@@ -88,19 +88,19 @@ export async function parseFeedWithMeta(body: string): Promise<{ items: ParsedIt
     const items = (parsed.feed.items ?? []).map((it) =>
       toParsedItem(it.id, it.title ?? null, it.content_html ?? it.content_text ?? '', it.url ?? null, it.date_published ?? '', now, null, undefined, null, it.date_modified ?? null))
     const hubs = (parsed.feed.hubs ?? []).map((h) => h.url).filter((u): u is string => typeof u === 'string')
-    return { items, discovery: { hubs, self: parsed.feed.feed_url ?? null, cloud: null }, title: parsed.feed.title ?? null }
+    return { items, discovery: { hubs, self: parsed.feed.feed_url ?? null, cloud: null }, title: parsed.feed.title ?? null, format: 'json' }
   }
   if (parsed.format === 'atom') {
     const items = (parsed.feed.entries ?? []).map((it) => {
       const url = it.links?.find((l) => l.href && (!l.rel || l.rel === 'alternate'))?.href ?? null
       return toParsedItem(it.id, atomText(it.title), atomText(it.content) ?? atomText(it.summary) ?? '', url, it.published ?? it.updated ?? '', now, itemInReplyTo(it), undefined, null, it.updated ?? null)
     })
-    return { items, discovery: { ...linksToDiscovery(parsed.feed.links), cloud: null }, title: atomText(parsed.feed.title) }
+    return { items, discovery: { ...linksToDiscovery(parsed.feed.links), cloud: null }, title: atomText(parsed.feed.title), format: 'atom' }
   }
   if (parsed.format === 'rdf') {
     const items = (parsed.feed.items ?? []).map((it) =>
       toParsedItem(undefined, it.title ?? null, it.description ?? '', it.link ?? null, it.dc?.dates?.[0] ?? '', now))
-    return { items, discovery: NO_DISCOVERY, title: parsed.feed.title ?? null }
+    return { items, discovery: NO_DISCOVERY, title: parsed.feed.title ?? null, format: 'rss' }
   }
   const items = (parsed.feed.items ?? []).map((it) =>
     toParsedItem(
@@ -122,7 +122,7 @@ export async function parseFeedWithMeta(body: string): Promise<{ items: ParsedIt
   const cloud = c && typeof c.domain === 'string' && typeof c.path === 'string' && c.protocol === 'http-post' && typeof c.port === 'number'
     ? { domain: c.domain, port: c.port, path: c.path, protocol: c.protocol }
     : null
-  return { items, discovery: { ...linksToDiscovery(parsed.feed.atom?.links), cloud }, title: parsed.feed.title ?? null }
+  return { items, discovery: { ...linksToDiscovery(parsed.feed.atom?.links), cloud }, title: parsed.feed.title ?? null, format: 'rss' }
 }
 
 export function parseLinkHeader(header: string | null): { hubs: string[]; self: string | null } {
```

`core/src/domain/check-feed.ts`:

```ts
import { FEED_FETCH_HEADERS, fetchBounded, raceDeadline, readBody, DeadlineError, type FetchCtx } from '../logical/acquisition.ts'
import { fixedWindow } from '../fixed-window.ts'
import { parseFeedWithMeta, type ParsedItem } from './ingest.ts'
import type { LookupFn } from './push-guard.ts'
import { reasonFor, reasonForFailure, type FetchReason } from './fetch-reason.ts'
import { readPage } from './read-page.ts'
import type { Discovered } from './discovery.ts'

// Reads an address before anybody subscribes to it: the feed itself, or the feeds a page has.
// Stores nothing.

export interface FeedChoice {
  url: string // what to subscribe to
  landedOn: string // after redirects
  hops: string[] // every address it was sent on to
  format: 'rss' | 'atom' | 'json' | 'hfeed' | null // null: could not be read
  title: string | null
  posts: number
  newestAt: string | null
  comments: boolean
  samePosts: boolean // as a feed above it
  picked: boolean
  reason: FetchReason | null
  status: number | null
}
export type FeedCheck =
  | { kind: 'feed'; choice: FeedChoice }
  | { kind: 'choices'; choices: FeedChoice[]; more: boolean }
  | { kind: 'failed'; reason: FetchReason; status: number | null }

const MAX_CHOICES = 8
const AT_A_TIME = 3
const GUESSES = ['/feed/', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml']

const COMMENT_ADDRESS = /\/comments\/feed\b|\/feed\/comments\b|\/comments\/?$|comments\.(?:xml|rss|atom)$/i
const COMMENT_NAME = /\bcomments? feed\b|^\s*comments (?:for|on)\b/i

// WordPress names its feed of comments beside the feed of posts, and some sites name only that.
// Its entries link to #comment-… in every language.
export function isCommentFeed(feed: { url: string; names: (string | null)[]; items: Pick<ParsedItem, 'url'>[] }): boolean {
  const toComments = feed.items.filter((i) => i.url?.includes('#comment-')).length
  return (toComments > 0 && toComments * 2 >= feed.items.length)
    || COMMENT_ADDRESS.test(URL.parse(feed.url)?.pathname ?? '')
    || feed.names.some((n) => n !== null && COMMENT_NAME.test(n))
}

type Failed = { reason: FetchReason; status: number | null }
type Loaded = { body: string | null; cut: boolean; res: Response; landedOn: string; hops: string[] }
type Read = Failed | { choice: FeedChoice; links: Set<string> }

export type FeedChecker = (url: string) => Promise<FeedCheck>

export function createFeedChecker({ fetchFn = fetch, lookupFn, isRefused, deadlineMs = 20_000, pageMs = 10_000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isRefused: (url: string) => boolean // removed, blocked or not subscribable: never fetched
  deadlineMs?: number
  pageMs?: number
}): FeedChecker {
  async function load(url: string, signal: AbortSignal): Promise<Failed | Loaded> {
    const ctx: FetchCtx = {
      fetchFn, lookupFn, signal, isTombstoned: isRefused, headers: FEED_FETCH_HEADERS,
      sourceId: 'check', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    }
    try {
      const r = await fetchBounded(url, ctx)
      if (r.kind === 'failure') return { reason: signal.aborted ? 'timeout' : reasonForFailure(r.diagnostic), status: null }
      if (r.kind === 'loop') return { reason: 'redirects', status: null }
      if (r.kind !== 'response') return { reason: 'no_answer', status: null } // a 304 nobody asked for
      return { ...(await readBody(r.res)), res: r.res, landedOn: r.effectiveUrl, hops: r.redirects.map((h) => h.toEvidence) }
    } catch {
      return { reason: signal.aborted ? 'timeout' : 'no_answer', status: null }
    }
  }

  const failed = (reason: FetchReason, res: Response): Failed => ({ reason, status: res.status >= 400 ? res.status : null })

  async function asFeed(url: string, page: Loaded, label: string | null): Promise<Read> {
    if (page.body === null) return failed(reasonFor(page.res, '') ?? 'too_large', page.res)
    const started = new Date().toISOString()
    let feed: Awaited<ReturnType<typeof parseFeedWithMeta>>
    try {
      feed = await parseFeedWithMeta(page.body)
    } catch {
      return failed(reasonFor(page.res, page.body) ?? 'not_a_feed', page.res)
    }
    // A cut feed that lists its oldest posts first: the news is in the part that was not read.
    if (page.cut && (feed.items.length === 0 || feed.items[0].publishedAt < feed.items.at(-1)!.publishedAt)) return failed('too_large', page.res)
    // The parser gives posts without a date the present time.
    const dates = feed.items.map((i) => i.publishedAt).filter((d) => d < started).sort()
    return {
      links: new Set(feed.items.flatMap((i) => i.url ?? [])),
      choice: {
        url, landedOn: page.landedOn, hops: page.hops, format: feed.format, title: feed.title?.trim() || label, posts: feed.items.length, newestAt: dates.at(-1) ?? null,
        comments: isCommentFeed({ url: page.landedOn, names: [label, feed.title], items: feed.items }), samePosts: false, picked: false, reason: null, status: null,
      },
    }
  }

  const blank = (url: string, title: string | null): FeedChoice =>
    ({ url, landedOn: url, hops: [], format: null, title, posts: 0, newestAt: null, comments: false, samePosts: false, picked: false, reason: null, status: null })

  return async (url) => {
    const done = new AbortController()
    const end = Date.now() + deadlineMs
    // The signal stops a request; the race also covers a name lookup, which has none.
    const inTime = (address: string): Promise<Failed | Loaded> => {
      const ms = Math.max(0, Math.min(pageMs, end - Date.now()))
      return raceDeadline(load(address, AbortSignal.any([done.signal, AbortSignal.timeout(ms)])), ms).catch((): Failed => ({ reason: 'timeout', status: null }))
    }
    try {
      const page = await inTime(url)
      if ('reason' in page) return { kind: 'failed', ...page }
      const self = await asFeed(url, page, null)
      if ('choice' in self) return self.choice.comments ? { kind: 'choices', choices: [self.choice], more: false } : { kind: 'feed', choice: self.choice }
      if (self.reason !== 'not_a_feed' || page.body === null) return { kind: 'failed', ...self }

      const started = new Date().toISOString()
      const read: Discovered = await raceDeadline(readPage(page.body, page.landedOn).catch(() => ({ feedUrl: null, feeds: [], hentries: [] })), Math.max(0, end - Date.now()))
      const named = read.feeds.filter((f) => f.url !== page.landedOn && f.url !== url)
      const guessing = named.length === 0
      const wanted = guessing ? GUESSES.map((p) => ({ url: new URL(p, page.landedOn).href, title: null })) : named.slice(0, MAX_CHOICES)

      const found: { choice: FeedChoice; links: Set<string> }[] = new Array(wanted.length)
      let next = 0
      const worker = async (): Promise<void> => {
        for (let i = next++; i < wanted.length; i = next++) {
          const w = wanted[i]
          const got = await inTime(w.url)
          const r = 'reason' in got ? got : await asFeed(w.url, got, w.title)
          found[i] = 'choice' in r ? r : { choice: { ...blank(w.url, w.title), ...r }, links: new Set() }
        }
      }
      await Promise.all(Array.from({ length: AT_A_TIME }, worker))

      const list: typeof found = []
      for (const f of found) {
        if (guessing && f.choice.reason) continue // a guess that is not there is no news
        if (list.some((l) => l.choice.landedOn === f.choice.landedOn)) continue
        list.push(f)
      }
      if (read.hentries.length > 0) {
        const dates = read.hentries.map((h) => h.publishedAt).filter((d) => d < started).sort()
        list.push({
          links: new Set(read.hentries.flatMap((h) => h.url ?? [])),
          choice: { ...blank(url, null), landedOn: page.landedOn, hops: page.hops, format: 'hfeed', posts: read.hentries.length, newestAt: dates.at(-1) ?? null },
        })
      }
      if (list.length === 0) return { kind: 'failed', reason: 'not_a_feed', status: null }

      const posts = list.filter((l) => !l.choice.reason && !l.choice.comments)
      posts.forEach((l, i) => {
        l.choice.samePosts = l.links.size > 0 && posts.slice(0, i).some((above) => [...l.links].filter((x) => above.links.has(x)).length * 2 >= l.links.size)
      })
      const pick = posts.find((l) => l.choice.format !== 'hfeed') ?? posts.find((l) => l.choice.posts > 1)
      if (pick) pick.choice.picked = true
      return { kind: 'choices', choices: list.map((l) => l.choice), more: named.length > MAX_CHOICES }
    } catch (err) {
      return { kind: 'failed', reason: err instanceof DeadlineError ? 'timeout' : 'no_answer', status: null }
    } finally {
      done.abort()
    }
  }
}

// A check makes up to 54 requests to servers a member chose. Slots are never given back.
const HOUR_MS = 60 * 60_000
export type CheckGate = <T>(userId: string, work: () => Promise<T>) => Promise<T | { kind: 'limited'; error: string }>
export function createCheckGate(clock?: () => number): CheckGate {
  const mine = fixedWindow(HOUR_MS, 30, clock)
  const everyone = fixedWindow(HOUR_MS, 200, clock)
  const busy = new Set<string>()
  return async (userId, work) => {
    if (busy.has(userId)) return { kind: 'limited', error: 'RSC is still reading the last address; try again in a moment' }
    if (!mine.take(userId) || !everyone.take()) return { kind: 'limited', error: 'too many addresses checked; try again in an hour' }
    busy.add(userId)
    try {
      return await work()
    } finally {
      busy.delete(userId)
    }
  }
}
```

- [x] **Step 4:** `npm test -w core -- test/check-feed.test.ts test/discovery.test.ts test/ingest.test.ts test/threading.test.ts test/read-page.test.ts` and typecheck pass.
- [x] **Step 5:** commit `feat(core): find the feeds behind an address`.

---

### Task 3: The check inside subscribing

**Files:** modify `core/src/domain/source-repository.ts`, `core/src/storage/source-sqlite.ts`, `core/src/domain/source-service.ts`, `core/src/api/app.ts`, `core/src/api/logical-routes/personal.ts`, `core/src/server.ts`; create `core/test/subscribe-check.test.ts`.

**Consumes:** Task 2. **Produces:** `subscribeByUrl(owner, url, commandId, opts?: { check?: boolean })`; new `SubscribeResult` kinds `{ kind: 'checked'; check: Exclude<FeedCheck, { kind: 'feed' }> }` and `{ kind: 'limited'; error: string }`; `checkInstance(userId, url)`; HTTP `422 { error, reason, status, canForce, choices, more }`, where `reason` is null when `choices` is not empty.

- [x] **Step 1: failing tests.** `core/test/subscribe-check.test.ts`. Build the app as `subscriptions-api.test.ts` does, with `createSourcePlane(repo, null, store, undefined, { check, gate: createCheckGate() })`, `check = createFeedChecker({ fetchFn, lookupFn, isRefused })`, and a `fetchFn` over a `Record<string, () => Response>` like the one in `check-feed.test.ts`. Cover, each as its own test:

```ts
// helper used by all: POST /me/subscriptions with { url, commandId, check? }
test('a feed subscribes at once; a website answers 422 with its feeds and stores nothing')
//   422 body: { reason: null, canForce: false, more: false, choices: [{ url, format: 'rss', picked: true, … }] }
//   and raw `SELECT count(*) FROM remote_sources_v2` is 0
test('check: false saves without a request, with the command id of the refused try')
test.each([true, false])('check: %s: one answer, status and body, for a private address, an unknown name, a blocked, a deleted, a connected feed, another address of a blocked feed, and a person here who is hidden')
//   compare the five JSON bodies with toEqual; all 422 { reason: 'unavailable', status: null, canForce: false, choices: [], more: false }
//   and fetchFn was not called. Then the same command id with a good address works after each of them
test('in a list, another address of a blocked feed looks like a private one: its url stays as the page wrote it')
test('somebody waiting for approval causes no request and no name lookup')   // 403, fetchFn and lookupFn untouched
test('a repeated submit gets its first answer while the site is down')        // second fetchFn throws; still 200/201 with the same sourceId
test('an address that forwards to a feed already here joins that feed, also when that feed is a stop in between')  // A → B → C with B here: one row, subscription on B
test('a choice that forwards to a feed already here carries that feed\'s address')
test('an address that a stranger\'s feed forwards to is not theirs: following it does not join them, and blocking them does not refuse it')
test('an address without https:// is taken as https, with the same command as the full one')
test('a timeout may be forced, a 404 may not')                                 // canForce true / false
test('the 31st check in an hour answers 429')
test('an OPML import counts everything it could not subscribe to in one number')
test('Add instance refuses a page and names its feeds; a feed connects; an instance already here answers as before')
test('the ops route and /admin-api/sources make no request')
```

Write each body in full, in the style of `subscriptions-api.test.ts`; assert on the database, not only on the status.

- [x] **Step 2:** run it → fails.
- [x] **Step 3: code.** `source-repository.ts`, in `SourceRepository`:

```ts
  // The source that owns an address, by its own or by one it moved to within its site.
  sourceAt(url: string): { id: string; canonicalUrl: string; subscribable: boolean } | null
  // What a command already answered, without doing anything.
  peekCommand<T>(command: CommandEnvelope): LedgerCheck<T>
```

`source-sqlite.ts`:

```ts
  // The module's sourceAt() finds it: the same feed that subscribing and OPML find.
  sourceAt(url: string): { id: string; canonicalUrl: string; subscribable: boolean } | null {
    const s = sourceAt(this.raw, url)
    if (!s) return null
    const federated = this.raw.prepare(`SELECT 1 FROM federation_relationships_v2 WHERE source_id = ?`).get(s.id) !== undefined
    return { id: s.id, canonicalUrl: s.canonical_url, subscribable: s.governance !== 'blocked' && s.attribution_mode === 'single_publisher' && !federated }
  }

  peekCommand<T>(command: CommandEnvelope): LedgerCheck<T> {
    return checkCommand<T>(this.raw, command)
  }
```

`source-service.ts`: `export interface FeedCheckTools { check: FeedChecker; gate: CheckGate }`, as a last optional parameter `tools` of `createSourceService` and `createSourcePlane`. Without it nothing is checked, which is what the existing tests rely on. Inside `createSourceService`:

```ts
  const UNAVAILABLE = { kind: 'checked', check: { kind: 'failed', reason: 'unavailable', status: null } } as const
  // The feed here that an address was sent on to. The poller stops at the first such stop,
  // so an address saved in front of it would never bring anything.
  const ownerOf = (choice: FeedChoice) => choice.hops.map((h) => repo.sources.sourceAt(h)).find((o) => o !== null) ?? null
  const asOwner = (choice: FeedChoice): FeedChoice => ({ ...choice, url: ownerOf(choice)?.canonicalUrl ?? choice.url })
  // A refused choice keeps the address the page wrote: a changed one would show that RSC knows it.
  const withOwners = (check: Exclude<FeedCheck, { kind: 'feed' }>): typeof check =>
    check.kind === 'failed' ? check : { ...check, choices: check.choices.map((c) => (c.reason ? c : asOwner(c))) }
  // Every way of not taking an address is one answer, with or without a check.
  const settle = (r: SubscribeResult): SubscribeResult =>
    tools && (r.kind === 'unavailable' || r.kind === 'not_subscribable') ? UNAVAILABLE : r
```

In the local half of `subscribeByUrl`, the return for a hidden person becomes `settle({ kind: 'unavailable' })`. The remote half:

```ts
      const canonicalUrl = normalizeSourceUrl(typedAddress(url) ?? url) // "ma.tt"
      // The fingerprint is of what was typed, so a repeat replays even when the feed is saved
      // under the address of another source.
      const command = { actorScope: 'owner' as const, actorId: owner.id, commandId, requestFingerprint: fingerprintRequest([OPERATION, canonicalUrl]) }
      const before = repo.sources.peekCommand<SubscribeResult>(command)
      if (before.kind === 'replay') return settle(before.result)
      if (before.kind === 'conflict') return { kind: 'conflict' }
      const guard = await checkCallbackUrl(canonicalUrl, lookupFn)
      if (!guard.ok || isTombstoned?.(canonicalUrl)) return settle({ kind: 'unavailable' })
      // Before anything is stored: an answer kept for a blocked feed only would show in a reused command id.
      if (tools && repo.sources.sourceAt(canonicalUrl)?.subscribable === false) return UNAVAILABLE
      let target = canonicalUrl
      if (tools && opts.check !== false) {
        const r = await tools.gate(owner.id, () => tools.check(canonicalUrl))
        if (r.kind === 'limited') return r
        if (r.kind !== 'feed') return { kind: 'checked', check: withOwners(r) }
        target = asOwner(r.choice).url
      }
      const cap = Number((await repo.getSetting('max_subs_per_user')) ?? '500')
      return settle(await repo.sources.resolveAndSubscribeSource({ command, ownerId: owner.id, canonicalUrl: target, cap, now }))
```

`importOpml` returns `notSubscribable` added to `unavailable`, and 0 for itself, for the same reason; update the tests that pin the two numbers.

`checkInstance`, also in the interface:

```ts
    // Null: go on and connect. An address RSC already knows gets the answer connecting gives.
    async checkInstance(userId: string, url: string) {
      if (!tools) return null
      const canonicalUrl = normalizeSourceUrl(url)
      if (isTombstoned?.(canonicalUrl) || repo.sources.sourceAt(canonicalUrl)) return null
      const r = await tools.gate(userId, () => tools.check(canonicalUrl))
      return r.kind === 'feed' ? null : r.kind === 'limited' ? r : { kind: 'checked' as const, check: withOwners(r) }
    },
```

`app.ts`, exported beside `NEUTRAL_UNAVAILABLE` and used by both subscribe routes and by Add instance:

```ts
// Why nothing was subscribed. The reason is a code; web writes the sentence.
export function checkedAnswer(c: Context, r: { kind: 'checked'; check: Exclude<FeedCheck, { kind: 'feed' }> } | { kind: 'limited'; error: string }): Response {
  if (r.kind === 'limited') return c.json({ error: r.error }, 429)
  const { check } = r
  return check.kind === 'failed'
    ? c.json({ error: 'this address cannot be subscribed to', reason: check.reason, status: check.status, canForce: MAY_PASS.has(check.reason), choices: [], more: false }, 422)
    : c.json({ error: 'choose a feed', reason: null, status: null, canForce: false, choices: check.choices.map(({ landedOn: _, hops: __, ...choice }) => choice), more: check.more }, 422)
}
```

Both subscribe routes: `if (body.check !== undefined && typeof body.check !== 'boolean') return c.json({ error: 'check invalid' }, 400)`, pass `{ check: body.check !== false }`, and `case 'checked': case 'limited': return checkedAnswer(c, result)`. Add instance:

```ts
  app.post('/admin/sources', jsonWrite, async (c) => {
    const body = await readJsonBody(c)
    const { id } = c.get('coreUser')
    if (body && isString(body.url, 1, 2048)) {
      const refused = await v2.checkInstance(id, body.url).catch((err) => { if (isBadSourceUrl(err)) return null; throw err })
      if (refused) return checkedAnswer(c, refused)
    }
    return establishFederation(c, id, 'administrator', v2) // Hono keeps the parsed body
  })
```

`server.ts`:

```ts
const checker = createFeedChecker({ isRefused: (url) => logicalStore.isTombstoned(url) || repo.sources.sourceAt(url)?.subscribable === false })
const sources = createSourcePlane(repo, config.publicUrl, logicalStore, readPeers, { check: checker, gate: createCheckGate() })
```

- [x] **Step 4:** whole core suite and typecheck pass.
- [x] **Step 5:** commit `feat(core): check an address before subscribing to it`.

---

### Task 4: What is wrong with a feed, and finding it again

**Files:** modify `core/src/logical/fetch-history.ts`, `core/test/fetch-history.test.ts`, `core/src/domain/types.ts`, `source-repository.ts`, `core/src/storage/source-sqlite.ts`, `core/src/domain/source-service.ts`, `core/src/api/app.ts`; create `core/test/feed-problem.test.ts`.

**Produces:** `SourceProblem = { reason: FetchReason | 'forwards' | null; status: number | null; lastReadAt: string | null }` (`reason: null`: failed before reasons were recorded); optional `problem` on `OwnerSourceFollow` and on `SourceSummary`; `POST /me/subscriptions/:sourceId/find` → `200 { works: true }`, the 422 and 429 of Task 3, 403 while waiting for approval, or 404. One find can take two checks: up to 40 seconds and 18 addresses on one of the 30 slots.

- [x] **Step 1: failing tests.** `core/test/feed-problem.test.ts`, seeding `acquisition_runs_v2` and `source_health_v2` directly as `logical-scheduler.test.ts:462` does. Each its own test, written in full:

```ts
test('no problem after 1 or 2 failures of a feed that was read before; one after 3')
test('a feed never read has a problem after its first failure, with lastReadAt null')
test('the status comes from "HTTP 403"; other diagnostic text never leaves core')  // JSON.stringify(view) must not contain 'private'
test('an interrupted run is passed over for the failed one before it')
test('an old failure category gives reason null')
test('a pushed document, a policy change or a check of an author after a failure does not hide its reason')
test('a newest run that ended in redirect_conflict gives "forwards", although health calls it a success, with the date it was last really read')
test('redirect_conflict with a blocked or a connected feed gives "unavailable", like a private address')
test('the newest failed run is not pruned')   // in fetch-history.test.ts
test('GET /users/:handle/follows of another person has no "problem" key')
test('find: the same address works → works: true, consecutive_failures 0, nothing subscribed')
test('find: the address fails, the front page names a feed → 422 with that feed')
test('find: both fail → the reason of the feed address, not of the front page')
test('find: forwards to a feed here → 422 with that one feed, picked')
test('find: a page followed for its own posts, and a feed of comments, work again too')
test('find: the feed is on the front page itself → one check, not two')
test('find: somebody waiting for approval → 403 without a request')
test('find: a feed I do not follow → 404 without a request')
```

- [x] **Step 2:** run → fails.
- [x] **Step 3: code.** `source-sqlite.ts`:

```ts
  // What a member is told about a feed that brings nothing. Health decides whether; the newest
  // failed run says why. Runs cut off by a restart say nothing about the feed.
  private problemFor(sourceId: string): SourceProblem | null {
    const newest = this.raw.prepare(
      `SELECT id, outcome FROM acquisition_runs_v2
       WHERE source_id = ? AND status = 'terminal' AND failure_category IS NOT 'interrupted' ORDER BY started_at DESC, id DESC LIMIT 1`,
    ).get(sourceId) as { id: string; outcome: string } | undefined
    if (newest?.outcome === 'redirect_conflict') {
      const landed = this.raw.prepare(`SELECT json_extract(evidence_json, '$.collidedUrl') FROM acquisition_findings_v2 WHERE run_id = ? AND kind = 'redirect_ownership_conflict'`)
        .pluck().get(newest.id) as string | undefined
      // Health counts this outcome as a success, so its date is no help.
      const lastReadAt = (this.raw.prepare(`SELECT max(completed_at) FROM acquisition_runs_v2 WHERE source_id = ? AND outcome IN ('parsed', 'completed_truncated')`).pluck().get(sourceId) as string | null) ?? null
      return { reason: landed && this.sourceAt(landed)?.subscribable ? 'forwards' : 'unavailable', status: null, lastReadAt }
    }
    const h = this.raw.prepare(`SELECT last_success_at AS lastReadAt, consecutive_failures AS failures FROM source_health_v2 WHERE source_id = ?`)
      .get(sourceId) as { lastReadAt: string | null; failures: number } | undefined
    if (!h || h.failures < (h.lastReadAt ? 3 : 1)) return null
    const run = this.raw.prepare(
      `SELECT failure_category AS category, diagnostic FROM acquisition_runs_v2
       WHERE source_id = ? AND outcome = 'operational_failure' AND failure_category IS NOT 'interrupted' ORDER BY started_at DESC, id DESC LIMIT 1`,
    ).get(sourceId) as { category: string | null; diagnostic: string | null } | undefined
    const status = /^HTTP (\d{3})$/.exec(run?.diagnostic ?? '')?.[1]
    return { reason: isFetchReason(run?.category) ? run.category : null, status: status ? Number(status) : null, lastReadAt: h.lastReadAt }
  }

  resetFailures(sourceId: string): void {
    this.raw.prepare(`UPDATE source_health_v2 SET consecutive_failures = 0 WHERE source_id = ?`).run(sourceId)
  }
```

In `ownerFollowing`, for active subscriptions only, and in `summaryOf`: `...(problem && { problem })`, so the key is absent when there is none. `publicFollowing` stays as it is.

`fetch-history.ts`: one more kept run in `pruneFetchHistory`, and its comment: `AND r.id IS NOT (${newest} AND outcome = 'operational_failure' AND failure_category IS NOT 'interrupted' ORDER BY started_at DESC, id DESC LIMIT 1)`.

`source-service.ts`:

```ts
    async findAgain(ownerId: string, sourceId: string) {
      if (!repo.people.isVisible(ownerId)) return { kind: 'waiting' as const }
      const mine = (await repo.sources.ownerFollowing(ownerId)).sourceSubscriptions.find((s) => s.sourceId === sourceId)
      if (!mine || !tools) return { kind: 'unknown' as const }
      const { url } = mine
      const answer = (check: Exclude<FeedCheck, { kind: 'feed' }>) => ({ kind: 'checked' as const, check: withOwners(check) })
      const only = (choice: FeedChoice) => answer({ kind: 'choices', choices: [{ ...choice, picked: true }], more: false })
      const isMine = (choice: FeedChoice) => choice.url === url && !choice.reason && (ownerOf(choice)?.id ?? sourceId) === sourceId
      return tools.gate(ownerId, async () => {
        const first = await tools.check(url)
        // A page followed for its own posts, or a feed of comments, comes back as a list.
        const found = first.kind === 'feed' ? [first.choice] : first.kind === 'choices' ? first.choices : []
        if (found.some(isMine)) {
          repo.sources.resetFailures(sourceId)
          return { kind: 'works' as const }
        }
        if (first.kind === 'feed') return only(first.choice)
        const front = new URL('/', url).href
        if (first.kind === 'choices' || front === url) return answer(first)
        const home = await tools.check(front)
        return home.kind === 'feed' ? only(home.choice) : answer(home.kind === 'choices' ? home : first)
      })
    },
```

Route in `app.ts`, beside the DELETE: `app.post('/me/subscriptions/:sourceId/find', authed, registeredOnly(), …)`; `waiting` → 403 `NOT_YET`, `unknown` → 404 `{ error: 'unknown subscription' }`, `works` → `{ works: true }`, else `checkedAnswer`.

- [x] **Step 4:** whole core suite and typecheck pass. Tests that compare a whole summary may only change where a seeded source really failed.
- [x] **Step 5:** commit `feat(core): say what is wrong with a feed, and find it again`.

---

### Task 5: The list and the reasons when subscribing (web)

**Files:** create `web/src/lib/feed-reasons.ts`, `web/src/lib/feed-reasons.test.ts`, `web/src/lib/FeedChoices.svelte`, `web/src/lib/FeedChoices.test.ts`; modify `web/src/lib/api.ts`, `web/src/lib/types.ts`, `web/src/routes/+page.server.ts`, `web/src/routes/+page.svelte`, `web/src/routes/+layout.svelte` (the mobile subscribe form), `web/src/routes/page.actions.test.ts`, `page.render.test.ts`.

**Produces:** `reasonText(reason, status)`; types `FeedChoice`, `FeedAnswer = { reason: string | null; status: number | null; canForce: boolean; choices: FeedChoice[]; more: boolean }`; `subscribeToSource(f, { url, commandId, check? })` with the new outcome `{ kind: 'answer'; answer: FeedAnswer }`; `subscribePicked(f, urls, commandId)` in `web/src/lib/server/subscribe-picked.ts` → `{ url: string; error: string | null; pending: boolean }[]`; `<FeedChoices answer url commandId action sourceId? />`.

- [x] **Step 1: sentences, test first.** The test asserts every code of the spec's table in section 2 word for word, `forwards`, `null` and an unknown code. Code:

```ts
// Core sends a code; these are the words. One list for subscribing, the following page and Admin.
const TEXT: Record<string, (status: string) => string> = {
	cloudflare: () => "This site uses Cloudflare to block automated readers. RSC can't read it.",
	refused: (s) => `The site refused RSC${s}.`,
	not_found: (s) => `There is nothing at this address${s}.`,
	not_a_feed: () => 'This is a web page, and RSC found no feed on it.',
	too_large: () => 'This feed is too large for RSC.',
	redirects: () => 'The address forwards too often, or in circles.',
	too_many: (s) => `The site asks RSC to come back later${s}.`,
	site_error: (s) => `The site has a problem${s}.`,
	timeout: () => 'The site took too long to answer.',
	no_answer: () => 'The site did not answer.',
	unavailable: () => "RSC can't subscribe to this address. Either nothing is there, or this RSC site does not take it.",
	forwards: () => 'This address forwards to a feed that is already here.'
}
export const reasonText = (reason: string | null, status: number | null): string =>
	(reason && Object.hasOwn(TEXT, reason) ? TEXT[reason] : () => 'RSC could not read this feed.')(status ? ` (error ${status})` : '')
```

- [x] **Step 2: api and actions, tests first** (`page.actions.test.ts`): a 422 with choices makes `subscribe` return `fail(422, { answer, url })`; `subscribePicked` posts each ticked address with `check: false`; the same form gives the same command ids whatever else is ticked; one success redirects to `/?tab=personal&sub=added`; a mix returns the outcome of each; a 422 for a ticked address counts as failed, with its sentence; nothing ticked returns "Tick at least one feed.".

`api.ts`: in `subscribeToSource`, before the generic error: `if (res.status === 422) { const { error: _, ...answer } = await res.json(); return { kind: 'answer', answer } }`.

`web/src/lib/server/subscribe-picked.ts`:

```ts
import { createHash } from 'node:crypto'
import { subscribeToSource } from '#lib/api.ts'
import { reasonText } from '#lib/feed-reasons.ts'

// One command per address, from the form's id: sending the form twice does nothing twice,
// also when other boxes were ticked the second time.
const idFor = (commandId: string, url: string) => `${commandId.slice(0, 100)}:${createHash('sha256').update(url).digest('hex')}`

export async function subscribePicked(f: typeof fetch, urls: string[], commandId: string) {
	const results: { url: string; error: string | null; pending: boolean }[] = []
	for (const url of new Set(urls)) {
		try {
			const r = await subscribeToSource(f, { url, commandId: idFor(commandId, url), check: false })
			results.push(r.kind === 'answer'
				? { url, error: reasonText(r.answer.reason, r.answer.status), pending: false }
				: { url, error: null, pending: r.kind === 'pending' })
		} catch (err) {
			results.push({ url, error: err instanceof Error ? err.message : 'subscribe failed', pending: false })
		}
	}
	return results
}
```

`+page.server.ts` action `subscribePicked`: read `url` with `getAll`, mint a command id if missing, answer as the tests say. "Subscribe anyway" is the same action with one hidden `url`.

- [x] **Step 3: component, render test first.** `FeedChoices.svelte` is one `<form method="POST">` with a `<fieldset>`: legend "`<host>` has N feeds" ("has a feed" for one); per choice a label with checkbox `name="url"`, title (h-feed: "Posts on the page"), format (RSS, Atom, JSON, h-feed), "25 posts", "newest" with `RelativeTime`; the notes "Same posts as a feed above. Ticking both shows each post twice." and "Comments, not posts."; an unreadable one has `disabled` and its `reasonText`; `more` adds "This page names more feeds. RSC read the first 8.". Without choices it shows `reasonText`, and with `canForce` a form with the button **Subscribe anyway**. Titles are strangers' text: `{title}`, never `{@html}`; addresses are shown as text. Minimum 44 px targets, labels tied to boxes, `role="alert"` on a reason and `role="status"` on the list.
- [x] **Step 4:** show it on the home page above the timeline when `form?.answer`, with the address put back into the subscribe fields, which become `type="text" inputmode="url" autocapitalize="none" spellcheck="false"` (a browser refuses `ma.tt` in a `type="url"` field) with the placeholder `their-site.com`: `form?.url` on the page, `page.form?.url` in the layout, which gets no `form` prop; per-address outcomes as the `bulk-outcomes` list Admin uses.
- [x] **Step 5:** `npm test -w web && npm run check -w web`, commit `feat(web): choose a feed, or read why not`.

---

### Task 6: Feeds that stopped working (web)

**Files:** modify `web/src/lib/types.ts`, `web/src/lib/api.ts`, `web/src/routes/u/[handle]/following/+page.server.ts`, `+page.svelte`, its two tests, `web/src/lib/admin-types.ts`, `web/src/lib/SourceAdmin.svelte`, `web/src/lib/server/admin-sources.ts`.

**Consumes:** Tasks 4 and 5. **Produces:** `findFeedAgain(f, sourceId)` → `{ works: true } | { answer: FeedAnswer }`; actions `find` and `replace`.

- [x] **Step 1: failing tests.** Render: the owner's row with a problem says "not working" and has a `<details>` "Details" with the sentence, "Last read on 12 December 2026" or "Never read", **Find the feed again** and **Unsubscribe**; a row without one is unchanged; a visitor's page has none of it even if a problem were in the data. Actions: `find` returns `{ sourceId, works }` or `fail(422, { sourceId, answer })`; `replace` subscribes to the ticked ones first, and unsubscribes the old one only if at least one worked and its own address is not ticked; if all fail the old one stays.
- [x] **Step 2:** `ownerRows` carries `problem`; `publicRows` does not. The `FollowRow` source variant gains `problem?: SourceProblem`. The state cell reads "not working" and holds the details; `form.sourceId === row.sourceId` puts the answer under its row, as `<FeedChoices … action="?/replace" sourceId>` with the sentence "Old posts may go. The new feed brings those it still has." If it works again: "This feed works again. New posts arrive with the next round."
- [x] **Step 3:** the import message ends with "Feeds that cannot be read show here after their first round."
- [x] **Step 4: Admin.** `SourceAdmin.svelte`: under the facts, `{#if d.problem}<p class="notice">{reasonText(d.problem.reason, d.problem.status)}</p>{/if}`. In `admin-sources.ts`, `post()` turns a 422 into a sentence: `reasonText(...)`, or for choices "This is a web page. Its feeds: <addresses, comma separated>".
- [x] **Step 5:** web suite and check pass, commit `feat(web): say why a feed stopped, and find it again`.

---

### Task 7: Documentation and the whole journey

- [x] **Step 1:** `docs/guide/using.md` (a website's address works; the list; "not working" and Details), `docs/guide/operate.md` ("A feed brings no posts": the reasons), `docs/guide/admin.md` (Add instance checks the address), `API.md` (422, 429, `check`), `RUNNING.md` ("Feed discovery" as built, limits), `docs/superpowers/ideas.md` (mark both entries done), the spec's status line (built).
- [x] **Step 2:** build the production stack in a copy, as in `docs/guide/install-docker.md`, on its own port. In a browser as a new, approved member: `https://ma.tt/` (feed ticked, comments labelled), `https://www.404media.co/` (posts arrive), `https://www.udemy.com/` (Cloudflare), `https://example.com/` (no feed), `http://localhost/` and an unknown name (same sentence), an OPML file with one dead feed, *Find the feed again*, *Unsubscribe*; Add instance with a page. Again with JavaScript off. At 400 px and 1200 px, light and dark. `/healthz` stays under a second during a check.
- [x] **Step 3:** both suites, both type checks, `ponytail-review` on the diff, a whole-branch review, `graphify update .`.
- [x] **Step 4:** commit `docs: subscribing explained`.
