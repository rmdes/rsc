# Reply to any web page: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member gives the address of any web page, sees a card of what RSC read there, writes, and publishes a reply that the page's site hears of by webmention.

**Architecture:** A new job in the page thread turns HTML into plain card fields. A lookup in core adds at most one more request and two pictures, and stores the card. `POST /posts` takes the card's id, never its words. The projected item carries the card, and one Svelte component shows it.

**Tech stack:** Hono, better-sqlite3, parse5 8.1.1, microformats-parser, Takumi (`squarePicture`), SvelteKit 3 / Svelte 5. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-reply-to-any-page-design.md` rev 2. Read it before any task.

## Global constraints

- Core runs on Node's type stripping: **no TypeScript parameter properties**; imports end in `.ts`.
- `microformats-parser` and `hcard.ts`/`page-card.ts` load **only in the page thread** (type imports are fine).
- Strangers' words are plain text: never `{@html}`, never markdown.
- **The browser never sends what a card says**, only its id.
- `replyAddress` stays the only source of `u-in-reply-to` and of the address the webmention names.
- Limits: 30 lookups an hour for a member, 5 while waiting for approval, 200 for the site; one at a time for a member, 3 for the site; 20 seconds in all.
- Lengths: title 200, summary 300, author name 100, addresses 2,048.
- Pictures: 256×256 JPEG by `squarePicture`, `max-age=600`.
- Works without JavaScript, except the bookmark button.
- Colours only as `--color-*`. UI tasks load `ui-ux-pro-max:ui-ux-pro-max` and follow `design-system/rsc/MASTER.md`; core HTTP tasks load the `hono` skill; Svelte tasks the `svelte-skills`.
- Comments and documents in plain English, short; no attribution lines in commits; stage explicit paths.
- Run core tests alone, not beside a build: `cd core && npx vitest run --maxWorkers=6`. Vitest passes on type errors: always also `npx tsc --noEmit` (core) and `npm run check` (web).

Reviewed 2026-12-30 by running the code of Tasks 1–3 in a scratch copy; rev 2 holds the fixes.

**Shared with the "subscribe feedback" work** (spec `2026-12-30-subscribe-feedback-design.md`, another session): `page-worker.ts`, `read-page.ts`, `fetch-page.ts`, `web/src/routes/+page.svelte`, `+layout.svelte`. Keep changes there small; merge `origin/main` before Tasks 1, 4 and 6. It has no migration; if the number 33 is taken by then, take the next.

## Files

| File | Job |
|---|---|
| `core/src/domain/page-card.ts` (new) | HTML → card fields, in the page thread |
| `core/src/domain/page-lookup.ts` (new) | address → post, card or bare address; time and limits |
| `core/src/storage/page-cards-sqlite.ts` (new) | cards and their use |
| `core/src/api/page-card-routes.ts` (new) | `POST /me/page-cards`, the two pictures |
| `web/src/routes/reply/` (new) | the page |
| `web/src/routes/page-card/[id]/{author,picture}.jpg/` (new) | pictures for browsers |
| `web/src/lib/PageCard.svelte` (new) | the card |

---

### Task 1: Read a page into a card

**Files:**
- Create: `core/src/domain/page-card.ts`, `core/test/page-card.test.ts`
- Modify: `core/src/domain/hcard.ts` (export `takeOutPrivate`, `cardsIn`, `ownersCard`, `distinct`, `first`; two options), `core/src/webmentions/read.ts` (export `walk`, `entryIn`, `authorOf`, `attr`, `RECEIVED`), `core/src/domain/page-worker.ts`, `core/src/domain/read-page.ts`

**Interfaces — Produces:**
```ts
export interface CardAuthor { name: string | null; url: string | null; photo: string | null }
export interface PageRead {
  title: string | null; summary: string | null; picture: string | null
  author: CardAuthor | null
  oembed: string | null // to ask, only if there is no entry and no author
}
export function readCard(html: string, page: string): PageRead               // page-card.ts, page thread only
export const readPageCard: (html: string, url: string, opts?: { limitMs?: number }) => Promise<PageRead>  // read-page.ts
```

- [ ] **Step 1: Failing tests** in `core/test/page-card.test.ts`:

```ts
import { test, expect } from 'vitest'
import { readCard } from '../src/domain/page-card.ts'
import { readPageCard } from '../src/domain/read-page.ts'

const PAGE = 'https://jane.example/2026/move'
const JANE = '<span class="p-author h-card"><a class="u-url p-name" href="/">Jane Doe</a><img class="u-photo" src="/me.jpg" alt=""></span>'
const og = '<meta property="og:title" content="OG title"><meta property="og:description" content="OG text"><meta property="og:image" content="/og.jpg">'
const entry = (inner: string, head = '') => `<head><title>Tab title</title>${head}</head><body><article class="h-entry">${inner}</article></body>`

test('an entry with a title, its author, summary and picture', () => {
  const html = entry(`<h1 class="p-name">Why I moved</h1>${JANE}<a class="u-url" href="${PAGE}"></a>
    <p class="p-summary">Ten years.</p><img class="u-featured" src="/pic.jpg"><div class="e-content">Long text</div>`, og)
  expect(readCard(html, PAGE)).toEqual({
    title: 'Why I moved', summary: 'Ten years.', picture: 'https://jane.example/pic.jpg', oembed: null,
    author: { name: 'Jane Doe', url: 'https://jane.example/', photo: 'https://jane.example/me.jpg' },
  })
})

test('a note has no title: its text is the summary, cut at a word', () => {
  const r = readCard(entry(`${JANE}<p class="e-content p-name">${'word '.repeat(100)}</p>`, og), PAGE)
  expect(r.title).toBeNull()
  expect(r.summary).toMatch(/^word .*word…$/)
  expect([...r.summary!].length).toBeLessThanOrEqual(300)
})

test('tags stand in for what the entry does not say, and for a page without one', () => {
  expect(readCard(entry('<h1 class="p-name">Mine</h1>', og), PAGE)).toMatchObject({ title: 'Mine', summary: 'OG text', picture: 'https://jane.example/og.jpg' })
  expect(readCard(`<head><title>Tab</title>${og}<meta name="author" content="Ann"></head><p>x`, PAGE))
    .toMatchObject({ title: 'OG title', author: { name: 'Ann', url: null, photo: null } })
  expect(readCard('<title> Only  this </title><meta name="description" content="About">', PAGE)).toMatchObject({ title: 'Only this', summary: 'About', author: null, picture: null })
  expect(readCard('<p>nothing', PAGE)).toEqual({ title: null, summary: null, picture: null, author: null, oembed: null })
})

test('the entry of another page is not this one\'s, whatever the query says', () => {
  const list = (url: string) => entry(`<a class="p-name u-url" href="${url}">First post</a>`, og)
  expect(readCard(list('/2026/other'), 'https://jane.example/').title).toBe('OG title')
  expect(readCard(list('/?p=1'), 'https://jane.example/').title).toBe('OG title')
  expect(readCard(list(PAGE), `${PAGE}?utm_source=x`).title).toBe('First post')
  expect(readCard(list(PAGE), `${PAGE}/`).title).toBe('First post')
})

test('a commenter is never named as the author', () => {
  const inside = '<div class="u-comment h-cite"><a class="p-author h-card" href="https://jane.example/2026/move">Jane</a><p class="p-content">Nice</p></div>'
  expect(readCard(entry(`<h1 class="p-name">Mine</h1><div class="e-content">Text</div>${inside}`), PAGE).author).toBeNull()
  expect(readCard(`<title>T</title><div class="h-card"><a class="u-url p-name" href="https://jane.example/">Jane</a></div>`, PAGE).author).toBeNull()
})

test('the page\'s own h-card counts by address or rel=me', () => {
  const card = '<div class="h-card"><a class="p-name u-url u-uid" href="https://jane.example/">Jane Doe</a><a class="u-email" href="mailto:j@x.test">j@x.test</a></div>'
  expect(readCard(`<title>Home</title>${card}`, 'https://jane.example/').author).toMatchObject({ name: 'Jane Doe', url: 'https://jane.example/' })
  expect(readCard(`<title>T</title><a rel="me" href="https://jane.example/">me</a>${card}`, PAGE).author).toMatchObject({ name: 'Jane Doe' })
})

test('pages as WordPress and others make them', () => {
  const old = (href: string, title: string) => `<article class="hentry"><h2 class="entry-title"><a href="${href}" rel="bookmark">${title}</a></h2><div class="entry-content">Text of ${title}</div></article>`
  expect(readCard(`<title>T</title>${og}${old('/1', 'First post')}`, 'https://b.example/').title).toBe('OG title')
  expect(readCard(`<title>T</title>${og}${old('https://b.example/1', 'First post')}`, 'https://b.example/1').title).toBe('First post')
  // a list whose posts have no address
  const bare = '<div class="h-entry"><div class="e-content">One</div></div><div class="h-entry"><div class="e-content">Two</div></div>'
  expect(readCard(`<title>T</title>${og}${bare}`, 'https://b.example/')).toMatchObject({ title: 'OG title', summary: 'OG text' })
  // a title without a class; a lone link that is not the entry's address
  expect(readCard(entry('<h1>Shown title</h1><div class="e-content">Long text</div>', og), PAGE).title).toBe('OG title')
  expect(readCard(entry('<h1 class="p-name">X</h1><div class="e-content">Text</div><a href="/tag/x">x</a>'), PAGE).title).toBe('X')
  // og:title of a note is only its author; an author given on the feed
  expect(readCard(entry(`${JANE}<p class="e-content">Hi</p>`, '<meta property="og:title" content="Jane Doe">'), PAGE)).toMatchObject({ title: null, summary: 'Hi' })
  expect(readCard(`<div class="h-feed">${JANE}<article class="h-entry"><h1 class="p-name">X</h1></article></div>`, PAGE).author?.name).toBe('Jane Doe')
})

test('oEmbed is named only without an entry and an author', () => {
  const link = '<link rel="alternate" type="application/json+oembed" href="https://v.example/oembed?url=x">'
  expect(readCard(`<title>V</title>${link}`, PAGE).oembed).toBe('https://v.example/oembed?url=x')
  expect(readCard(`<title>V</title>${link}<meta name="author" content="Ann">`, PAGE).oembed).toBeNull()
  expect(readCard(entry('<h1 class="p-name">Mine</h1>', link), PAGE).oembed).toBeNull()
  expect(readCard(`<title>V</title>${link.replace('https:', 'javascript:')}`, PAGE).oembed).toBeNull()
})

test('hidden characters go, bad addresses go, and markup is only text', () => {
  const r = readCard(entry('<h1 class="p-name">a\u202Eb &lt;b&gt;x&lt;/b&gt;</h1><img class="u-photo" src="javascript:alert(1)">'), PAGE)
  expect(r.title).toBe('ab <b>x</b>')
  expect(r.picture).toBeNull()
})

test('the job runs in the page thread, and a hostile page is given up', async () => {
  expect((await readPageCard('<title>T</title>', PAGE)).title).toBe('T')
  await expect(readPageCard('<div>'.repeat(300_000), PAGE, { limitMs: 300 })).rejects.toThrow()
})
```

- [ ] **Step 2:** `cd core && npx vitest run test/page-card.test.ts` → FAIL, module not found.

- [ ] **Step 3: Open what exists.** In `hcard.ts`: `export` `takeOutPrivate`, `cardsIn`, `ownersCard`, `distinct`, `first`. Change two signatures, with today's behaviour as the default:

```ts
// onlyByAddress: without the last resort, "the only card there is", which may be a commenter's.
export function ownersCard(cards: Props[], page: string, relMe: string[], onlyByAddress = false): Props | undefined {
  // … unchanged up to withPage.length === 1 …
    ?? (!onlyByAddress && cards.length === 1 ? cards[0] : undefined)
}

// drop: classes whose elements go too, with all they hold.
export function takeOutPrivate(node: Tree.ParentNode, found: Found, inCard = false, inAddress = false, drop?: RegExp): void {
  // right after `is` is defined: if (drop && is(drop)) return false
  // and pass `drop` on in the recursive call
}
```
`Found` is exported too. In `webmentions/read.ts` export `walk`, `entryIn`, `authorOf`, `attr`, `RECEIVED`; `walk` also returns `alone: others.length === 0` (whether there is no other entry).

- [ ] **Step 4: `core/src/domain/page-card.ts`:**

```ts
// What a page is, for the card above a reply (spec 2026-12-30-reply-to-any-page §2). Runs in
// the page thread only. Everything returned is plain text or an http(s) address.
import { parse } from 'parse5'
import { cut as cutAtWord } from '@rsc/render/src/card-text.ts'
import { attr, authorOf, entryIn, RECEIVED, walk } from '../webmentions/read.ts'
import { baseOf, cardsIn, distinct, first, itemsIn, ownersCard, takeOutPrivate, text, webAddress, type Found } from './hcard.ts'
import { UNSEEN } from './profile.ts'
import { pageKey } from './same-page.ts'

export interface CardAuthor { name: string | null; url: string | null; photo: string | null }
export interface PageRead { title: string | null; summary: string | null; picture: string | null; author: CardAuthor | null; oembed: string | null }

const seen = (v: string | null | undefined): string => [...(v ?? '').slice(0, 20_000)].filter((ch) => !UNSEEN.test(ch) || /\s/.test(ch)).join('').replace(/\s+/g, ' ').trim()
export const short = (v: string | null | undefined, max: number): string | null => cutAtWord(seen(v), max) || null

// Whether an entry's own address is this page. A page is often opened with a query added
// (utm_…), but a query in the entry's address (/?p=1) names a page of its own.
function isPage(own: string, page: string): boolean {
  const bare = new URL(page)
  bare.search = ''
  const key = pageKey(own)
  return key === pageKey(page) || key === pageKey(bare.href)
}

export function readCard(html: string, page: string): PageRead {
  const doc = parse(html)
  const tags = new Map<string, string>() // the first of each
  let tab: string | null = null, oembed: string | null = null
  let marked = false // the parser gives an entry without u-url the address of a lone link in it
  const bookmarks: string[] = [] // the old hentry's own address
  const { base: found, alone } = walk(doc, (e, own) => {
    if (own && attr(e, 'class')?.split(' ').includes('u-url')) marked = true
    if (own && attr(e, 'rel')?.toLowerCase().split(/\s+/).includes('bookmark')) bookmarks.push(attr(e, 'href') ?? '')
    if (e.tagName === 'meta') {
      const name = (attr(e, 'property') ?? attr(e, 'name') ?? '').toLowerCase(), content = attr(e, 'content')?.trim()
      if (content && !tags.has(name)) tags.set(name, content)
    } else if (e.tagName === 'title') {
      tab ??= e.childNodes.map((c) => (c.nodeName === '#text' ? (c as { value: string }).value : '')).join('')
    } else if (e.tagName === 'link' && attr(e, 'type')?.toLowerCase() === 'application/json+oembed') {
      oembed ??= attr(e, 'href') ?? null
    }
  })
  const base = baseOf(found, page)
  const address = (v: string | null | undefined): string | null => (v && URL.canParse(v, base) ? webAddress(new URL(v, base).href) : null)

  const marks: Found = { base: null, relMe: [], cards: false }
  takeOutPrivate(doc, marks, false, false, RECEIVED)
  const items = itemsIn(doc, base)
  const read = entryIn(items)
  let said = read.entry?.properties
  const own = [...(marked ? said?.url ?? [] : []).map((u) => webAddress(text(u))), ...bookmarks.map(address)].filter((u) => u !== null)
  // A home page lists posts. An entry without an address of its own is the page only if it is
  // the only one.
  if (own.length > 0 ? !own.some((u) => isPage(u, page)) : !alone) said = undefined

  let author: CardAuthor | null = null
  const by = said?.author?.[0] ?? (said && read.feed?.properties?.author?.[0])
  if (by !== undefined) {
    const { name, url } = authorOf(by)
    const photo = typeof by === 'object' && by !== null ? first((by as { properties?: Record<string, unknown[]> }).properties ?? {}, 'photo') : null
    author = { name: short(name, 100), url: url || null, photo: webAddress(photo) }
  } else {
    const relMe = distinct(marks.relMe.map(address))
    const card = ownersCard(cardsIn(items), page, relMe, true)
    if (card) author = { name: short(first(card, 'name'), 100), url: (card.url ?? []).map((u) => webAddress(text(u))).find(Boolean) ?? null, photo: webAddress(first(card, 'photo')) }
    else if (tags.has('author')) author = { name: short(tags.get('author'), 100), url: null, photo: null }
  }
  if (author && !author.name && !author.url) author = null

  const name = seen(said && first(said, 'name')), content = seen(said && first(said, 'content'))
  // Many themes mark no title. For a note og:title may only name the author, as RSC's own does.
  const og = seen(tags.get('og:title'))
  const title = name || (og === author?.name ? '' : og)
  // The parser gives an entry without a title its whole text as the name.
  const note = said !== undefined && content !== '' && (title === '' || content.startsWith(title.replace(/…$/, '')))

  return {
    title: note ? null : short(title || tab, 200),
    summary: short((said && first(said, 'summary')) || (note ? content : null) || tags.get('og:description') || tags.get('description'), 300),
    picture: (said ? webAddress(first(said, 'featured')) ?? webAddress(first(said, 'photo')) : null) ?? address(tags.get('og:image')),
    author,
    oembed: said || author ? null : address(oembed),
  }
}
```

- [ ] **Step 5: The job.** `page-worker.ts`: add `card: () => readCard(html, url)` and `'card'` to the union. `read-page.ts`: `type Job` gains `'card'`; add

```ts
export const readPageCard = (html: string, url: string, opts?: { limitMs?: number }): Promise<PageRead> => inLine('card', html, url, opts)
```
with `import type { PageRead } from './page-card.ts'`, and reword the `ponytail:` note: up to four webmention pages and three lookups wait at a time (35 s at worst; a lookup gives up after 20).

- [ ] **Step 6:** `npx vitest run test/page-card.test.ts test/hcard.test.ts test/webmention-read.test.ts test/read-page.test.ts && npx tsc --noEmit` → PASS, 0 errors. (On a busy machine the
  deep-nesting and slow-page tests of `read-page` and `webmention-read` can fail together; run those files alone before looking for a cause.)
- [ ] **Step 7: Commit** `feat(core): read any web page into a card`

---

### Task 2: Store cards, and posts that answer a page

**Files:**
- Create: `core/src/storage/page-cards-sqlite.ts`, `core/test/page-cards-store.test.ts`
- Modify: `core/src/storage/sqlite.ts` (migration, `readonly pageCards`), `core/src/domain/repository.ts` if the interface lists `profiles`, `core/src/logical/local.ts`, `core/src/logical/store.ts` (`createLocalPost` input), `core/src/logical/projector.ts`, `core/src/logical/types.ts`, `core/src/domain/service.ts`, `core/src/storage/people-sqlite.ts`, `core/src/webmentions/store.ts` (`itemsAt`), `core/src/housekeeping.ts`, `core/src/server.ts`

**Interfaces — Produces:**
```ts
// logical/types.ts
export type PageCardDto = { id: string; url: string; site: string; title: string | null; summary: string | null; author: { name: string | null; url: string | null } | null; authorPhoto: boolean; picture: boolean }
// LogicalItemDto gains: pageCard: PageCardDto | null

// storage/page-cards-sqlite.ts
export interface NewCard { asked: string; url: string; title: string | null; summary: string | null; author: { name: string | null; url: string | null } | null; authorPhoto: Buffer | null; picture: Buffer | null }
export type ReplyPage = { url: string; cardId: string | null }
export function cardDto(raw: Database.Database, id: string): PageCardDto | null
export class SqlitePageCards {
  add(userId: string, card: NewCard, now: string): PageCardDto
  recent(userId: string, asked: string, now: string): PageCardDto | undefined  // read within a day
  ofReader(id: string, userId: string): { url: string } | undefined
  pictures(id: string): { author: Buffer | null; picture: Buffer | null } | undefined
  posts(id: string): string[]      // the posts that use it
  sweep(now: string): number
}
// webmentions/store.ts
export function itemsAt(raw: Database.Database, page: string): string[] // the items whose permalink it is, in four spellings
// service.submitPost(author, content, replyTo?, answers?, replyPage?: ReplyPage); people.hold({ …, replyPage?: ReplyPage })
// HeldPost gains: page: { url: string; card: PageCardDto | null; authorPhoto: string | null; picture: string | null } | null
//   (data: URIs, as in the lookup's answer: before approval the pictures have no address)
```

- [ ] **Step 1: Failing tests** (`page-cards-store.test.ts`, with `makeTestApp`): 
  - `add` then `recent` with the address **asked** returns it, for the same member only, and not after 24 h;
  - `t.service.submitPost(ann, 'hi', undefined, undefined, { url: 'https://jane.example/a', cardId })`: the projected item (`GET /timeline`) has `parentResolutionState: 'none'`, `replyAddress` and `inReplyToRef` equal to the address, and the card in `pageCard`; a queued `expand` job exists; `t.webmentions.outgoing(id)!.replyAddress` is the address;
  - with `cardId: null`: `pageCard` null, address kept; an ordinary post and an ordinary reply: `pageCard` null;
  - editing the post keeps both;
  - a waiting member: `submitPost` → held, `listHeld` shows `page`, `approve` publishes with address and card;
  - `sweep`: an unused card goes after a day, one used by a post or a waiting post stays; deleting the post (`DELETE /posts/:id`) and sweeping removes it; deleting its reader's account too;
  - `itemsAt` finds a remote item by `http://www.` spelling, and not one whose feed is on another host;
  - the migration runs again after `user_version = 32` with the rows still there.

- [ ] **Step 2:** run → FAIL.

- [ ] **Step 3: Migration 33** appended to `MIGRATIONS`:

```ts
  // Migration 33 (2026-12-30, spec reply-to-any-page). Tables, not columns: see migration 31.
  // The pictures are last: SQLite reads through a blob to reach any column after it.
  [
    `CREATE TABLE IF NOT EXISTS page_cards (
      id TEXT PRIMARY KEY,
      read_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      asked TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT,
      summary TEXT,
      author_name TEXT,
      author_url TEXT,
      read_at TEXT NOT NULL,
      has_author_photo INTEGER NOT NULL,
      has_picture INTEGER NOT NULL,
      author_photo BLOB,
      picture BLOB
    )`,
    `CREATE INDEX IF NOT EXISTS page_cards_asked_idx ON page_cards(read_by, asked)`,
    `CREATE TABLE IF NOT EXISTS post_page_cards (
      post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
      card_id TEXT NOT NULL REFERENCES page_cards(id) ON DELETE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS post_page_cards_card_idx ON post_page_cards(card_id)`,
    `CREATE TABLE IF NOT EXISTS held_page_replies (
      held_post_id TEXT PRIMARY KEY REFERENCES held_posts(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      card_id TEXT REFERENCES page_cards(id) ON DELETE SET NULL
    )`,
    `CREATE INDEX IF NOT EXISTS held_page_replies_card_idx ON held_page_replies(card_id)`,
  ],
```

- [ ] **Step 4: The store:**

```ts
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import type { PageCardDto } from '../logical/types.ts'
import { siteOf } from '../webmentions/rules.ts'

export interface NewCard { asked: string; url: string; title: string | null; summary: string | null; author: { name: string | null; url: string | null } | null; authorPhoto: Buffer | null; picture: Buffer | null }
export type ReplyPage = { url: string; cardId: string | null }

const DAY_MS = 86_400_000
const dayBefore = (now: string): string => new Date(Date.parse(now) - DAY_MS).toISOString()

export function cardDto(raw: Database.Database, id: string): PageCardDto | null {
  const r = raw.prepare(
    `SELECT url, title, summary, author_name AS name, author_url AS authorUrl, has_author_photo AS photo, has_picture AS picture FROM page_cards WHERE id = ?`,
  ).get(id) as { url: string; title: string | null; summary: string | null; name: string | null; authorUrl: string | null; photo: number; picture: number } | undefined
  if (!r) return null
  return {
    id, url: r.url, site: siteOf(r.url), title: r.title, summary: r.summary,
    author: r.name || r.authorUrl ? { name: r.name, url: r.authorUrl } : null,
    authorPhoto: r.photo === 1, picture: r.picture === 1,
  }
}

// What RSC read of pages that members answer. A card never changes; reading again makes another.
export class SqlitePageCards {
  private raw: Database.Database

  constructor(raw: Database.Database) {
    this.raw = raw
  }

  add(userId: string, c: NewCard, now: string): PageCardDto {
    const id = randomUUID()
    this.raw.prepare(
      `INSERT INTO page_cards (id, read_by, asked, url, title, summary, author_name, author_url, read_at, has_author_photo, has_picture, author_photo, picture)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, userId, c.asked, c.url, c.title, c.summary, c.author?.name ?? null, c.author?.url ?? null, now, c.authorPhoto ? 1 : 0, c.picture ? 1 : 0, c.authorPhoto, c.picture)
    return cardDto(this.raw, id)!
  }

  recent(userId: string, asked: string, now: string): PageCardDto | undefined {
    const id = this.raw.prepare(`SELECT id FROM page_cards WHERE read_by = ? AND asked = ? AND read_at > ? ORDER BY read_at DESC LIMIT 1`)
      .pluck().get(userId, asked, dayBefore(now)) as string | undefined
    return id === undefined ? undefined : cardDto(this.raw, id) ?? undefined
  }

  // Only whoever had it read may publish with it.
  ofReader(id: string, userId: string): { url: string } | undefined {
    return this.raw.prepare(`SELECT url FROM page_cards WHERE id = ? AND read_by = ?`).get(id, userId) as { url: string } | undefined
  }

  pictures(id: string): { author: Buffer | null; picture: Buffer | null } | undefined {
    return this.raw.prepare(`SELECT author_photo AS author, picture FROM page_cards WHERE id = ?`).get(id) as { author: Buffer | null; picture: Buffer | null } | undefined
  }

  posts(id: string): string[] {
    return this.raw.prepare(`SELECT post_id FROM post_page_cards WHERE card_id = ?`).pluck().all(id) as string[]
  }

  sweep(now: string): number {
    return this.raw.prepare(
      `DELETE FROM page_cards WHERE read_at < ? AND NOT EXISTS (SELECT 1 FROM post_page_cards p WHERE p.card_id = page_cards.id)
         AND NOT EXISTS (SELECT 1 FROM held_page_replies h WHERE h.card_id = page_cards.id)`,
    ).run(dayBefore(now)).changes
  }
}
```

- [ ] **Step 5: Wire it.**
  - `local.ts createLocalPost`: input gains `replyPage?: ReplyPage`. `const page = parentLogicalItemId ? undefined : input.replyPage`. The `in_reply_to` value becomes `parentLogicalItemId ? input.answersPage ?? inReplyToRef : page?.url ?? null`. After the `INSERT`: `if (page?.cardId) tx.prepare('INSERT INTO post_page_cards (post_id, card_id) VALUES (?, ?)').run(id, page.cardId)`. `buildDto` gets `inReplyToRef: inReplyToRef ?? page?.url ?? null` and `pageCard: null` beside `replyAddress: null`.
  - `projector.ts`: in `projectLocal`, `pageCard: post.in_reply_to && !post.in_reply_to_post_id ? pageCardOf(tx, post.id) : null`; `null` in `projectRemote` and `localRemovals`.

```ts
function pageCardOf(tx: ReadTx, postId: string): PageCardDto | null {
  const id = tx.prepare(`SELECT card_id FROM post_page_cards WHERE post_id = ?`).pluck().get(postId) as string | undefined
  return id === undefined ? null : cardDto(tx, id)
}
```
  - `store.ts` passes the input through; `service.createLocalPostAs` and `submitPost` gain a last parameter `replyPage?: ReplyPage`.
  - `people-sqlite.ts`: `hold` also writes `held_page_replies`; `listHeld` left-joins it and maps to `page`, pictures by `jpegUri` (at most ten posts wait, so its other callers may carry them too); `approve` passes `replyPage: h.page ? { url: h.page.url, cardId: h.page.card?.id ?? null } : undefined`.
  - `webmentions/store.ts`:

```ts
// The items whose permalink this page is, under the usual spellings.
export function itemsAt(raw: Database.Database, page: string): string[] {
  return raw.prepare(
    `SELECT k.logical_item_id FROM (SELECT ? AS page) w JOIN logical_identity_keys_v2 k ON k.kind = 'permalink' AND k.key IN (${SPELLINGS})`,
  ).pluck().all(page) as string[]
}
```
  - `sqlite.ts`: `readonly pageCards: SqlitePageCards`, built like `profiles`; `service` exposes `pageCards: repo.pageCards`; `sweepHousekeeping` gets it as a further optional parameter with `sweep(now)`, called after the webmentions sweep; `server.ts` passes `repo.pageCards`.

- [ ] **Step 6:** the new tests, then `npx vitest run --maxWorkers=6 && npx tsc --noEmit`. Two kinds of existing test change, and nothing else in them: whole items gain `pageCard: null` (`dto-helper.ts`, `logical-threading.test.ts`), and the version 32 becomes 33 (`migrations`, `logical-schema`, `people`, `profiles-store`, `webmention-store`).
- [ ] **Step 7: Commit** `feat(core): posts can answer any web page`

---

### Task 3: Look a page up, and publish the reply

**Files:**
- Create: `core/src/domain/page-lookup.ts`, `core/src/api/page-card-routes.ts`, `core/test/page-lookup.test.ts`
- Modify: `core/src/domain/fetch-page.ts`, `core/src/api/profile-routes.ts` (`ProfileTools.fetchJson`), `core/src/api/app.ts`, `core/src/logical/store.ts` (`itemsAt`), `core/test/profile-routes.test.ts` (setup only)

**Interfaces — Consumes:** Tasks 1 and 2. **Produces (JSON of `POST /me/page-cards` with `{ url }`, always 200 unless the body is invalid):**
```ts
export type Looked =
  | { kind: 'post'; id: string }
  | { kind: 'card'; card: PageCardDto; authorPhoto: string | null; picture: string | null } // data: URIs
  | { kind: 'bare'; url: string; why: string }
  | { kind: 'refused'; why: string }
```
`POST /posts` also takes `replyPage: { card: string } | { url: string }`. `GET /page-cards/:id/author.jpg` and `/picture.jpg`.

- [ ] **Step 1: Failing tests** (`page-lookup.test.ts`; `makeTestApp({ profiles: { fetchPage, fetchPicture, fetchJson, checker } })` with `vi.fn`s that answer by address, as in `profile-routes.test.ts`):
  - address of our own `/post/:id`, local and remote → `post`; an unknown one and `/about` → `refused`, no fetch; `ftp://x`, `''`, `https://u:p@x.test/`, one of over 2,048 characters → `refused`; `example.com:8080/x` and `example.com` mean `https`;
  - a remote item's link, `http://` for `https://` → `post`, no fetch; a page that answers from such an address after a redirect → `post`;
  - a readable page → `card`, both pictures as `data:image/jpeg`; asked again → same card id, `fetchPage` called once, also when it had redirected;
  - author's address on the same site without a photo → that page is read once and fills name and photo; on another site → not fetched;
  - no entry, oEmbed link → `fetchJson` called, author and thumbnail used, `html` ignored; a title of the page's own stays;
  - `gone` → `bare` "There is no page at that address."; unreachable → `bare` with its reason; a page that cannot be parsed → `bare`;
  - a picture that fails → the card without it;
  - nothing answers for the author's page → the card with what there is (call `createPageLookup` directly, with `limitMs: 300` and a `fetchPage` that never settles for that address; no fake timers, the page thread is real);
  - a guest → 403; the 31st lookup of a member, and the 6th of one who waits → `bare` with the sentence about the limit; a second lookup while one runs → `bare` "RSC is still reading other pages. Try again in a moment.";
  - `POST /posts` with a card → published with the address of the card, whatever else the body says; somebody else's card and an unknown one → 409 `that page has to be read again`; `{ url }` → kept without fragment; `{ url }` on our own site or not an address → 400; together with `inReplyTo` → 400; a guest → 403; waiting member → 202 and `GET /me/held-posts` shows `page`;
  - pictures: 200 with `cache-control: public, max-age=600` once a post uses the card; 404 before, after the post is deleted, and for a picture that is not there.

- [ ] **Step 2:** run → FAIL.

- [ ] **Step 3: JSON through the same guard.** In `fetch-page.ts`, `createPageFetcher(deps, want = HTML)`:

```ts
interface Want { accept: string; type: RegExp; maxChars: number; not: string }
const HTML: Want = { accept: FETCH_HEADERS.accept, type: /^(text\/html|application\/xhtml\+xml)\s*(;|$)/i, maxChars: MAX_CHARS, not: 'that address is not a web page' }
export const JSON_ANSWER: Want = { accept: 'application/json', type: /^(application|text)\/([a-z.+-]*\+)?(json|javascript)\s*(;|$)/i, maxChars: 100_000, not: 'that address does not give JSON' }
```
The headers, type test, size and sentence come from `want`; nothing else changes. `ProfileTools` gains `fetchJson: (url: string) => Promise<PageAnswer>`, made with `createPageFetcher({ isTombstoned }, JSON_ANSWER)`.

- [ ] **Step 4: `core/src/domain/page-lookup.ts`:**

```ts
// An address a member wants to answer: a post RSC has, a page it could read, or neither
// (spec 2026-12-30-reply-to-any-page §1-3).
import { squarePicture } from '../cards/draw.ts'
import type { PhotoAnswer } from '../cards/photo.ts'
import { fixedWindow } from '../fixed-window.ts'
import { raceDeadline } from '../logical/acquisition.ts'
import type { PageCardDto } from '../logical/types.ts'
import type { SqlitePageCards } from '../storage/page-cards-sqlite.ts'
import { siteOf, webUrl } from '../webmentions/rules.ts'
import type { PageAnswer } from './fetch-page.ts'
import type { CardAuthor, PageRead } from './page-card.ts'
import { cut } from './profile.ts'
import type { readPageCard, readPageProfile } from './read-page.ts'

const HOUR_MS = 3_600_000
const LIMIT_MS = 20_000
const MAX_OPEN = 3
const BUSY = 'RSC is still reading other pages. Try again in a moment.'
const TOO_MANY = 'You have looked up many pages. Try again in an hour, or publish with the address alone.'

export type Found =
  | { kind: 'post'; id: string }
  | { kind: 'card'; card: PageCardDto }
  | { kind: 'bare'; url: string; why: string }
  | { kind: 'refused'; why: string }

export interface LookupDeps {
  publicUrl: string | null
  cards: SqlitePageCards
  visibleItem: (id: string) => boolean
  itemsAt: (page: string) => string[]
  fetchPage: (url: string) => Promise<PageAnswer>
  fetchJson: (url: string) => Promise<PageAnswer>
  fetchPicture: (url: string) => Promise<PhotoAnswer>
  readCard: typeof readPageCard
  readProfile: typeof readPageProfile
  limitMs?: number
}

const sentence = (why: string): string => `${why[0].toUpperCase()}${why.slice(1).replace(/\.$/, '')}.`

export function createPageLookup(deps: LookupDeps) {
  const { publicUrl, cards } = deps
  const members = fixedWindow(HOUR_MS, 30), waiting = fixedWindow(HOUR_MS, 5), all = fixedWindow(HOUR_MS, 200)
  const busy = new Set<string>()

  // What needs no request. Null: some other page.
  function known(u: URL): Found | null {
    if (publicUrl !== null && siteOf(u.href) === siteOf(publicUrl)) {
      const id = /^\/post\/([^/]+)\/?$/.exec(u.pathname)?.[1]
      return id && deps.visibleItem(id) ? { kind: 'post', id } : { kind: 'refused', why: 'That is a page of this site. You can reply to its posts.' }
    }
    const id = deps.itemsAt(u.href).find(deps.visibleItem)
    return id === undefined ? null : { kind: 'post', id }
  }

  async function read(userId: string, asked: string): Promise<Found> {
    const until = Date.now() + (deps.limitMs ?? LIMIT_MS)
    // An extra that fails or comes too late is left out.
    const extra = <T>(work: () => Promise<T>): Promise<T | null> => {
      const left = until - Date.now()
      return left <= 0 ? Promise.resolve(null) : raceDeadline(work(), left).catch(() => null)
    }
    const answer = await extra(() => deps.fetchPage(asked))
    if (!answer) return { kind: 'bare', url: asked, why: 'That page took too long to answer.' }
    if (answer.kind === 'gone') return { kind: 'bare', url: asked, why: 'There is no page at that address.' }
    if (answer.kind !== 'page') return { kind: 'bare', url: asked, why: sentence(answer.why) }
    const at = webUrl(answer.url)
    if (!at) return { kind: 'bare', url: asked, why: 'That page could not be read.' }
    const there = known(at)
    if (there) return there
    const page = await extra(() => deps.readCard(answer.html, answer.url))
    if (!page) return { kind: 'bare', url: at.href, why: 'That page could not be read.' }

    const { author, title, picture } = await more(page, at, extra)
    const image = async (url: string | null): Promise<Buffer | null> => url === null ? null : extra(async () => {
      const got = await deps.fetchPicture(url)
      return 'ok' in got ? squarePicture(got.ok) : null
    })
    const photo = await image(author?.photo ?? null)
    return { kind: 'card', card: cards.add(userId, {
      asked, url: at.href, title, summary: page.summary, author, authorPhoto: photo, picture: await image(picture),
    }, new Date().toISOString()) }
  }

  // At most one request more: the author's page on the same site, or oEmbed.
  async function more(page: PageRead, at: URL, extra: <T>(work: () => Promise<T>) => Promise<T | null>): Promise<{ author: CardAuthor | null; title: string | null; picture: string | null }> {
    const { author, title, picture, oembed } = page
    const home = author?.url
    if (author && home && (!author.name || !author.photo) && siteOf(home) === siteOf(at.href) && webUrl(home)?.href !== at.href) {
      const card = await extra(async () => {
        const answer = await deps.fetchPage(home)
        return answer.kind === 'page' && siteOf(answer.url) === siteOf(at.href) ? (await deps.readProfile(answer.html, answer.url)).card : null
      })
      return { title, picture, author: { ...author, name: author.name ?? (cut(card?.name ?? null, 100) || null), photo: author.photo ?? card?.photo ?? null } }
    }
    if (!oembed) return { author, title, picture }
    const said = await extra(async () => {
      const answer = await deps.fetchJson(oembed)
      return answer.kind === 'page' ? JSON.parse(answer.html) as Record<string, unknown> : null
    })
    // Its `html` is never used.
    const text = (key: string, max: number): string | null => { const v = said?.[key]; return typeof v === 'string' ? cut(v, max) || null : null }
    const name = text('author_name', 100)
    return {
      author: name ? { name, url: webUrl(said?.author_url)?.href ?? null, photo: null } : author,
      title: title ?? text('title', 200), picture: picture ?? webUrl(said?.thumbnail_url)?.href ?? null,
    }
  }

  return async function lookUp(user: { id: string; waits: boolean }, typed: string): Promise<Found> {
    const s = typed.trim()
    const u = webUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`)
    if (!u || !u.hostname.includes('.')) return { kind: 'refused', why: 'That is not a web address.' }
    const here = known(u)
    if (here) return here
    const had = cards.recent(user.id, u.href, new Date().toISOString())
    if (had) return { kind: 'card', card: had }
    if (busy.has(user.id) || busy.size >= MAX_OPEN) return { kind: 'bare', url: u.href, why: BUSY }
    // The member's own share first, so that someone out of it uses none of everyone's.
    if (!(user.waits ? waiting : members).take(user.id) || !all.take()) return { kind: 'bare', url: u.href, why: TOO_MANY }
    busy.add(user.id)
    try {
      return await read(user.id, u.href)
    } finally {
      busy.delete(user.id)
    }
  }
}
```

- [ ] **Step 5: `core/src/api/page-card-routes.ts`:** 

```ts
import type { Hono, MiddlewareHandler } from 'hono'
import type { createPageLookup } from '../domain/page-lookup.ts'
import type { Service } from '../domain/service.ts'
import { jpegUri } from '../storage/profiles-sqlite.ts'
import { jsonWrite } from './app.ts'
import { registeredOnly } from './auth.ts'

export function mountPageCardRoutes(app: Hono, { service, authed, lookUp, visibleItem }: {
  service: Service
  authed: MiddlewareHandler
  lookUp: ReturnType<typeof createPageLookup>
  visibleItem: (id: string) => boolean
}): void {
  const uri = (b: Buffer | null | undefined): string | null => (b ? jpegUri(b) : null)

  app.post('/me/page-cards', authed, registeredOnly(), jsonWrite, async (c) => {
    const body = await c.req.json().catch(() => null) as { url?: unknown } | null
    if (typeof body?.url !== 'string') return c.json({ error: 'url invalid' }, 400)
    const { id } = c.get('coreUser')
    const found = await lookUp({ id, waits: !service.people.isVisible(id) }, body.url)
    if (found.kind !== 'card') return c.json(found)
    // Inside the answer: until a post uses the card, its pictures have no address.
    const pictures = service.pageCards.pictures(found.card.id)
    return c.json({ ...found, authorPhoto: uri(pictures?.author), picture: uri(pictures?.picture) })
  })

  for (const which of ['author', 'picture'] as const) {
    app.get(`/page-cards/:id/${which}.jpg`, (c) => {
      const id = c.req.param('id')
      const jpeg = service.pageCards.posts(id).some(visibleItem) ? service.pageCards.pictures(id)?.[which] : null
      if (!jpeg) return c.json({ error: 'not found' }, 404)
      return c.body(new Uint8Array(jpeg), 200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=600', 'x-content-type-options': 'nosniff' })
    })
  }
}
```

- [ ] **Step 6: `app.ts`.** Build the lookup from `profileTools`, `service.pageCards`, `deps.logical.store.replyTargetVisible` and a new store read `itemsAt(page)` in `core/src/logical/store.ts` (wrapping `itemsAt` in `db.read`), and mount the routes after `mountProfileRoutes`. In `POST /posts`, after `answered`:

```ts
    let page: ReplyPage | undefined
    if (replyPage !== undefined) {
      const { card, url } = (typeof replyPage === 'object' && replyPage !== null ? replyPage : {}) as { card?: unknown; url?: unknown }
      if (inReplyTo !== undefined) return c.json({ error: 'replyPage invalid' }, 400)
      if (c.get('sessionIsAnonymous') !== false) return c.json({ error: 'registration required' }, 403)
      if (isString(card, 1, 64)) {
        // The address comes from the card, and nothing the card says comes from the browser.
        const read = service.pageCards.ofReader(card, c.get('coreUser').id)
        if (!read) return c.json({ error: 'that page has to be read again' }, 409)
        page = { url: read.url, cardId: card }
      } else {
        const u = webUrl(url)
        if (!u || (feeds.publicUrl && siteOf(u.href) === siteOf(feeds.publicUrl))) return c.json({ error: 'replyPage invalid' }, 400)
        page = { url: u.href, cardId: null }
      }
    }
```
and `service.submitPost(me, content, replyTarget, answered, page)`. Check what `/api/v1` lets through: its own create route (`logical-routes/personal.ts`) must stay without `replyPage`.

- [ ] **Step 7:** new tests, whole core suite, `tsc`. **Step 8: Commit** `feat(core): look up a page and publish a reply to it`

---

### Task 4: The page `/reply`

**Files:**
- Create: `web/src/routes/reply/+page.server.ts`, `+page.svelte`, `reply.test.ts`, `reply.render.test.ts`; `web/src/routes/page-card/[id]/author.jpg/+server.ts`, `…/picture.jpg/+server.ts`; `web/src/lib/PageCard.svelte`
- Modify: `web/src/lib/api.ts`, `web/src/lib/types.ts`, `web/src/lib/logical-types.ts`, `web/src/lib/PostBody.svelte`, `web/src/routes/+page.svelte`, `web/src/routes/+layout.svelte`

**Interfaces — Produces:**
```ts
// types.ts
export interface PageCardInfo { id: string; url: string; site: string; title: string | null; summary: string | null; author: { name: string | null; url: string | null } | null; authorPhoto: boolean; picture: boolean }
// TimelineEntry gains pageCard?: PageCardInfo | null; logicalToEntry copies dto.pageCard ?? null
// api.ts
export type LookedUp = { kind: 'post'; id: string } | { kind: 'card'; card: PageCardInfo; authorPhoto: string | null; picture: string | null } | { kind: 'bare'; url: string; why: string } | { kind: 'refused'; why: string }
export const lookUpPage: (f: typeof fetch, url: string) => Promise<LookedUp>   // call(f, 'POST', '/me/page-cards', { url })
// createPost: input gains replyPage?: { card: string } | { url: string }; the error gains .status; result is { held: boolean; id: string | null }:
//   res.status === 202 ? { held: true, id: null } : { held: false, id: (await res.json().catch(() => null))?.post?.id ?? null }
// PageCard.svelte props: { url: string; card?: PageCardInfo | null; mf?: boolean; authorSrc?: string | null; pictureSrc?: string | null }
```

- [ ] **Step 1: Failing tests.**
  - `reply.test.ts` (load and action, with a fake `fetch` as in `for-you.test.ts`): signed out → `{ who: 'out' }` and **no request to core**; guest → `{ who: 'guest' }`, none either; no `to` → `{ who: 'member', looked: null }`; `kind: 'post'` → redirect 303 to `/post/<id>#reply`; card, bare and refused are handed on; core down → `refused` with "The server could not be reached. Try again in a moment."; action: empty text → 400 with it; card → `replyPage: { card }` and redirect to `/post/<id>`; held → `/?held=1`; 409 `that page has to be read again` → 409 with the text kept and "That page has to be read again. Look at the card, then publish."; the other 409, ten posts waiting, keeps its own sentence; a data request with `to` makes no request to core; without a card → `replyPage: { url }`.
  - `reply.render.test.ts`: the address field has a label and the value of `to`; the card shows the host beside the name; hostile title and name stay text; the form carries only `card` or `url`, never a title; the bookmark link holds the site's own origin; `PostBody` renders `data-sveltekit-preload-data="off"` on its body.

- [ ] **Step 2:** run → FAIL.

- [ ] **Step 3: `+page.server.ts`:**

```ts
import { fail, redirect } from '@sveltejs/kit'
import { createPost, lookUpPage, type LookedUp } from '#lib/api.ts'
import { authedFetch, cookieHeader, hasSession } from '#lib/server/session.ts'
import type { Actions, PageServerLoad } from './$types'

// Reads a page someone else may have chosen, just by being opened. Hence only for members,
// and core counts it against their hour. Pointing at a link to here makes a data request:
// that only fills in the address, wherever on the site a stranger's link stands.
export const load: PageServerLoad = async ({ url, cookies, fetch, parent, isDataRequest }) => {
	const to = url.searchParams.get('to')?.trim() ?? ''
	const page = { to, origin: url.origin, looked: null as LookedUp | null }
	if (!hasSession(cookies)) return { ...page, who: 'out' as const }
	const { me } = await parent()
	if (!me) return { ...page, who: 'out' as const }
	if (me.isAnonymous) return { ...page, who: 'guest' as const }
	if (!to || isDataRequest) return { ...page, who: 'member' as const }
	const looked = await lookUpPage(authedFetch(fetch, url.origin, cookieHeader(cookies)), to)
		.catch((): LookedUp => ({ kind: 'refused', why: 'The server could not be reached. Try again in a moment.' }))
	if (looked.kind === 'post') redirect(303, `/post/${encodeURIComponent(looked.id)}#reply`)
	return { ...page, who: 'member' as const, looked }
}

export const actions = {
	publish: async ({ request, url, cookies, fetch }) => {
		const form = await request.formData()
		const content = String(form.get('content') ?? '').trim()
		if (!content) return fail(400, { error: 'Write something first.', content })
		const card = String(form.get('card') ?? '')
		let done: { held: boolean; id: string | null }
		try {
			done = await createPost(authedFetch(fetch, url.origin, cookieHeader(cookies)), { content, replyPage: card ? { card } : { url: String(form.get('url') ?? '') } })
		} catch (err) {
			const { status, message } = err as Error & { status?: number }
			// 409 also says that ten posts wait already. The form is a plain one, so this load
			// runs again and reads the page anew.
			if (status === 409 && message === 'that page has to be read again') return fail(409, { error: 'That page has to be read again. Look at the card, then publish.', content })
			return fail(status && status < 500 ? 400 : 500, { error: message || 'reply failed', content })
		}
		redirect(303, done.held || !done.id ? '/?held=1' : `/post/${done.id}`)
	}
} satisfies Actions
```
- [ ] **Step 4: `PageCard.svelte`:**

```svelte
<script lang="ts">
	import type { PageCardInfo } from './types'
	import { linkText } from './link'

	// What a post answers, when that is a page elsewhere. Every word is a stranger's: text only.
	// The host stands beside the name, since a page can claim any name. `mf` marks it as the
	// post's in-reply-to; then `url` is the post's replyAddress.
	let { url, card = null, mf = false, authorSrc, pictureSrc }: { url: string; card?: PageCardInfo | null; mf?: boolean; authorSrc?: string | null; pictureSrc?: string | null } = $props()

	const of = (which: 'author' | 'picture') => (card ? `/page-card/${card.id}/${which}.jpg` : null)
	const photo = $derived(card?.authorPhoto ? (authorSrc ?? of('author')) : null)
	const picture = $derived(card?.picture ? (pictureSrc ?? of('picture')) : null)
	const title = $derived(card?.title ?? null)
</script>

<div class={['page-card', mf && 'u-in-reply-to h-cite']}>
	<div class="said">
		<span class="label">In reply to</span>
		{#if card}
			<div class="who">
				{#if card.author?.name}
					<span class={['by', mf && 'p-author h-card']}>
						{#if photo}<img class={['avatar', 'grayscale', mf && 'u-photo']} src={photo} alt="" width="28" height="28" loading="lazy" />{/if}
						<strong class:p-name={mf}>{card.author.name}</strong>
						{#if mf && card.author.url}<a class="u-url" href={card.author.url} hidden>{card.author.name}</a>{/if}
					</span>
				{/if}
				<span class="site">{card.site}</span>
			</div>
			<a class={['title', mf && 'u-url', mf && (title || !card.summary) && 'p-name']} href={url} rel="nofollow noopener">{title ?? card.summary ?? linkText(url)}</a>
			{#if title && card.summary}<p class="summary">{card.summary}</p>{/if}
		{:else}
			<a class={['address', mf && 'u-url p-name']} href={url} rel="nofollow noopener">{linkText(url)}</a>
		{/if}
	</div>
	{#if picture}<img class="picture" src={picture} alt="" width="112" height="112" loading="lazy" />{/if}
</div>

<style>
	.page-card { display: flex; gap: var(--space-md); align-items: flex-start; padding: var(--space-md); background: var(--color-surface); }
	.said { flex: 1 1 0; min-width: 0; display: grid; gap: var(--space-sm); overflow-wrap: anywhere; }
	.who, .by { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-xs) var(--space-sm); }
	.site { color: var(--color-secondary); font-size: 0.8125rem; }
	.title { color: var(--color-foreground); text-decoration: none; font-weight: var(--font-heading-weight); font-size: 1.0625rem; line-height: 1.25; }
	.title:hover { color: var(--color-accent-text); }
	.summary { margin: 0; color: var(--color-secondary); font-size: 0.875rem; line-height: 1.5; }
	.picture { flex: none; display: block; object-fit: cover; }
	@media (max-width: 767px) { .picture { width: 80px; height: 80px; } }
</style>
```
A note's summary is not a title: when `title` is null, give the link weight 400 and 0.9375rem (`class:note={!title}`).

- [ ] **Step 5: `+page.svelte`.** Kicker "Reply", `h1` "Reply to a web page", then by `data.who`:
  - `out`: "Log in first, then open this page again." with `<a href="/login" target="_blank" rel="noopener">Log in in a new tab</a>`; `guest`: "Register to reply to pages on other sites." with `/register`;
  - no card and not bare: `<form method="GET" action="/reply" data-sveltekit-reload>` (a real page load, see `load`) with label "Address of the page", `<input id="to" name="to" type="text" inputmode="url" autocapitalize="none" spellcheck="false" value={data.to} required>`, button "Read the page", hint "RSC reads the page and shows you what it found. Nothing is published yet.", the reason if refused (`role="alert"`, tied by `aria-describedby`); below a 2px rule, "Reply from any page you are reading", its hint, and

```svelte
<a class="bookmark" href={`javascript:location.href=${JSON.stringify(`${data.origin}/reply?to=`)}+encodeURIComponent(location.href)`} onclick={(e) => e.preventDefault()}>Reply on RSC</a>
```
    shown only with JavaScript (post-mount flag, as `ComposerDialog` does);
  - card: `<PageCard url={card.url} {card} authorSrc={looked.authorPhoto} pictureSrc={looked.picture} />`; bare: `<PageCard url={looked.url} />` and the reason with "You can still publish: the address is shown." Then `<a href="/reply">Use another address</a>` and "RSC read this page once. The card stays as you see it here." (card only);
  - `<form method="POST" action={`?to=${encodeURIComponent(data.to)}&/publish`}>`, **without** `use:enhance` (it would not run `load` again after a refusal, and the page would keep a card that is gone), with the hidden field `card` **or** `url`, `MarkdownComposer` seeded from `form?.content`, button "Publish reply" and "If {site} takes webmentions, RSC tells it about your reply."

- [ ] **Step 6: The rest.** The two picture routes call `passCard(fetch, \`/page-cards/${encodeURIComponent(params.id)}/author.jpg\`)`. `PostBody`: `data-sveltekit-preload-data="off"` on `.body`, with a comment why. The link "Reply to a web page" to `/reply` below the composer in `.tools` and in the mobile menu's `#compose` group, for registered members.

- [ ] **Step 7:** `npx vitest run` and `npm run check` in web → PASS, 0 errors. Look at `/reply` at 360 and 1280px, light and dark, with and without JavaScript. **Step 8: Commit** `feat(web): reply to any web page`

---

### Task 5: Show the card with posts

**Files:**
- Modify: `web/src/lib/wedge.ts`, `web/src/routes/+page.svelte`, `web/src/routes/u/[handle]/+page.svelte`, `web/src/routes/u/[handle]/following/+page.svelte`, `web/src/routes/for-you/+page.svelte`, `web/src/routes/post/[id]/+page.svelte`, `web/src/routes/admin/review/+page.svelte`, `web/src/lib/api.ts` (`HeldPost.page`)
- Test: `web/src/lib/wedge.test.ts`, `page.render.test.ts`, `u/[handle]/profile.render.test.ts`, `post/[id]/thread.render.test.ts`, `admin/review/review.test.ts`

**Interfaces — Produces:**
```ts
// wedge.ts. The page elsewhere that a member's post answers, else null.
export function answeredPage(entry: TimelineEntry): string | null {
	return entry.source === 'local' && !entry.inReplyToPostId && isWeb(entry.replyAddress) ? entry.replyAddress : null
}
```

- [ ] **Step 1: Failing tests.** `answeredPage` for a local post with address and no parent, a local reply, a remote post, none. On home, profile and post page, with `microformats-parser`: exactly one `in-reply-to`, an `h-cite` with the address, the title and the author's name; without a card an `h-cite` with the address. No `u-in-reply-to` when the post stands inside another post's conversation. A hostile card stays text. Home list and review show address and card of a waiting reply.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** On each surface, before `PostBody` (for `/u/[handle]` and `/` with `mf`; on the post page `mf={isRoot}`; elsewhere without):

```svelte
{@const page = answeredPage(post)}
{#if page}<PageCard url={page} card={post.pageCard} mf />{:else if answers}<a class="u-in-reply-to" href={answers} hidden>in reply to</a>{/if}
```
Waiting posts: `{#if p.page}<PageCard url={p.page.url} card={p.page.card} authorSrc={p.page.authorPhoto} pictureSrc={p.page.picture} />{/if}`, with `p.page.authorPhoto` and `p.page.picture`, which core sends along since Task 2.
- [ ] **Step 4:** web tests and check, core tests touched. Look at home, profile, post page and review at 360 and 1280px, light and dark. **Step 5: Commit** `feat(web): show the page a post answers`

---

### Task 6: Both ends, documents, last checks

**Files:** `core/test/webmention-both-ends.test.ts`, `core/test/post-page.ts` (a hand-written copy of the post page's markup: add the card's `h-cite`), `docs/superpowers/documentation/{RUNNING,API}.md`, `design-system/rsc/MASTER.md`, `README.md`, `CLAUDE.md`, `docs/superpowers/specs/2026-12-29-indieweb-overall-design.md`, the spec's status

- [ ] **Step 1: Test.** Two sites that do not follow each other: Bob on the second looks up `https://one.test/post/<id>` through the real page fetcher, `readPageCard` and web's rendering (`postPage`), gets a card that names Ann and her text, publishes with it, the workers run, and Ann's site has one waiting reply from Bob whose page is his post. The page Bob's site serves names exactly the address the webmention named.
- [ ] **Step 2: Documents.** RUNNING: a section for members (how, the bookmark button, what the card shows, that it does not change) and operators (limits, what is stored), and **"Going back"** to version 32 as in spec §3. API: `pageCard` on items, and that `/api/v1` cannot publish such replies. MASTER: "Page card" beside "Responses". CLAUDE.md invariant: *"A page card's words come only from what core read; the browser sends its id. Its reader runs in the page thread."* Overall design: piece 4 built.
- [ ] **Step 3:** all suites (core alone, then web, mcp), `tsc`, `check`, `graphify update .`. `/ponytail-review` on the branch's diff. **Step 4: Commit** `docs: replies to any web page`

Then: whole-branch review on the most capable model, the real Cloudron image with a copy of a database at version 32, merge, push, deploy rsc.rmendes.net first, and a live reply from there to a post on rmendes.net.
