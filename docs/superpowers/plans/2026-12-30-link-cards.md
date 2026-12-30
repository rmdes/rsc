# Link cards: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A post that points to a page shows picture and first words of that page, read once by RSC in the background.

Reviewed 2026-12-30 by running the code of Tasks 1–3 in a scratch copy; rev 2 holds the fixes.

**Architecture:** A pure rule picks the page of a post. Creating a post queues a row in `link_cards`; one worker reads the page with the reader of reply cards and writes the result into the same row. The projected item carries it as `linkCard`, and `PageCard.svelte` draws it below the text. Switches for the site, a feed, a post and a reader.

**Tech stack:** Hono, better-sqlite3, parse5, Takumi (`squarePicture`), SvelteKit 3 / Svelte 5. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-link-cards-design.md` rev 2. Read it before any task.

## Global constraints

- Core runs on Node's type stripping: **no TypeScript parameter properties**; imports end in `.ts`.
- `microformats-parser`, `hcard.ts` and `page-card.ts` load **only in the page thread** (type imports are fine).
- Strangers' words are plain text: never `{@html}`, never markdown. `{@html}` stays in `PostBody.svelte` alone.
- Limits: a day, 50 pages for a feed, 400 for all feeds, 50 for a member, 100 for all posts written here; an hour, 30 from one site (`countingHost`). Text under 500 characters. Pictures 256×256 JPEG, `max-age=600`, kept 90 days.
- **No journal entry** is written for a card. No microformats on it. Feeds and the firehose carry nothing of it.
- Nothing is read for what an anonymous visitor cannot see, and never a page of this site.
- Every request goes through `createPageFetcher`/`createPhotoFetcher`.
- Everything in the switches works without JavaScript. Colours only as `--color-*`. UI tasks load `ui-ux-pro-max:ui-ux-pro-max` and follow `design-system/rsc/MASTER.md`; core HTTP tasks the `hono` skill; Svelte tasks the `svelte-skills`.
- Comments and documents in plain English, short; no attribution lines in commits; stage explicit paths.
- Core tests alone: `cd core && npx vitest run --maxWorkers=6`, and `npx tsc --noEmit`; web `npx vitest run` and `npm run check`.
- Migration: the next free number (34 if `MIGRATIONS` ends at 33). Another session works on subscribing (`web/src/routes/+page.svelte`, `+layout.svelte`, `SourceAdmin.svelte`, `acquisition.ts`): merge `origin/main` before Tasks 2 and 5.

## Files

| File | Job |
|---|---|
| `core/src/link-cards/pick.ts` (new) | which page a post points to; whether a card adds something |
| `core/src/link-cards/store.ts` (new) | the three tables, queue and result |
| `core/src/link-cards/worker.ts` (new) | reads one page at a time |
| `core/src/link-cards/routes.ts` (new) | picture, removal, switches |
| `web/src/lib/LinkCard.svelte` (new) | when and how the card stands under a post |

---

### Task 1: The rule

**Files:** Create `core/src/link-cards/pick.ts`, `core/test/link-cards-pick.test.ts`. Modify `core/src/domain/page-lookup.ts` (export the oEmbed step), `core/src/webmentions/send.ts` (`linksIn` may tell a link's text).

**Interfaces — Produces:**
```ts
export type LinkKind = 'own' | 'link'
export interface Pick { kind: LinkKind; asked: string }
export function firstLink(html: string, notOn: (string | null)[]): string | null // HTML → address; notOn: sites as siteOf gives them
export function pickPage(item: LogicalItemDto, publicUrl: string | null): Pick | null
export interface Said { title: string | null; summary: string | null; picture: boolean }
export function worthShowing(kind: LinkKind, item: LogicalItemDto, page: Said): { title: string | null; summary: string | null } | null
// page-lookup.ts
export async function askOembed(fetchJson: (url: string) => Promise<PageAnswer>, address: string): Promise<{ author: { name: string; url: string | null } | null; title: string | null; picture: string | null }>
```

- [ ] **Step 1: Failing tests**, one per line of spec §1, with `dto()` from `test/dto-helper.ts` (`origin: 'remote'`, `permalink`, `content`):

```ts
const news = (over = {}) => dto({ origin: 'remote', title: 'Bridge reopens', permalink: 'https://news.test/bridge', content: '<a href="https://news.test/bridge">Article</a> · <a href="https://talk.test/1">Comments</a>', ...over })
const note = (content: string, over = {}) => dto({ origin: 'remote', title: null, permalink: 'https://jane.test/1', content, ...over })
const US = 'https://rsc.test'
test('a titled post points to its own page', () => { expect(pickPage(news(), US)).toEqual({ kind: 'own', asked: 'https://news.test/bridge' }) })
test.each([
  ['500 characters', { content: `<p>${'x'.repeat(500)}</p>` }],
  ['a picture', { content: '<img src="https://news.test/a.jpg">' }],
  ['a picture among its enclosures', { enclosures: [{ url: 'https://news.test/a.jpg', mimeType: 'image/jpeg', title: null, sizeBytes: null, durationSeconds: null }] }],
  ['no address', { permalink: null }],
  ['an address here', { permalink: 'https://www.rsc.test/post/1' }],
])('a titled post with %s gets none', (_n, over) => { expect(pickPage(news(over), US)).toBeNull() })
test.each(['<img src="/p" width="1" height="1">', '<img height=\'16\' src=x>', '<img alt="" width=20 src="https://s.w.org/images/core/emoji/x.png">', '<img src="https://s.w.org/x.png" class="wp-smiley" style="height: 1em; max-height: 1em;" />', '<img src="/p" style="width:1px;height:1px">'])('a counting pixel or emoji is no picture: %s', (img) => {
  expect(pickPage(news({ content: `Text ${img}` }), US)?.kind).toBe('own')
})
test.each(['<img src="https://news.test/p.jpg?width=20">', '<img data-width="1" width="640" src=x>'])('a picture is one: %s', (img) => {
  expect(pickPage(news({ content: `Text ${img}` }), US)).toBeNull()
})
test('an audio episode keeps its page', () => { /* enclosure audio/mpeg → own */ })
test('a post without a title points to its first link elsewhere', () => {
  const c = '<a href="https://social.test/@ann" class="u-url mention">@<span>ann</span></a> <a href="https://social.test/tags/x">#x</a> <a href="https://jane.test/2">mine</a> <a href="https://rsc.test/post/9">here</a> <a href="https://x.test/cat.JPG?w=1">cat</a> <a href="https://x.test/a.pdf">pdf</a> <a href="https://garden.test/ferns#a">ferns</a> <a href="https://later.test/">x</a>'
  expect(pickPage(note(c), US)).toEqual({ kind: 'link', asked: 'https://garden.test/ferns' })
})
test('a post written here: markdown, mentions left out, no replies to pages', () => { /* origin local, content '[@ann](https://o.test/u/ann) see https://garden.test/ferns' → link; pageCard or replyAddress without parent → null */ })
test('no link, only text', () => { expect(pickPage(note('<p>Hi</p>'), US)).toBeNull() })
test.each(['<img '.repeat(200_000), '<a href="'.repeat(100_000), '<b>'.repeat(300_000)])('huge and hostile text costs little', (content) => {
  const t = performance.now(); pickPage(news({ content }), US); pickPage(note(content), US); expect(performance.now() - t).toBeLessThan(100)
})

const page = (over = {}) => ({ title: 'T', summary: 'S', picture: true, ...over })
test('own: a picture, or a summary that says more; never the title', () => {
  const item = news({ content: 'The crossing was closed since […]' })
  expect(worthShowing('own', item, page())).toEqual({ title: null, summary: 'S' })
  expect(worthShowing('own', item, page({ summary: 'The crossing was closed since a freighter struck it.' }))).toEqual({ title: null, summary: 'The crossing was closed since a freighter struck it.' })
  expect(worthShowing('own', item, page({ summary: 'The crossing was…' }))).toEqual({ title: null, summary: null })
  expect(worthShowing('own', item, page({ summary: null, picture: false }))).toBeNull()
  const curled = news({ content: '<p>It&rsquo;s been &ldquo;closed&rdquo; since [&hellip;]</p>' })
  expect(worthShowing('own', curled, page({ summary: 'It\'s been "closed"…' }))).toEqual({ title: null, summary: null })
})
test('link: a title or a summary', () => {
  expect(worthShowing('link', note('x'), page({ picture: false }))).toEqual({ title: 'T', summary: 'S' })
  expect(worthShowing('link', note('x'), page({ title: null, summary: null }))).toBeNull()
})
```
Write out the two sketched ones. Spec wording for the comparison: neither is the beginning of the other. A page summary that **continues** the post's cut text says more, so it stays; one that the post already contains goes. Correct the spec sentence accordingly in this task's commit ("is dropped if the post's text begins with it").

- [ ] **Step 2:** run → FAIL (no module).

- [ ] **Step 3: `pick.ts`:**

```ts
// Which page a post points to, and whether a card says more than the post (spec
// 2026-12-30-link-cards §1). No network, no database.
import { plaintext } from '@rsc/render/src/plaintext.ts'
import { renderPostHtml, sanitize } from '@rsc/render/src/render.ts'
import type { LogicalItemDto } from '../logical/types.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import { linksIn } from '../webmentions/send.ts'

export type LinkKind = 'own' | 'link'
export interface Pick { kind: LinkKind; asked: string }

const SHORT = 500
const ENOUGH = 50_000 // characters of a stranger's HTML to look at
const FILE = /\.(?:jpe?g|png|gif|webp|avif|svg|bmp|mp3|m4a|ogg|oga|opus|wav|flac|mp4|m4v|webm|mov|avi|mkv|pdf|epub|zip|gz|tgz|rar|7z|dmg|exe)$/i
// Attributes and styles that make a picture at most 32px: counting pixels, emoji. Not what
// stands inside an address (?width=20) or in data-width.
const SMALL = /[\s"';](?:width|height)\s*(?:=\s*["']?\s*(?:[0-2]?\d|3[0-2])(?:px)?\s*(?=["'\s/>])|:\s*(?:(?:[0-2]?\d|3[0-2])(?:\.\d+)?px|[0-2](?:\.\d+)?em)\s*(?=[;"'!\s]))/i

export function firstLink(html: string, notOn: (string | null)[]): string | null {
  for (const { href, text } of linksIn(html, true)) {
    const u = webUrl(href)
    if (!u || /^[@#]/.test(text) || FILE.test(u.pathname) || notOn.includes(siteOf(u.href))) continue
    return u.href
  }
  return null
}

const siteOrNull = (address: string | null): string | null => (address ? siteOf(address) || null : null)

export function pickPage(item: LogicalItemDto, publicUrl: string | null): Pick | null {
  const local = item.origin === 'local', us = siteOrNull(publicUrl)
  if (local && !item.parentLogicalItemId && item.replyAddress) return null // the page it answers is its card
  const raw = (item.content ?? '').slice(0, ENOUGH)
  if (item.title) {
    const own = webUrl(item.permalink)?.href ?? null
    if (local || !own || siteOf(own) === us) return null
    const pictured = (raw.match(/<img\b[^<>]*>/gi) ?? []).some((img) => !SMALL.test(img))
      || item.enclosures.some((e) => /^(?:image|video)\//i.test(e.mimeType ?? ''))
    return pictured || plaintext(raw).length >= SHORT ? null : { kind: 'own', asked: own }
  }
  // A stranger's markdown is never rendered here: it can take a second.
  const html = local ? renderPostHtml({ content: item.content ?? '', source: 'local' }) : sanitize(raw)
  const asked = firstLink(html, [us, local ? null : siteOrNull(item.permalink)])
  return asked === null ? null : { kind: 'link', asked }
}

// Without the mark of a cut, and with plain quotes: WordPress curls them in one place only.
const start = (s: string): string => s.replace(/\s*(?:…|\.\.\.|\[…\]|\[\.\.\.\])\s*$/, '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()

// `picture`: whether there is one. Null: the card would say nothing new.
export function worthShowing(kind: LinkKind, item: LogicalItemDto, page: { title: string | null; summary: string | null; picture: boolean }): { title: string | null; summary: string | null } | null {
  if (kind === 'link') return page.title || page.summary ? { title: page.title, summary: page.summary } : null
  const text = start(plaintext(sanitize((item.content ?? '').slice(0, ENOUGH)))) // sanitize decodes every entity
  const summary = page.summary && !text.startsWith(start(page.summary)) ? page.summary : null
  return summary || page.picture ? { title: null, summary } : null
}
```
`linksIn(html)` keeps its signature and result; add an overload `linksIn(html: string, withText: true): { href: string; text: string }[]` (the text of the `<a>`, trimmed, at most 100 characters, gathered by the loop that `isMention` already has). `sanitize` drops `target`/`class` but keeps text, so the `@`/`#` test works on Mastodon's markup.

- [ ] **Step 4: `askOembed`** out of `page-lookup.ts`'s `more()` as it stands (its `html` never used), `more()` calls it; behaviour and tests there unchanged.
- [ ] **Step 5:** tests of this file, `page-lookup`, `webmention-send`; `tsc`. **Step 6: Commit** `feat(core): which page a post points to`

---

### Task 2: Tables, queue, projection

**Files:** Create `core/src/link-cards/store.ts`, `core/test/link-cards-store.test.ts`. Modify `core/src/storage/sqlite.ts` (migration), `core/src/logical/{local,reconcile,verification,threading,projector,types}.ts`, `core/src/housekeeping.ts`, `core/src/server.ts`, tests that name the version or whole items (`dto-helper.ts`, `logical-threading`, `migrations`, `logical-schema`, `people`, `profiles-store`, `webmention-store`, `page-cards-store`).

**Interfaces — Produces:**
```ts
// logical/types.ts
export type LinkCardDto = { kind: 'own' | 'link'; url: string; site: string; title: string | null; summary: string | null; picture: string | null } // picture: its version
// LogicalItemDto gains linkCard: LinkCardDto | null
// link-cards/store.ts
// Every maker of a store shares one: `readonly linkCards` on SqliteRepository and Repository, and
// `linkCards: repo.linkCards` in createService, exactly as `pageCards`.
export interface CardJob { itemId: string; queuedAt: string; attempts: number; local: boolean; sourceId: string | null; authorId: string | null }
export interface Result { kind: LinkKind; asked: string; url: string; title: string | null; summary: string | null; picture: Buffer | null; readAt: string }
export function queueCard(tx: WriteTx, itemId: string, now: string): void                         // a post written here
export function queueFeedCard(tx: WriteTx, itemId: string, versionId: string, now: string): void // applies the two-day and first-read rules
export function dropCard(tx: WriteTx, itemId: string): void
export function linkCardOf(tx: ReadTx, itemId: string, sourceId: string | null): LinkCardDto | null
export class LinkCardStore {
  siteOn(): boolean
  next(now: string): CardJob | undefined
  recent(kind: LinkKind, asked: string, now: string): Omit<Result, 'kind'> | undefined
  finish(job: CardJob, result: Result | null): boolean   // null: no card. False: something else happened meanwhile
  putOff(job: CardJob, until: string, attempt: boolean): void
  remove(itemId: string): boolean
  picture(itemId: string): Buffer | null
  feedOn(sourceId: string): boolean; setFeed(sourceId: string, on: boolean): void
  shownTo(userId: string): boolean; setShownTo(userId: string, on: boolean): void
  sweep(now: string): number
}
```

- [ ] **Step 1: Failing tests:** creating a post here, and a feed post (`feedItem`), leaves a `waiting` row due 30 s later; a feed post dated three days back, an undated one on a feed's first read, one of a new h-feed (whose undated entries carry the time of the read), any while the site switch, its feed or its instance is off: none; an undated one on a later read: yes; a post of a quarantined feed: yes. `next`: posts from here first, then the newest; not before `due_at`. `finish` writes only for the same `queued_at` and `waiting`; after an edit that changes the first link the old card is gone and a new job waits; after one that does not, nothing changes; after `remove` neither edit nor a changed copy queues again. Edited while the site is off: the old card is gone when it is on again. Another feed's copy taking over queues again. `linkCard` in the projected item: shown; null for waiting, removed, site off, the shown copy's feed off (and back when on again), **its instance off** (a member's own verified feed counts as its instance's), another copy shown than the one it was made for, an `own` card with neither summary nor picture. The journal has no new entry after `finish`. Deleted post, structural tombstone, account, purged source: no row left. `sweep`: pictures older than 90 days go, text stays. A timeline of 50 items reads no picture blob (`EXPLAIN QUERY PLAN` uses the primary key). Migration again after `user_version = 33`.

- [ ] **Step 2:** run → FAIL.

- [ ] **Step 3: Migration:**

```ts
  // Link cards (2026-12-30, spec link-cards). Tables, not columns: see migration 31.
  // A row is the job, then its result. The picture is last: see migration 29.
  [
    `CREATE TABLE IF NOT EXISTS link_cards (
      logical_item_id TEXT PRIMARY KEY REFERENCES logical_items_v2(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'shown', 'removed')),
      queued_at TEXT NOT NULL,
      due_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      source_id TEXT,
      kind TEXT CHECK (kind IN ('own', 'link')),
      asked TEXT,
      url TEXT,
      title TEXT,
      summary TEXT,
      read_at TEXT,
      has_picture INTEGER NOT NULL DEFAULT 0,
      picture BLOB
    )`,
    `CREATE INDEX IF NOT EXISTS link_cards_due_idx ON link_cards(due_at) WHERE state = 'waiting'`,
    `CREATE INDEX IF NOT EXISTS link_cards_asked_idx ON link_cards(asked, read_at)`,
    `CREATE TABLE IF NOT EXISTS link_cards_off (source_id TEXT PRIMARY KEY REFERENCES remote_sources_v2(id) ON DELETE CASCADE)`,
    `CREATE TABLE IF NOT EXISTS link_cards_hidden (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE)`,
  ],
```

- [ ] **Step 4: `store.ts`:**

```ts
const DAY_MS = 86_400_000
const DUE_AFTER_MS = 30_000
const RECENT_MS = 2 * DAY_MS
const KEEP_PICTURE_MS = 90 * DAY_MS
const plus = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString()

const siteOn = (tx: ReadTx): boolean => tx.prepare(`SELECT 1 FROM instance_settings WHERE key = 'link_cards' AND value = 'off'`).get() === undefined

// A member of an instance often shows through a feed of their own: the instance's switch covers it.
const isOff = (tx: ReadTx, sourceId: string): boolean => {
  if (tx.prepare(`SELECT 1 FROM link_cards_off LIMIT 1`).get() === undefined) return false
  const url = tx.prepare(`SELECT canonical_url FROM remote_sources_v2 WHERE id = ?`).pluck().get(sourceId) as string | undefined
  return [sourceId, url === undefined ? undefined : approvedInstanceFor(tx, url)?.id]
    .some((id) => id !== undefined && tx.prepare(`SELECT 1 FROM link_cards_off WHERE source_id = ?`).get(id) !== undefined)
}

// What was read before stays in the row, for the case that it is the same page again.
export function queueCard(tx: WriteTx, itemId: string, now: string): void {
  // Off: nothing waits, but the card of the text before must not come back later.
  if (!siteOn(tx)) return void tx.prepare(`DELETE FROM link_cards WHERE logical_item_id = ? AND state <> 'removed'`).run(itemId)
  tx.prepare(
    `INSERT INTO link_cards (logical_item_id, state, queued_at, due_at) VALUES (@itemId, 'waiting', @now, @due)
     ON CONFLICT (logical_item_id) DO UPDATE SET state = 'waiting', attempts = 0, due_at = excluded.due_at,
       queued_at = CASE queued_at WHEN excluded.queued_at THEN @orElse ELSE excluded.queued_at END
     WHERE state <> 'removed'`,
  ).run({ itemId, now, due: plus(now, DUE_AFTER_MS), orElse: plus(now, 1) }) // queued_at is the claim: it always changes
}

// A new feed brings its whole past: only what is dated within two days, and what has no
// date once the feed has been read before.
export function queueFeedCard(tx: WriteTx, itemId: string, versionId: string, now: string): void {
  const v = tx.prepare(
    `SELECT v.raw_evidence_json AS raw, li.timeline_sort_at AS sortAt, r.source_id AS sourceId, r.started_at AS startedAt, r.acquisition_committed_at AS readAt
     FROM observation_versions_v2 v JOIN acquisition_runs_v2 r ON r.id = v.run_id JOIN logical_items_v2 li ON li.id = ? WHERE v.id = ?`,
  ).get(itemId, versionId) as { raw: string; sortAt: string; sourceId: string; startedAt: string; readAt: string } | undefined
  if (!v || isOff(tx, v.sourceId) || v.sortAt < plus(now, -RECENT_MS)) return
  const date = normalizeUtc((JSON.parse(v.raw) as { published?: string | null }).published ?? null)
  const dated = date !== null && date < v.startedAt // an undated h-feed entry carries the time of the read
  const readBefore = (): boolean => tx.prepare(`SELECT 1 FROM acquisition_runs_v2 WHERE source_id = ? AND acquisition_committed_at < ? LIMIT 1`).get(v.sourceId, v.readAt) !== undefined
  if (dated || readBefore()) queueCard(tx, itemId, now)
}

export const dropCard = (tx: WriteTx, itemId: string): void => void tx.prepare(`DELETE FROM link_cards WHERE logical_item_id = ?`).run(itemId)

export function linkCardOf(tx: ReadTx, itemId: string, sourceId: string | null): LinkCardDto | null {
  const r = tx.prepare(
    `SELECT kind, url, title, summary, read_at AS readAt, has_picture AS picture FROM link_cards WHERE logical_item_id = ? AND state = 'shown' AND source_id IS ?`, // made for the copy that is shown
  ).get(itemId, sourceId) as { kind: LinkKind; url: string; title: string | null; summary: string | null; readAt: string; picture: number } | undefined
  if (!r || !siteOn(tx) || (sourceId !== null && isOff(tx, sourceId))) return null
  if (r.kind === 'own' && !r.summary && !r.picture) return null // its picture is gone after 90 days
  return { kind: r.kind, url: r.url, site: siteOf(r.url), title: r.title, summary: r.summary, picture: r.picture ? r.readAt : null }
}
```
`next(now)`: `WHERE state = 'waiting' AND due_at <= ?`, joined to `logical_items_v2`, left to `posts` (the author) and left to `deliveries_v2 d ON d.id = li.selected_delivery_id` (the source), `ORDER BY (li.origin = 'local') DESC, li.timeline_sort_at DESC, li.id LIMIT 1`. `finish(job, null)` deletes and `finish(job, result)` writes it with `source_id = job.sourceId`, `… WHERE logical_item_id = ? AND state = 'waiting' AND queued_at = ?`, returning `changes > 0`. `recent`: `kind = ? AND asked = ? AND read_at > now − 1 day`, any state, newest. `putOff` moves `due_at` (and `attempts + 1` if asked) under the same condition. `remove`: `UPDATE … SET state = 'removed', title = NULL, summary = NULL, url = NULL, asked = NULL, read_at = NULL, has_picture = 0, picture = NULL`; false if there is no row. `sweep`: `UPDATE … SET picture = NULL, has_picture = 0 WHERE has_picture = 1 AND read_at < now − 90 days`.

- [ ] **Step 5: Hooks.**
  - `local.ts`: `createLocalPost` after `materializeLocalItem`: `if (!isGuest && !page) queueCard(tx, id, now)`. `editLocalPost`, when the content changed: `if (!cur.local_only && !(cur.in_reply_to && !cur.in_reply_to_post_id) && firstLink(html(cur.content), here) !== firstLink(html(content), here)) queueCard(tx, postId, now)` with `here = [site of publicUrl]`. `terminallyDelete`: `dropCard` beside the delete from `mentions`.
  - `reconcile.ts`: remember whether `createRemoteItem` ran; after the selection hints: `if (!tombstoned && (created || selection.deliveryChanged)) safely(…, () => queueFeedCard(tx, targetId, v.version_id, now))`. `verification.ts`: the same after `applySelectionHints`, on `sel.deliveryChanged`. A failure there never costs the post (`safely`, as for mentions).
  - `threading.ts` `convertToStructuralTombstone`: `dropCard`.
  - `projector.ts`: `linkCard: linkCardOf(tx, post.id, null)` in `projectLocal`; `linkCardOf(tx, item.id, display.sourceId)` in `projectRemote`; null in `localRemovals` and `buildDto`.
  - `housekeeping.ts` and `server.ts`: the store's `sweep(now)` with the others.

- [ ] **Step 6:** these tests, whole core suite, `tsc`. **Step 7: Commit** `feat(core): posts wait for a card, and carry it`

---

### Task 3: The worker

**Files:** Create `core/src/link-cards/worker.ts`, `core/test/link-cards-worker.test.ts`. Modify `core/src/server.ts`, `core/src/domain/read-page.ts` (the note on how many pages wait).

**Interfaces — Consumes:** Tasks 1 and 2, `readPageCard`, `squarePicture`. **Produces:**
```ts
export function createLinkCardWorker(deps: {
  store: LinkCardStore
  publicUrl: string | null
  itemOf: (id: string) => LogicalItemDto | undefined // as an anonymous visitor sees it
  fetchPage: (url: string) => Promise<PageAnswer>; fetchJson: (url: string) => Promise<PageAnswer>
  fetchPicture: (url: string) => Promise<PhotoAnswer>
  readCard: typeof readPageCard
  now?: () => Date
}): { runDue(): Promise<number>; start(): void; stop(): Promise<void> }
```

- [ ] **Step 1: Failing tests** (real store, real page thread, `vi.fn` fetchers by address, a clock): a news item ends with an `own` card, a note with a `link` card; a second post of the same kind with the same address within a day makes no request, one of the other kind reads anew; not visible → put off ten minutes, no attempt, no limit used, and it gets its card once the feed is approved, or goes after a day; `gone`, `refused`, nothing worth showing → the row goes; `unreachable` twice → goes; a page that cannot be parsed → goes; a page that answers from this site → goes; picture fails → card without; oEmbed only when title or picture is missing; edit, removal, deletion, the site's and the feed's switch during the fetch: nothing is written; a feed switched off before: no request; limits: the 51st of a feed that day dropped while another feed's and a member's go on, also to the same site, and what was dropped used none of that site's hour, the 31st of one site in an hour put off to the end of the window; `stop()` during a fetch waits and leaves the job waiting; a job that throws does not stop the loop and does not come back at once.

- [ ] **Step 2:** run → FAIL.

- [ ] **Step 3: `worker.ts`:**

```ts
// Reads the pages that posts point to, one at a time (spec 2026-12-30-link-cards §2).
const EVERY_MS = 15_000
const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS
const LATER_MS = 10 * 60_000

export function createLinkCardWorker({ store, publicUrl, itemOf, fetchPage, fetchJson, fetchPicture, readCard, now = () => new Date() }: Deps) {
  const clock = (): number => now().getTime()
  const feed = fixedWindow(DAY_MS, 50, clock), feeds = fixedWindow(DAY_MS, 400, clock)
  const member = fixedWindow(DAY_MS, 50, clock), members = fixedWindow(DAY_MS, 100, clock)
  const hosts = fixedWindow(HOUR_MS, 30, clock)
  const us = publicUrl === null ? null : siteOf(publicUrl)
  const later = (ms: number): string => new Date(clock() + ms).toISOString()

  async function work(job: CardJob): Promise<void> {
    const old = clock() - Date.parse(job.queuedAt) > DAY_MS
    const item = itemOf(job.itemId)
    if (old) return void store.finish(job, null)
    // Its feed may be approved yet; just after that, the shown copy is not chosen at once.
    if (!item || (!job.local && job.sourceId === null)) return store.putOff(job, later(LATER_MS), false)
    if (job.sourceId !== null && !store.feedOn(job.sourceId)) return void store.finish(job, null)
    const pick = pickPage(item, publicUrl)
    if (!pick) return void store.finish(job, null)
    const had = store.recent(pick.kind, pick.asked, now().toISOString())
    if (had) return write(job, item, pick.kind, had)

    // Its own share first: what is dropped must use up nobody else's.
    const [own, all, key] = job.local ? [member, members, job.authorId ?? ''] : [feed, feeds, job.sourceId ?? '']
    if (!own.take(key)) return void store.finish(job, null)
    if (!all.take()) {
      own.release(key)
      return void store.finish(job, null)
    }
    if (!hosts.take(countingHost(siteOf(pick.asked)))) {
      own.release(key)
      all.release()
      return store.putOff(job, new Date(hosts.endsAt()).toISOString(), false)
    }

    const answer = await fetchPage(pick.asked)
    if (answer.kind === 'unreachable') return job.attempts > 0 ? void store.finish(job, null) : store.putOff(job, later(LATER_MS), true)
    const url = answer.kind === 'page' ? webUrl(answer.url)?.href : undefined
    if (answer.kind !== 'page' || !url || siteOf(url) === us) return void store.finish(job, null)
    const page = await readCard(answer.html, url).catch(() => null)
    if (!page) return void store.finish(job, null)
    let { title, picture } = page
    // The reader names an address only for a page without an entry and an author.
    if (page.oembed && (!title || !picture)) {
      const said = await askOembed(fetchJson, page.oembed).catch(() => null)
      title ??= said?.title ?? null
      picture ??= said?.picture ?? null
    }
    const got = picture ? await fetchPicture(picture) : null
    const jpeg = got && 'ok' in got ? await squarePicture(got.ok).catch(() => null) : null
    write(job, item, pick.kind, { asked: pick.asked, url, title, summary: page.summary, picture: jpeg, readAt: now().toISOString() })
  }

  // A switch may have been thrown while the page was read. Site off, or stopping: it waits.
  function write(job: CardJob, item: LogicalItemDto, kind: LinkKind, r: Omit<Result, 'kind'>): void {
    if (stopped || !store.siteOn()) return
    if (job.sourceId !== null && !store.feedOn(job.sourceId)) return void store.finish(job, null)
    const said = worthShowing(kind, item, { title: r.title, summary: r.summary, picture: r.picture !== null })
    store.finish(job, said && { ...r, ...said, kind })
  }
```
  The loop, whose handlers may meet a database that is already closed (`shutdown.ts` closes it):

```ts
  let stopped = false, running: Promise<number> | null = null, timer: NodeJS.Timeout | undefined
  async function run(): Promise<number> {
    let done = 0
    try {
      while (!stopped && store.siteOn()) {
        const job = store.next(now().toISOString())
        if (!job) break
        try {
          await work(job)
        } catch (err) {
          if (stopped) break
          console.error('link card failed:', err instanceof Error ? err.message : err)
          if (job.attempts > 0) store.finish(job, null)
          else store.putOff(job, later(LATER_MS), true)
        }
        done++
        await breathe() // setImmediate from node:timers/promises
      }
    } catch (err) {
      if (!stopped) console.error('link cards not read:', err instanceof Error ? err.message : err)
    }
    return done
  }
  const runDue = (): Promise<number> => (running ??= run().finally(() => { running = null }))
  return {
    runDue,
    start() { timer = setInterval(() => void runDue(), EVERY_MS) },
    async stop() { stopped = true; clearInterval(timer); await running },
  }
```
  `// ponytail:` at `recent`: a page that gave no card leaves no row, and each kind reads for itself; the limits bound both. An `own` row holds no title, so `recent` gives back only rows of the same kind.

- [ ] **Step 4: `server.ts`:** `profiles.fetchPage` and `profiles.fetchJson`, which exist; `createPhotoFetcher({ isTombstoned }, { minBytes: 0, maxOpen: 1 })` of its own, `itemOf` through `logicalStore.snapshot` with the anonymous viewer; start beside the webmention worker, stop on shutdown.
- [ ] **Step 5:** tests, suite, `tsc`. **Step 6: Commit** `feat(core): read the pages that posts point to`

---

### Task 4: Routes and switches

**Files:** Create `core/src/link-cards/routes.ts`, `core/test/link-cards-routes.test.ts`. Modify `core/src/api/app.ts` (mount, `readSwitches`, `PATCH /admin/settings`, `/me`), `core/src/domain/source-service.ts` or wherever `GET /admin/sources/:id` builds its answer, `core/test/approval-helper.ts` if it builds the app's dependencies.

| Route | Who | Answer |
|---|---|---|
| `GET /link-cards/:itemId/picture.jpg` | anyone | the JPEG, `public, max-age=600`; 404 unless the item is visible (`itemOrdinaryVisible`) and `linkCard.picture` is set for a visitor |
| `DELETE /posts/:id/link-card` | the author (`authed`) | 200; 404 unknown post or none; 403 not theirs |
| `DELETE /admin/items/:id/link-card` | admin | 200; 404 none |
| `PUT /me/link-cards` `{ show: boolean }` | registered members | 200; `/me` gains `linkCards: boolean` (guests: true) |
| `PUT /admin/sources/:id/link-cards` `{ on: boolean }` | admin | 200; 404 unknown; `GET /admin/sources/:id` gains `linkCards: boolean`, that source's own switch, not its instance's |
| `PATCH /admin/settings` | admin | takes and gives `linkCards: boolean`, setting `link_cards` |

- [ ] **Step 1:** failing tests: each row of the table, who may not (401, 403), a wrong body (400); after `DELETE` an edit with a new link queues nothing; site off → picture 404 and `linkCard` null everywhere, on → back; `/api/v1` items carry `linkCard`; the firehose and the feeds do not.
- [ ] **Step 2–3:** fail, then implement after the house style (`hono` skill): hand-made checks, `c.json({ error }, status)`, `jsonWrite`. No commandId: each call sets a state and may be repeated.
- [ ] **Step 4:** tests, suite, `tsc`. **Step 5: Commit** `feat(core): switch link cards off for a site, a feed, a post, a reader`

---

### Task 5: Show and switch in the web app

**Files:** Create `web/src/lib/LinkCard.svelte`, `web/src/routes/link-card/[id]/picture.jpg/+server.ts`, tests beside. Modify `web/src/lib/{types,logical-types,api,logical-live}.ts`, `web/src/lib/{PageCard,ReplyTree,SourceAdmin}.svelte`, the pages that show posts (`+page`, `u/[handle]`, `u/[handle]/following`, `for-you`, `p/[publisherId]`, `post/[id]`), `settings`, `admin/settings`, `admin/items/[id]`.

**Interfaces — Produces:** `TimelineEntry.linkCard?: LinkCardInfo | null` (the DTO's shape), `Me.linkCards?: boolean`. `LinkCard.svelte` props `{ post: TimelineEntry }`: draws nothing without `post.linkCard`, or if `page.data.me?.linkCards === false`; else `<PageCard kind={…} …>`.

- [ ] **Step 1: Failing tests:** `own`: host, summary, picture linked to the page, no title, no label; `link`: label "Link", host, title, summary, picture; hostile words stay text; `rel="nofollow noopener"`; the picture's address carries `?v=`; no `h-`/`u-`/`p-` class on it, and a post with one still parses to the same `h-entry` (`microformats-parser`), its text without the card's; nothing for a member who switched off, in page, opened thread and after a live update; each surface shows it once below the text, above the actions; a reply card above and a link card never together; `applyLiveEvent`: an upsert for a post on the page brings its card only if the page showed one there (a card that is gone goes, one that came meanwhile waits for the next load), a new post brings its own; the forms: settings checkbox (an unchecked box must be told from a form without it, as `switches` does), admin settings, the feed's opened details, "Remove card" on the member's own post (post page) and on the admin's item page, each without JavaScript.
- [ ] **Step 2–3:** fail, implement. `PageCard` gains `kind?: 'reply' | 'own' | 'link'` (default `reply`, unchanged): it decides the label, whether there is a title, and whether the picture is a link. `LinkCard` passes `card={{ ...linkCard, id: null, author: null, authorPhoto: false, picture: linkCard.picture !== null }}` and `pictureSrc={`/link-card/${post.id}/picture.jpg?v=${encodeURIComponent(linkCard.picture)}`}`; `PageCardInfo.id` may then be null. In `logical-live.ts`, where an upsert replaces a loaded post: `{ ...ev.entry, linkCard: shown?.linkCard ? (ev.entry.linkCard ?? null) : null }`, `shown` from `ctx.posts`. Copy, plain: Settings "Show link cards" – "Picture and first words of the pages that posts link to."; Admin → Settings "Link cards" – "RSC reads the pages that posts link to and shows picture and first words below them. Off: nothing is read, and no card is shown."; a feed: "Show link cards for this feed".
- [ ] **Step 4:** look at home (both kinds, beside posts with their own picture, a player, a reply card), profile, post page, "for you", a publisher's page, settings and the three admin places at 360 and 1280px, light and dark, without JavaScript.
- [ ] **Step 5:** web tests, check. **Step 6: Commit** `feat(web): show link cards, and switch them off`

---

### Task 6: Documents and last checks

- [ ] `docs/guide/using.md` (what cards are, switching off, removing), `admin.md` (site, feed, one post), `operate.md` (limits, storage 90 days, that RSC visits the pages feeds point to, one-time links), RUNNING.md "Going back" to 33, API.md (`linkCard`), MASTER.md (two new kinds of page card), README line, CLAUDE.md invariant: *"A link card writes no journal entry, and nothing is read for what a visitor cannot see."*, `ideas.md` if it lists unfurling, the spec's status.
- [ ] A timeline page of 50 posts with cards against the same without, measured, in the report.
- [ ] All suites, `tsc`, `check`, `/ponytail-review` on the branch's diff, `graphify update .`. **Commit** `docs: link cards`

Then: whole-branch review on the most capable model; the real Cloudron image on data of the version now live, with real feeds read for an hour, memory, and back to version 33 and forward; merge, push, deploy rsc.rmendes.net first; look at the first cards there before rsc.rmdes.be.
