# Link Previews Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every page has its own title and preview tags, and every shared post shows a card drawn by RSC.

**Architecture:** `render/` holds the text rules both sides share. `core` draws JPEG cards (Takumi) behind three routes. `web` passes those routes on, and its root layout writes all preview tags once from the `meta` a page's `load` returns.

**Tech Stack:** Hono, SvelteKit 3 / Svelte 5, takumi-js 2.23.2, vitest.

**Spec:** `docs/superpowers/specs/2026-12-29-link-previews-design.md` (rev 2, approved)

## Global Constraints

- The only new dependency is `takumi-js`, exactly `2.23.2`, in `core`. Only `core/src/cards/draw.ts` and `core/scripts/site-card.ts` import it.
- Takumi never touches the network: `emoji: false`, images as bytes, fonts as bytes.
- Card: JPEG, 1200×630. Limits: 200 kept, 4 at a time, 20 waiting, photo 5 s / 5 MB / 16 megapixels / at least 5 KB / `https` only, failed photo retried after 10 minutes.
- Lengths: first words 70, description 200, card text 300 characters.
- Defaults: site name `RSC`; description "A social timeline built on open feeds, where people who post here and people who post from their own site are equal citizens."; image `/site-card.jpg`.
- No page writes `og:*`, `twitter:*`, `description` or `canonical` itself; only `MetaTags.svelte` does.
- `core/src` runs by type stripping: no parameter properties, import paths end in `.ts`. No raw hex in Svelte components.
- Stage explicit paths, never `git add -A`. No attribution lines in commits (this overrides CLAUDE.md's closing line, as in the recent history). Do not push.
- Before Task 1: `npx npm@12 ci` in the worktree root. Tests: `npm test -w core`, `npm test -w web`; types: `npm run typecheck -w core`, `npm run check -w web`.

---

### Task 1: Shared text rules

**Files:**
- Create: `render/src/plaintext.ts` (moved from `web/src/lib/plaintext.ts`), `render/src/card-text.ts`
- Modify: `render/src/render.ts` (append), `web/src/lib/server/render.ts`, and the importers `web/src/lib/PostBody.svelte:2`, `web/src/lib/server/admin-sources.ts:5`, `web/src/routes/admin/users/+page.server.ts:4`
- Test: `core/test/card-text.test.ts`, `core/test/plaintext.test.ts` (moved from `web/src/lib/plaintext.test.ts`)

**Interfaces — Produces:**
- `plaintext(html: string): string`
- `renderPostHtml(post: { content: string; contentMarkdown?: string | null; source: 'local' | 'remote' }): string` from `@rsc/render/src/render.ts`
- `DEFAULT_SITE_NAME`, `cut(text, max)`, `cardText(input): CardText`, `nameCard(input): NameCard` from `@rsc/render/src/card-text.ts`

- [ ] **Step 1: Move `plaintext`**

```bash
git mv web/src/lib/plaintext.ts render/src/plaintext.ts
git mv web/src/lib/plaintext.test.ts core/test/plaintext.test.ts
sed -i "s#'./plaintext'#'@rsc/render/src/plaintext.ts'#" core/test/plaintext.test.ts web/src/lib/PostBody.svelte
sed -i "s#'\#lib/plaintext.ts'#'@rsc/render/src/plaintext.ts'#" web/src/lib/server/admin-sources.ts web/src/routes/admin/users/+page.server.ts
grep -rn "lib/plaintext\|'./plaintext'" web/src   # expect no output
```

- [ ] **Step 2: Move `renderPostHtml`**

Append to `render/src/render.ts`:

```ts
// Which path a post takes through the gate: source:markdown → local-compose markdown →
// remote HTML. Shared, so a drawn card (core) and the page (web) read the same text.
export function renderPostHtml(post: { content: string; contentMarkdown?: string | null; source: 'local' | 'remote' }): string {
  const md = post.contentMarkdown ?? (post.source === 'local' ? post.content : null)
  return md !== null ? renderMarkdown(md) : sanitize(post.content)
}
```

Replace `web/src/lib/server/render.ts` with:

```ts
import { renderPostHtml } from '@rsc/render/src/render.ts'

// The XSS gate, and the choice of path through it, live in render/src/render.ts
// (@rsc/render). This is web's only source of display HTML.
export { renderPostHtml }

export function enrichEntries<T extends { content: string; contentMarkdown?: string | null; source: 'local' | 'remote' }>(entries: T[]): (T & { contentHtml: string })[] {
	return entries.map((e) => ({ ...e, contentHtml: renderPostHtml(e) }))
}
```

- [ ] **Step 3: Write the failing test** `core/test/card-text.test.ts`

```ts
import { test, expect } from 'vitest'
import { cardText, cut, nameCard } from '@rsc/render/src/card-text.ts'

const base = { title: null as string | null, author: 'Ann', html: '<p>Hello <b>there</b></p>', enclosures: [], siteName: 'RSC' }

test('cut ends at a word, drops trailing punctuation, counts characters not code units', () => {
  expect(cut('short', 70)).toBe('short')
  expect(cut('one two, three', 10)).toBe('one two…')
  expect(cut('a'.repeat(100), 10)).toBe('a'.repeat(9) + '…')
  expect(cut('🎉'.repeat(5), 5)).toBe('🎉'.repeat(5))
})

test('a titled post leads with its title and names the author in the description', () => {
  expect(cardText({ ...base, title: 'My day' })).toEqual({
    headline: 'My day', ogTitle: 'My day', description: 'Ann: Hello there', body: 'My day', photo: null, drawable: true,
  })
})

test('an untitled post leads with its first words and is titled by its author', () => {
  const t = cardText({ ...base, html: `<p>${'word '.repeat(100)}</p>` })
  expect(t.ogTitle).toBe('Ann')
  expect([...t.headline].length).toBeLessThanOrEqual(70)
  expect([...t.description].length).toBeLessThanOrEqual(200)
  expect([...t.body].length).toBeLessThanOrEqual(300)
  expect(t.headline.endsWith('…')).toBe(true)
})

test('a post with nothing to read says who posted it', () => {
  expect(cardText({ ...base, html: '' })).toMatchObject({ headline: 'Post by Ann', description: 'Post by Ann', body: 'Post by Ann' })
  expect(cardText({ ...base, title: 'T', html: '' }).description).toBe('By Ann')
})

test('escaped markup stays text', () => {
  expect(cardText({ ...base, html: '<p>&lt;script&gt; &amp; co</p>' }).body).toBe('<script> & co')
})

test('the photo is the first https image attachment, else the first https <img>', () => {
  const html = '<img src="http://x.test/a.jpg" /><img src="https://x.test/b.jpg?a=1&amp;b=2" loading="lazy" />'
  expect(cardText({ ...base, html }).photo).toBe('https://x.test/b.jpg?a=1&b=2')
  const enclosures = [{ url: 'https://x.test/s.mp3', mimeType: 'audio/mpeg' }, { url: 'https://x.test/p', mimeType: 'image/png' }]
  expect(cardText({ ...base, html, enclosures }).photo).toBe('https://x.test/p')
  expect(cardText({ ...base, enclosures: [{ url: 'https://x.test/p.WEBP?x', mimeType: null }] }).photo).toBe('https://x.test/p.WEBP?x')
})

test('only Latin letters, digits, punctuation and emoji are drawable, in every string on the card', () => {
  expect(cardText({ ...base, html: '<p>Žluťoučký — « déjà » 🎉 100 €</p>' }).drawable).toBe(true)
  expect(cardText({ ...base, html: '<p>静かな復活</p>' }).drawable).toBe(false)
  expect(cardText({ ...base, author: 'Анна' }).drawable).toBe(false)
  expect(cardText({ ...base, siteName: 'サイト' }).drawable).toBe(false)
})

test('a name card checks both of its lines', () => {
  expect(nameCard({ name: 'Ann Lee', line: '@ann', siteName: 'RSC' })).toEqual({ body: 'Ann Lee', drawable: true })
  expect(nameCard({ name: '山田', line: '@y', siteName: 'RSC' }).drawable).toBe(false)
})
```

- [ ] **Step 4: Run it, expect failure:** `npm test -w core -- card-text plaintext` → card-text fails to import; plaintext passes.

- [ ] **Step 5: Create `render/src/card-text.ts`**

```ts
import { plaintext } from './plaintext.ts'

// What a post or a person says about itself outside RSC. web writes the preview tags
// from this and core draws the card from it, so the two cannot disagree.

export const DEFAULT_SITE_NAME = 'RSC'

export interface CardInput {
  title: string | null
  author: string
  html: string // sanitized (renderPostHtml)
  enclosures?: { url: string; mimeType: string | null }[]
  siteName: string
}
export interface CardText {
  headline: string // for <title>
  ogTitle: string
  description: string
  body: string // the large text on the card
  photo: string | null
  drawable: boolean
}
export interface NameCard { body: string; drawable: boolean }

export function cut(text: string, max: number): string {
  const chars = [...text]
  if (chars.length <= max) return text
  const head = chars.slice(0, max - 1).join('')
  const space = head.lastIndexOf(' ')
  return (space > head.length / 2 ? head.slice(0, space) : head).replace(/[\s,;:.–—-]+$/, '') + '…'
}

// The bundled fonts cover Latin and emoji. Common/Inherited hold digits, punctuation,
// symbols, emoji and combining marks. ponytail: a rare symbol the fonts lack still
// passes and draws as a box; check the fonts' own coverage if that is ever seen.
const DRAWABLE = /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]*$/u
const drawable = (...strings: string[]): boolean => strings.every((s) => DRAWABLE.test(s))

function photoOf(html: string, enclosures: CardInput['enclosures'] = []): string | null {
  const isImage = (e: { url: string; mimeType: string | null }): boolean =>
    e.mimeType ? e.mimeType.startsWith('image/') : /\.(png|jpe?g|gif|webp)(\?|$)/i.test(e.url)
  const attached = enclosures.find((e) => e.url.startsWith('https://') && isImage(e))
  if (attached) return attached.url
  // The sanitizer writes src="…" with & escaped, and nothing else inside an https URL.
  const src = /<img[^>]* src="(https:\/\/[^"]+)"/.exec(html)?.[1]
  return src ? src.replace(/&amp;/g, '&') : null
}

export function cardText({ title: rawTitle, author, html, enclosures, siteName }: CardInput): CardText {
  const title = rawTitle?.replace(/\s+/g, ' ').trim() || null
  const text = plaintext(html)
  const nothing = `Post by ${author}`
  const body = cut(title ?? (text || nothing), 300)
  return {
    headline: title ? cut(title, 200) : cut(text || nothing, 70),
    ogTitle: title ? cut(title, 200) : author,
    description: title ? (text ? cut(`${author}: ${text}`, 200) : `By ${author}`) : cut(text || nothing, 200),
    body,
    photo: photoOf(html, enclosures),
    drawable: drawable(body, author, siteName),
  }
}

export function nameCard({ name, line, siteName }: { name: string; line: string; siteName: string }): NameCard {
  return { body: cut(name, 300), drawable: drawable(name, line, siteName) }
}
```

- [ ] **Step 6: Run everything:** `npm test -w core -- card-text plaintext render` PASS; `npm test -w web`, both type checks PASS.
- [ ] **Step 7: Commit** `refactor: share post text rules between core and web` (the files above).

---

### Task 2: Site name, description and image settings

**Files:**
- Modify: `core/src/api/app.ts` (after `readSwitches`; `/instance/config`; `GET` and `PATCH /admin/settings`), `core/src/api/logical-routes/admin.ts:3,148-156`, `web/src/lib/api.ts:99-114,220-253`, `web/src/lib/types.ts`, `web/src/routes/+layout.server.ts`, `web/src/routes/admin/settings/+page.server.ts`, `web/src/routes/admin/settings/+page.svelte`
- Test: `core/test/site-settings.test.ts`; extend `web/src/routes/admin/settings/settings-action.test.ts`; update exact-shape assertions in `core/test/admin-settings.test.ts`, `core/test/admin-api-routes.test.ts`, `web/src/routes/layout.load.test.ts`

**Interfaces — Produces:**
- Core wire, on all three GETs: `site: { name: string | null; description: string | null; imageUrl: string | null }`; PATCH accepts optional strings `siteName`, `siteDescription`, `siteImageUrl` (`''` clears).
- Web: `interface Site { name: string; description: string; imageUrl: string | null }` in `web/src/lib/types.ts`; layout data has `site: Site` with defaults applied.

- [ ] **Step 1: Write the failing test** `core/test/site-settings.test.ts`

```ts
import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'

const NUM = { maxSubsPerUser: 500, maxRemoteItemsPerSource: 0, maxRemoteItemAgeDays: 0, feedItemLimit: 50 }

test('site settings: unset by default, saved, cleared with an empty string', async () => {
  const t = await makeTestApp()
  const admin = await t.admin()
  const config = async () => ((await (await t.send('GET', '/instance/config')).json()) as { site: unknown }).site
  expect(await config()).toEqual({ name: null, description: null, imageUrl: null })
  const site = { siteName: ' Paul’s river ', siteDescription: 'Feeds, slowly.', siteImageUrl: 'https://img.test/card.png' }
  expect((await t.send('PATCH', '/admin/settings', admin, { ...NUM, ...site })).status).toBe(200)
  expect(await config()).toEqual({ name: 'Paul’s river', description: 'Feeds, slowly.', imageUrl: 'https://img.test/card.png' })
  expect(((await (await t.send('GET', '/admin/settings', admin)).json()) as { site: { name: string } }).site.name).toBe('Paul’s river')
  await t.send('PATCH', '/admin/settings', admin, { ...NUM, siteName: '' })
  expect(await config()).toEqual({ name: null, description: 'Feeds, slowly.', imageUrl: 'https://img.test/card.png' })
})

test.each([
  ['siteName', 'x'.repeat(41)], ['siteName', 'a\nb'], ['siteName', 5],
  ['siteDescription', 'x'.repeat(201)],
  ['siteImageUrl', 'http://img.test/a.png'], ['siteImageUrl', 'javascript:alert(1)'], ['siteImageUrl', 'https://' + 'a'.repeat(2048)],
])('site settings: %s refuses a bad value', async (field, value) => {
  const t = await makeTestApp()
  const res = await t.send('PATCH', '/admin/settings', await t.admin(), { ...NUM, [field]: value })
  expect(res.status).toBe(400)
  expect(((await res.json()) as { error: string }).error).toContain(field)
})
```

- [ ] **Step 2: Run it, expect failure:** `npm test -w core -- site-settings`

- [ ] **Step 3: Core.** In `core/src/api/app.ts`, after `readSwitches`:

```ts
// How this instance presents itself in titles, link previews and cards. Null means
// "use the default"; the default strings live in web (and DEFAULT_SITE_NAME).
export async function readSite(getSetting: (k: string) => Promise<string | undefined>) {
  return {
    site: {
      name: (await getSetting('site_name')) || null,
      description: (await getSetting('site_description')) || null,
      imageUrl: (await getSetting('site_image_url')) || null,
    },
  }
}

const SITE_FIELDS = [['siteName', 'site_name', 40], ['siteDescription', 'site_description', 200], ['siteImageUrl', 'site_image_url', 2048]] as const

// { ok: pairs } to persist, or { error } to 400. Absent leaves a setting alone; '' clears it.
function validateSite(body: Record<string, unknown>): { ok: [string, string][] } | { error: string } {
  const pairs: [string, string][] = []
  for (const [field, key, max] of SITE_FIELDS) {
    const raw = body[field]
    if (raw === undefined) continue
    if (typeof raw !== 'string') return { error: `${field} invalid` }
    const v = raw.trim()
    if (/[\x00-\x1F\x7F]/.test(v)) return { error: `${field} has invalid characters` }
    if ([...v].length > max) return { error: `${field} too long` }
    if (field === 'siteImageUrl' && v !== '' && !(v.startsWith('https://') && URL.canParse(v))) return { error: `${field} must be an https address` }
    pairs.push([key, v])
  }
  return { ok: pairs }
}
```

Add `...(await readSite((k) => service.getSetting(k))),` to the object returned by `GET /instance/config` and `GET /admin/settings`; import `readSite` in `core/src/api/logical-routes/admin.ts` and add the same line to `GET /admin-api/settings`. In `PATCH /admin/settings`, after the `subtitleResult` check:

```ts
    const siteResult = validateSite(body)
    if ('error' in siteResult) return c.json({ error: siteResult.error }, 400)
```

and add `...siteResult.ok` to the final `for (const [k, v] of [...])` list.

- [ ] **Step 4: Web.** In `web/src/lib/types.ts`:

```ts
// How the instance presents itself: titles, link previews, cards.
export interface Site {
	name: string
	description: string
	imageUrl: string | null
}
```

In `web/src/lib/api.ts`, `getInstanceConfig`: add `site: { name: string | null; description: string | null; imageUrl: string | null }` to the return type and to the parsed body type (optional there), return `site: body.site ?? NO_SITE` on success and `site: NO_SITE` in the `catch`, with `const NO_SITE = { name: null, description: null, imageUrl: null }` above the function. Add `site` (same type) to `AdminSettings`, and `siteName?: string; siteDescription?: string; siteImageUrl?: string` to `patchAdminSettings`'s body.

In `web/src/routes/+layout.server.ts`:

```ts
import { DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'

const DEFAULT_SITE_DESCRIPTION = 'A social timeline built on open feeds, where people who post here and people who post from their own site are equal citizens.'
```

and in `load`, extend `commonExtras`:

```ts
	const site: Site = { name: cfg.site.name ?? DEFAULT_SITE_NAME, description: cfg.site.description ?? DEFAULT_SITE_DESCRIPTION, imageUrl: cfg.site.imageUrl }
	const commonExtras = { mailEnabled, registrationOpen: cfg.registrationOpen, tabLabels, tabSubtitles, site }
```

(`import type { Site } from '#lib/types.ts'`.) In `web/src/routes/admin/settings/+page.server.ts`, inside `patchAdminSettings(f, {...})`:

```ts
				...Object.fromEntries(['siteName', 'siteDescription', 'siteImageUrl'].filter((k) => form.has(k)).map((k) => [k, String(form.get(k))])),
```

In `web/src/routes/admin/settings/+page.svelte`, before `<h3>Timeline tabs</h3>`:

```svelte
	<h3>Site and link previews</h3>
	<p class="field-hint">Shown in page titles and when a link to this site is shared. Leave a field blank to use the default.</p>
	<div class="field">
		<label for="site-name">Site name</label>
		<input id="site-name" name="siteName" maxlength="40" value={data.settings.site.name ?? ''} placeholder="RSC" />
	</div>
	<div class="field">
		<label for="site-description">Site description</label>
		<input id="site-description" name="siteDescription" maxlength="200" value={data.settings.site.description ?? ''} />
	</div>
	<div class="field">
		<label for="site-image">Preview image address</label>
		<input id="site-image" name="siteImageUrl" type="url" maxlength="2048" value={data.settings.site.imageUrl ?? ''} placeholder="https://…" aria-describedby="site-image-hint" />
		<p class="field-hint" id="site-image-hint">For pages that have no card of their own. Best at 1200 × 630 pixels.</p>
	</div>
```

- [ ] **Step 5: Add to `settings-action.test.ts`** (same helpers as its other tests; read the PATCH body the way they do):

```ts
test('save forwards the site fields when the form has them, and only then', async () => {
	const fetch = okFetch()
	await actions.save(saveEvent({ ...numeric, siteName: 'River', siteDescription: '', siteImageUrl: '' }, fetch) as never)
	expect(patchBody(fetch)).toMatchObject({ siteName: 'River', siteDescription: '', siteImageUrl: '' })
	const without = okFetch()
	await actions.save(saveEvent({ ...numeric }, without) as never)
	expect(patchBody(without)).not.toHaveProperty('siteName')
})
```

with, at the top of the file:

```ts
const okFetch = () => vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }))
const patchBody = (f: ReturnType<typeof okFetch>) => JSON.parse(String((f.mock.calls[0][1] as RequestInit).body))
```

- [ ] **Step 6: Run both suites and both type checks.** Existing exact `toEqual`s now need `site: { name: null, description: null, imageUrl: null }` (core) or the default `site` (layout). Update those expectations only; settings render tests need `site` in their data. PASS.
- [ ] **Step 7: Commit** `feat(admin): site name, description and preview image`.

---

### Task 3: Draw a card

**Files:**
- Modify: `core/package.json`, `package-lock.json`
- Create: `core/assets/fonts/{Archivo-800.ttf,NotoEmoji-700.ttf,Archivo-OFL.txt,NotoEmoji-OFL.txt}`, `core/src/cards/draw.ts`, `core/scripts/site-card.ts`, `web/static/site-card.jpg`
- Test: `core/test/card-draw.test.ts`, `core/test/fixtures/photo.jpg`

**Interfaces — Produces:** `CardContent { name: string; body: string; site: string }`, `drawCard(content, photo: Buffer | null): Promise<Buffer>`, `isReadable(photo: Buffer): Promise<boolean>`, `FONTS`.

- [ ] **Step 1: Dependency and assets.** The tested font files are in `/home/rmdes/.claude/jobs/f7afafe6/tmp/drawproto/fonts`, from Google Fonts (`Archivo:wght@800`, `Noto Emoji:wght@700`, and `ofl/*/OFL.txt` in github.com/google/fonts).

```bash
npx npm@12 install --save-exact takumi-js@2.23.2 -w core
grep -c '@takumi-rs/core-linux-\(x64\|arm64\)' package-lock.json   # expect > 1: every platform stays in the lockfile
S=/home/rmdes/.claude/jobs/f7afafe6/tmp/drawproto
mkdir -p core/assets/fonts core/test/fixtures core/scripts
cp $S/fonts/Archivo-800.ttf core/assets/fonts/; cp $S/fonts/NotoEmoji.ttf core/assets/fonts/NotoEmoji-700.ttf
cp $S/fonts/*-OFL.txt core/assets/fonts/; cp $S/photo.jpg core/test/fixtures/photo.jpg
```

- [ ] **Step 2: Write the failing test** `core/test/card-draw.test.ts`

```ts
import { test, expect, vi, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { drawCard, isReadable } from '../src/cards/draw.ts'

const photo = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))

// Takumi downloads emoji and images unless told not to: any request is a failure.
const network = vi.fn(async () => { throw new Error('no network') })
beforeAll(() => { vi.stubGlobal('fetch', network) })
afterAll(() => { vi.unstubAllGlobals() })

// Width and height from a JPEG's start-of-frame marker.
function jpegSize(b: Buffer): [number, number] {
  let i = 2
  while (i < b.length) {
    const marker = b[i + 1]
    if (marker >= 0xc0 && marker <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]
    i += 2 + b.readUInt16BE(i + 2)
  }
  throw new Error('not a JPEG')
}

test.each([
  ['plain', { name: 'Ann', body: 'Hello', site: 'RSC' }, null],
  ['emoji and markup', { name: '<b>Ann</b> 🌊', body: 'RSS is back 🎉 ❤️ </span> & "more"', site: 'RSC' }, null],
  ['very long', { name: 'n'.repeat(200), body: 'a'.repeat(300), site: 's'.repeat(40) }, photo],
  ['empty name', { name: '', body: 'x', site: 'RSC' }, null],
] as const)('draws a 1200×630 JPEG without the network: %s', async (_n, content, picture) => {
  const jpeg = await drawCard(content, picture)
  expect(jpegSize(jpeg)).toEqual([1200, 630])
  expect(jpeg.length).toBeLessThan(300_000)
  expect(network).not.toHaveBeenCalled()
})

test('a photo changes the card', async () => {
  const content = { name: 'Ann', body: 'Hello', site: 'RSC' }
  expect((await drawCard(content, photo)).equals(await drawCard(content, null))).toBe(false)
})

test('isReadable tells a picture from anything else', async () => {
  expect(await isReadable(photo)).toBe(true)
  expect(await isReadable(Buffer.from('<html>nope</html>'))).toBe(false)
  expect(await isReadable(Buffer.concat([photo.subarray(0, 4), Buffer.alloc(9000)]))).toBe(false)
})

// A one-colour PNG: tiny as a file, large in memory.
function flatPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8 // 8-bit grey
  const pixels = deflateSync(Buffer.alloc((width + 1) * height))
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}

test('isReadable refuses a small file that unpacks to a huge picture', async () => {
  expect(await isReadable(flatPng(1000, 1000))).toBe(true)
  expect(await isReadable(flatPng(5000, 5000))).toBe(false)
})
```

- [ ] **Step 3: Run it, expect failure:** `npm test -w core -- card-draw`

- [ ] **Step 4: Create `core/src/cards/draw.ts`** (this code was run in a prototype with this version)

```ts
import { readFileSync } from 'node:fs'
import { measure, render } from 'takumi-js'
import { container, image, text } from 'takumi-js/helpers'

// The only runtime file that knows the drawing library. It never touches the network:
// fonts, shapes and the photo are bytes, and `emoji: false` draws emoji from our font
// (Takumi's default downloads pictures).
const font = (name: string, weight: number, file: string) =>
  ({ name, weight, style: 'normal' as const, data: readFileSync(new URL(`../../assets/fonts/${file}.ttf`, import.meta.url)) })
export const FONTS = [font('Archivo', 800, 'Archivo-800'), font('Noto Emoji', 700, 'NotoEmoji-700')]

const GROUND = '#f3f2f2', INK = '#201e1d', ACCENT = '#c2410c' // MASTER.md, light palette
const svg = (w: number, h: number, body: string): string =>
  `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`).toString('base64')}`
const arc = (x: number, y: number, r: number): string =>
  `<path d="M${x + r * 0.707} ${y - r * 0.707}A${r} ${r} 0 0 1 ${x + r * 0.707} ${y + r * 0.707}" fill="none" stroke="${ACCENT}" stroke-width="19"/>`
const WAVES = svg(140, 170, `<circle cx="16" cy="85" r="15" fill="${ACCENT}"/>${[40, 78, 114].map((r) => arc(12, 85, r)).join('')}`)
const THREAD = svg(70, 110, `<path d="M6 0V54Q6 92 44 92H64" fill="none" stroke="${INK}" stroke-width="10"/>`)
const PHOTO = 'post:photo'

export interface CardContent { name: string; body: string; site: string }

export async function drawCard({ name, body, site }: CardContent, photo: Buffer | null): Promise<Buffer> {
  const n = [...body].length
  const size = (n < 45 ? 82 : n < 100 ? 62 : n < 160 ? 52 : 44) * (photo ? 0.82 : 1)
  const bold = { fontWeight: 800, color: INK }
  const node = container({
    style: { width: 1200, height: 630, display: 'flex', backgroundColor: GROUND, fontFamily: 'Archivo, Noto Emoji' },
    children: [
      container({
        style: { flexGrow: 1, flexShrink: 1, minWidth: 0, display: 'flex', flexDirection: 'column', padding: '56px 40px 34px 72px' },
        children: [
          container({
            style: { display: 'flex', alignItems: 'center', gap: 24, height: 84 },
            children: [
              container({
                style: { width: 84, height: 84, flexShrink: 0, backgroundColor: ACCENT, display: 'flex', alignItems: 'center', justifyContent: 'center' },
                children: [text(([...name.replace(/^@/, '')][0] ?? '?').toUpperCase(), { fontSize: 54, fontWeight: 800, color: GROUND })],
              }),
              text(name, { ...bold, fontSize: 42, lineClamp: 1, flexShrink: 1, minWidth: 0 }),
              ...(photo ? [] : [image({ src: WAVES, width: 110, height: 134, style: { marginLeft: 'auto', marginRight: 20, flexShrink: 0 } })]),
            ],
          }),
          container({
            style: { display: 'flex', flexGrow: 1, minHeight: 0 },
            children: [
              image({ src: THREAD, width: 70, height: 110, style: { marginLeft: 36, flexShrink: 0 } }),
              text(body, { ...bold, fontSize: size, lineHeight: 1.14, letterSpacing: '-0.015em', lineClamp: 5, overflowWrap: 'anywhere', marginTop: 46, marginLeft: 12, flexShrink: 1, minWidth: 0 }),
            ],
          }),
          container({ style: { height: 4, backgroundColor: INK } }),
          text(site, { ...bold, fontSize: 40, marginTop: 12, lineClamp: 1 }),
        ],
      }),
      ...(photo ? [image({ src: PHOTO, width: 430, height: 630, style: { objectFit: 'cover', flexShrink: 0 } })] : []),
    ],
  })
  return Buffer.from(await render(node, {
    width: 1200, height: 630, format: 'jpeg', quality: 88, fonts: FONTS, emoji: false,
    images: photo ? [{ src: PHOTO, data: photo }] : [],
  }))
}

// Takumi leaves out a picture it cannot decode and only logs it, which would leave a
// blank strip. Draw it 4×4 on nothing: no visible pixel means it is not usable.
// The size is read first, without decoding: a 200 KB file can unpack to 8,000×8,000,
// and four of those at once took more than the 1 GB the whole app has.
const MAX_PIXELS = 16_000_000
export async function isReadable(photo: Buffer): Promise<boolean> {
  const images = [{ src: PHOTO, data: photo }]
  const { width, height } = await measure(image({ src: PHOTO }), { emoji: false, images })
  if (!width || width * height > MAX_PIXELS) return false
  const pixels = await render(
    image({ src: PHOTO, width: 4, height: 4, style: { objectFit: 'cover' } }),
    { width: 4, height: 4, format: 'raw', emoji: false, images },
  )
  return pixels.some((v, i) => i % 4 === 3 && v > 0)
}
```

- [ ] **Step 5: Run it:** `npm test -w core -- card-draw` PASS, `npm run typecheck -w core` PASS.

- [ ] **Step 6: Create `core/scripts/site-card.ts`** and run it once.

```ts
import { writeFileSync } from 'node:fs'
import { render } from 'takumi-js'
import { container, image, text } from 'takumi-js/helpers'
import { FONTS } from '../src/cards/draw.ts'

// Redraws web/static/site-card.jpg, the default preview image ("Post with a signal").
// Run by hand after changing it: node core/scripts/site-card.ts
const G = '#f3f2f2', K = '#201e1d', O = '#c2410c'
const wave = (r: number): string => `<path d="M${660 + r * 0.707} ${120 - r * 0.707}A${r} ${r} 0 0 1 ${660 + r * 0.707} ${120 + r * 0.707}" fill="none" stroke="${O}" stroke-width="22"/>`
const bar = ([x, y, w]: number[]): string => `<rect x="${x}" y="${y}" width="${w}" height="64" fill="${K}"/>`
const shapes = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect x="70" y="78" width="560" height="84" fill="${O}"/>${[40, 78, 116].map(wave).join('')}${[[190, 212, 640], [310, 320, 520], [190, 428, 420]].map(bar).join('')}<path d="M112 162V424Q112 460 148 460H190M232 276V316Q232 352 268 352H310M112 162V208Q112 244 148 244H190" fill="none" stroke="${K}" stroke-width="12"/></svg>`
const words = (left: number, top: number, fontSize: number, s: string) =>
  text(s, { position: 'absolute', left, top, fontSize, fontWeight: 800, color: K, lineHeight: 1 })

const jpeg = await render(container({
  style: { position: 'relative', width: 1200, height: 630, backgroundColor: G, fontFamily: 'Archivo' },
  children: [
    image({ src: `data:image/svg+xml;base64,${Buffer.from(shapes).toString('base64')}`, width: 1200, height: 630, style: { position: 'absolute', left: 0, top: 0 } }),
    words(66, 522, 84, 'RSC'),
    words(280, 552, 40, 'Really Simple Conversations'),
  ],
}), { width: 1200, height: 630, format: 'jpeg', quality: 90, fonts: FONTS, emoji: false })
writeFileSync(new URL('../../web/static/site-card.jpg', import.meta.url), jpeg)
```

Run `node core/scripts/site-card.ts`, then open `web/static/site-card.jpg` and check that nothing overlaps or is cut off.

- [ ] **Step 7: Commit** `feat(core): draw link preview cards`.

---

### Task 4: Fetch a post's photo safely

**Files:**
- Modify: `core/src/logical/acquisition.ts` (`FetchCtx`, `fetchBounded`, `readCappedBody`)
- Create: `core/src/cards/photo.ts`
- Test: `core/test/card-photo.test.ts`

**Interfaces:**
- Consumes: `isReadable(photo)` from Task 3; `fetchBounded`, `raceDeadline` from `acquisition.ts`.
- Produces: `createPhotoLoader(deps): (url: string) => Promise<Buffer | null>`; `readCappedBytes(res): Promise<Buffer | null>` (null = over the limit).

- [ ] **Step 1: Write the failing test** `core/test/card-photo.test.ts`

```ts
import { test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createPhotoLoader } from '../src/cards/photo.ts'

const jpeg = readFileSync(new URL('./fixtures/photo.jpg', import.meta.url))
const lookupFn = async (host: string) => [{ address: host === 'inside.test' ? '10.0.0.5' : '93.184.216.34' }]
const to = (location: string) => new Response(null, { status: 302, headers: { location } })

function loader(routes: Record<string, () => Response | Promise<Response>>, over = {}) {
  const fetchFn = vi.fn(async (u: string | URL | Request, _init?: RequestInit) => routes[String(u)]?.() ?? new Response('', { status: 404 }))
  return { fetchFn, load: createPhotoLoader({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn, isTombstoned: () => false, ...over }) }
}

test('returns the bytes, after a redirect too, and asks for an image', async () => {
  const { load, fetchFn } = loader({ 'https://a.test/p': () => to('https://b.test/p.jpg'), 'https://b.test/p.jpg': () => new Response(jpeg) })
  expect((await load('https://a.test/p'))?.equals(jpeg)).toBe(true)
  expect(new Headers(fetchFn.mock.calls[0][1]?.headers).get('accept')).toMatch(/^image\//)
})

test.each([
  ['a private address', 'https://inside.test/p.jpg'],
  ['a redirect to a private address', 'https://a.test/in'],
  ['plain http', 'http://b.test/p.jpg'],
  ['a redirect to plain http', 'https://a.test/http'],
  ['an error page', 'https://a.test/500'],
  ['a page instead of a picture', 'https://a.test/html'],
  ['SVG', 'https://a.test/svg'],
  ['a tiny icon', 'https://a.test/tiny'],
  ['more than 5 MB', 'https://a.test/big'],
  ['the right first bytes and nothing else', 'https://a.test/fake'],
  ['a missing host', 'not a url'],
])('gives nothing for %s', async (_n, url) => {
  const { load, fetchFn } = loader({
    'https://a.test/in': () => to('https://inside.test/p.jpg'),
    'https://a.test/http': () => to('http://b.test/p.jpg'),
    'https://a.test/500': () => new Response(jpeg, { status: 500 }),
    'https://a.test/html': () => new Response('<html>'.repeat(2000)),
    'https://a.test/svg': () => new Response('<svg xmlns="http://www.w3.org/2000/svg">' + ' '.repeat(9000) + '</svg>'),
    'https://a.test/tiny': () => new Response(jpeg.subarray(0, 4000)),
    'https://a.test/big': () => new Response(Buffer.concat([jpeg, Buffer.alloc(5 * 1024 * 1024)])),
    'https://a.test/fake': () => new Response(Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(9000)])),
    'https://inside.test/p.jpg': () => new Response(jpeg),
    'http://b.test/p.jpg': () => new Response(jpeg),
  })
  expect(await load(url)).toBeNull()
  const asked = fetchFn.mock.calls.map((c) => String(c[0]))
  expect(asked.some((u) => u.includes('inside.test') || u.startsWith('http://'))).toBe(false)
})

test('gives up at the deadline, whether the answer or its body is slow', async () => {
  const never = loader({ 'https://a.test/p': () => new Promise<Response>(() => {}) }, { deadlineMs: 50 })
  expect(await never.load('https://a.test/p')).toBeNull()
  const slowBody = loader({ 'https://a.test/p': () => new Response(new ReadableStream({ start: (c) => c.enqueue(jpeg) })) }, { deadlineMs: 50 })
  expect(await slowBody.load('https://a.test/p')).toBeNull()
})

test('a blocked source is never asked', async () => {
  const { load, fetchFn } = loader({ 'https://a.test/p': () => new Response(jpeg) }, { isTombstoned: () => true })
  expect(await load('https://a.test/p')).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()
})
```

- [ ] **Step 2: Run it, expect failure:** `npm test -w core -- card-photo`

- [ ] **Step 3: Extend `core/src/logical/acquisition.ts`.** In `FetchCtx`, after `isTombstoned`:

```ts
  // For a caller that wants something other than a feed (cards/photo.ts).
  headers?: Record<string, string>
  httpsOnly?: boolean
```

In `fetchBounded`, as the first line inside the `for` loop:

```ts
    if (ctx.httpsOnly && !current.startsWith('https://')) return { kind: 'failure', category: 'network', diagnostic: 'blocked not https', redirects }
```

and change the headers line to `const headers: Record<string, string> = { ...(ctx.headers ?? FEED_FETCH_HEADERS) }`. Replace `readCappedBody` with:

```ts
// Read the streamed body under the 5 MiB decoded cap (spec §1.5); null means over it.
// The cap is enforced WHILE streaming — chunks are counted and the stream is cancelled
// the moment the total crosses the cap, so an oversized body is never fully buffered.
export async function readCappedBytes(res: Response): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > BOUNDS.maxBodyBytes) return null
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    return buf.byteLength > BOUNDS.maxBodyBytes ? null : buf
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > BOUNDS.maxBodyBytes) { await reader.cancel().catch(() => {}); return null }
      chunks.push(value)
    }
  }
  return Buffer.concat(chunks)
}

export async function readCappedBody(res: Response): Promise<{ body: string | null; exceeded: boolean }> {
  const bytes = await readCappedBytes(res)
  return bytes ? { body: bytes.toString('utf8'), exceeded: false } : { body: null, exceeded: true }
}
```

- [ ] **Step 4: Create `core/src/cards/photo.ts`**

```ts
import { fetchBounded, readCappedBytes, raceDeadline, type FetchCtx } from '../logical/acquisition.ts'
import type { LookupFn } from '../domain/push-guard.ts'
import { isReadable } from './draw.ts'

// The address comes from someone else's post, so it goes through the same guarded fetch
// as feeds (private addresses refused on every redirect), https only. Every failure is
// null: the card is then drawn without the photo.

const HEADERS = { 'user-agent': 'RSC/0.1 (+https://github.com/rmdes/rsc)', accept: 'image/webp, image/png, image/jpeg, image/gif' }
// ponytail: file size stands in for picture size, to skip icons and spacers. Read the
// real dimensions if good small pictures get dropped.
const MIN_BYTES = 5 * 1024

const isPicture = (b: Buffer): boolean => {
  const head = b.toString('latin1', 0, 12)
  return head.startsWith('\xff\xd8\xff') || head.startsWith('\x89PNG\r\n\x1a\n') || head.startsWith('GIF8') || (head.startsWith('RIFF') && head.endsWith('WEBP'))
}

export function createPhotoLoader({ fetchFn = fetch, lookupFn, isTombstoned, deadlineMs = 5000 }: {
  fetchFn?: typeof fetch
  lookupFn?: LookupFn
  isTombstoned: (url: string) => boolean
  deadlineMs?: number
}): (url: string) => Promise<Buffer | null> {
  async function load(url: string): Promise<Buffer | null> {
    const ctx: FetchCtx = {
      fetchFn, lookupFn, isTombstoned, signal: AbortSignal.timeout(deadlineMs), headers: HEADERS, httpsOnly: true,
      // Not a feed: no aliases, no conditional request, no ownership (as in verification.ts).
      sourceId: 'card-photo', ownedAliases: new Set(), validators: null, aliasOwner: () => null,
    }
    const result = await fetchBounded(url, ctx)
    if (result.kind !== 'response') return null
    if (!result.res.ok) { await result.res.body?.cancel(); return null }
    const bytes = await readCappedBytes(result.res)
    return bytes && bytes.length >= MIN_BYTES && isPicture(bytes) && (await isReadable(bytes)) ? bytes : null
  }
  // The signal stops the request; the race also covers a DNS lookup, which has no signal.
  return (url) => raceDeadline(load(url), deadlineMs).catch(() => null)
}
```

- [ ] **Step 5: Run it:** `npm test -w core -- card-photo logical-acquisition logical-verification` PASS; typecheck PASS.
- [ ] **Step 6: Commit** `feat(core): guarded photo fetch for cards`.

---

### Task 5: Card routes in core

**Files:**
- Create: `core/src/cards/cards.ts`, `core/src/api/card-routes.ts`
- Modify: `core/src/api/app.ts` (`createApp` deps; after `mountLogicalReadRoutes`)
- Test: `core/test/cards.test.ts`, `core/test/card-routes.test.ts`

**Interfaces:**
- Consumes: Task 1 `cardText`, `nameCard`, `renderPostHtml`, `DEFAULT_SITE_NAME`; Task 3 `drawCard`, `CardContent`; Task 4 `createPhotoLoader`.
- Produces: `createCards({ draw?, loadPhoto, now? }): Cards` with `get(spec: CardContent & { photoUrl: string | null }): Promise<{ jpeg: Buffer; complete: boolean } | 'busy'>`; routes `GET /post/:id/card.jpg`, `/users/:handle/card.jpg`, `/publishers/:id/card.jpg`; optional `cards?: Cards` in `createApp` deps.

- [ ] **Step 1: Write the failing test** `core/test/cards.test.ts`

```ts
import { test, expect, vi } from 'vitest'
import { createCards } from '../src/cards/cards.ts'

const spec = (body: string, photoUrl: string | null = null) => ({ name: 'Ann', body, site: 'RSC', photoUrl })
const settle = () => new Promise((r) => setTimeout(r, 5))
const drawn = (r: Awaited<ReturnType<ReturnType<typeof createCards>['get']>>) => { if (r === 'busy') throw new Error('busy'); return r }

test('draws once per content, and shares a drawing in progress', async () => {
  const draw = vi.fn(async () => { await settle(); return Buffer.from('jpg') })
  const cards = createCards({ draw, loadPhoto: async () => null })
  await Promise.all([cards.get(spec('a')), cards.get(spec('a'))])
  await cards.get(spec('a'))
  expect(draw).toHaveBeenCalledTimes(1)
  await cards.get(spec('b'))
  expect(draw).toHaveBeenCalledTimes(2)
})

test('keeps 200 cards, the oldest leaves first', async () => {
  const draw = vi.fn(async () => Buffer.from('jpg'))
  const cards = createCards({ draw, loadPhoto: async () => null })
  for (let i = 0; i <= 200; i++) await cards.get(spec(`n${i}`))
  await cards.get(spec('n200'))
  expect(draw).toHaveBeenCalledTimes(201)
  await cards.get(spec('n0'))
  expect(draw).toHaveBeenCalledTimes(202)
})

test('four at a time, twenty waiting, then busy; all waiting ones finish', async () => {
  let running = 0, most = 0
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const cards = createCards({
    draw: async () => { most = Math.max(most, ++running); await gate; running--; return Buffer.from('jpg') },
    loadPhoto: async () => null,
  })
  const accepted = Array.from({ length: 24 }, (_, i) => cards.get(spec(`n${i}`)))
  expect(await cards.get(spec('one too many'))).toBe('busy')
  open()
  expect((await Promise.all(accepted)).includes('busy')).toBe(false)
  expect(most).toBe(4)
  expect(await cards.get(spec('later'))).not.toBe('busy')
})

test('a failed photo is drawn without it and tried again after ten minutes', async () => {
  let now = 0
  const loadPhoto = vi.fn<(url: string) => Promise<Buffer | null>>(async () => null)
  const draw = vi.fn(async (_c: unknown, photo: Buffer | null) => Buffer.from(photo ? 'with' : 'without'))
  const cards = createCards({ draw, loadPhoto, now: () => now })
  const s = spec('a', 'https://x.test/p.jpg')
  expect(drawn(await cards.get(s)).complete).toBe(false)
  now = 599_000
  await cards.get(s)
  expect(loadPhoto).toHaveBeenCalledTimes(1)
  now = 601_000
  loadPhoto.mockResolvedValue(Buffer.from('photo'))
  const second = drawn(await cards.get(s))
  expect([second.complete, second.jpeg.toString()]).toEqual([true, 'with'])
})

test('a failed drawing is not kept and frees its place', async () => {
  const draw = vi.fn(async () => Buffer.from('jpg')).mockRejectedValueOnce(new Error('boom'))
  const cards = createCards({ draw, loadPhoto: async () => null })
  await expect(cards.get(spec('a'))).rejects.toThrow('boom')
  expect(drawn(await cards.get(spec('a'))).complete).toBe(true)
})
```

- [ ] **Step 2: Run it, expect failure:** `npm test -w core -- cards.test`

- [ ] **Step 3: Create `core/src/cards/cards.ts`**

```ts
import { drawCard, type CardContent } from './draw.ts'

// Anyone can ask for a card, so the work is bounded: a few at a time, a short queue, and
// finished cards kept in memory by content (an edit is a new card; an old one ages out).
const MAX_KEPT = 200
const MAX_ACTIVE = 4 // photo fetch and drawing together
const MAX_WAITING = 20
const RETRY_PHOTO_MS = 10 * 60_000

export interface Card { jpeg: Buffer; complete: boolean } // complete: false = its photo failed
export interface Cards { get(spec: CardContent & { photoUrl: string | null }): Promise<Card | 'busy'> }

export function createCards({ draw = drawCard, loadPhoto, now = Date.now }: {
  draw?: (content: CardContent, photo: Buffer | null) => Promise<Buffer>
  loadPhoto: (url: string) => Promise<Buffer | null>
  now?: () => number
}): Cards {
  const kept = new Map<string, Card & { at: number }>()
  const running = new Map<string, Promise<Card>>()
  const waiting: (() => void)[] = []
  let active = 0

  async function make(key: string, { photoUrl, ...content }: CardContent & { photoUrl: string | null }): Promise<Card> {
    if (active >= MAX_ACTIVE) await new Promise<void>((resume) => waiting.push(resume)) // inherits the place
    else active++
    try {
      const photo = photoUrl ? await loadPhoto(photoUrl) : null
      const card = { jpeg: await draw(content, photo), complete: !photoUrl || photo !== null }
      kept.delete(key)
      kept.set(key, { ...card, at: now() })
      if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string)
      return card
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }

  return {
    async get(spec) {
      const key = JSON.stringify([spec.name, spec.body, spec.site, spec.photoUrl])
      const hit = kept.get(key)
      if (hit && (hit.complete || now() - hit.at < RETRY_PHOTO_MS)) return hit
      const same = running.get(key)
      if (same) return same
      if (active >= MAX_ACTIVE && waiting.length >= MAX_WAITING) return 'busy'
      const work = make(key, spec).finally(() => running.delete(key))
      running.set(key, work)
      return work
    },
  }
}
```

- [ ] **Step 4: Run it:** PASS.

- [ ] **Step 5: Write the failing route test** `core/test/card-routes.test.ts`. First give `makeTestApp` in `core/test/approval-helper.ts` an optional argument: `makeTestApp(over: { cards?: Cards } = {})`, spreading `...over` into its `createApp({...})` (import the type from `../src/cards/cards.ts`).

```ts
import { test, expect } from 'vitest'
import { makeTestApp } from './approval-helper.ts'
import type { Cards } from '../src/cards/cards.ts'

type Spec = Parameters<Cards['get']>[0]
function fakeCards(answer: Awaited<ReturnType<Cards['get']>> = { jpeg: Buffer.from('jpg'), complete: true }) {
  const asked: Spec[] = []
  return { asked, cards: { get: async (s: Spec) => { asked.push(s); return answer } } satisfies Cards }
}
async function setup(answer?: Awaited<ReturnType<Cards['get']>>) {
  const f = fakeCards(answer)
  const t = await makeTestApp({ cards: f.cards })
  const admin = await t.admin()
  const post = async (cookie: string, content: string, inReplyTo?: string) =>
    ((await (await t.send('POST', '/posts', cookie, { content, ...(inReplyTo ? { inReplyTo } : {}) })).json()) as { post: { id: string } }).post
  return { ...t, ...f, boss: admin, post }
}

test('a post card carries only that post: author, text, site name, photo', async () => {
  const t = await setup()
  await t.repo.setSetting('site_name', 'River')
  const { id } = await t.post(t.boss, 'Hello **there** ![](https://img.test/a.jpg)')
  const res = await t.app.request(`/post/${id}/card.jpg?v=anything&text=mine`)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('image/jpeg')
  expect(res.headers.get('cache-control')).toBe('public, max-age=86400')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  const { user } = await t.me(t.boss)
  expect(t.asked).toEqual([{ name: user.displayName, body: 'Hello there', site: 'River', photoUrl: 'https://img.test/a.jpg' }])
})

test('a card without its photo is kept briefly; a full queue asks to come back', async () => {
  const short = await setup({ jpeg: Buffer.from('jpg'), complete: false })
  const a = await short.post(short.boss, 'x')
  expect((await short.app.request(`/post/${a.id}/card.jpg`)).headers.get('cache-control')).toBe('public, max-age=600')
  const busy = await setup('busy')
  const b = await busy.post(busy.boss, 'x')
  const res = await busy.app.request(`/post/${b.id}/card.jpg`)
  expect([res.status, res.headers.get('retry-after')]).toEqual([503, '30'])
})

test('waiting, removed, unknown and undrawable posts have no card', async () => {
  const t = await setup()
  const member = await t.register('new@x.test')
  await t.send('POST', '/posts', member, { content: 'waiting' })
  const { user } = await t.me(member)
  const waiting = t.repo.raw.prepare(`SELECT id FROM held_posts WHERE author_id = ?`).get(user.id) as { id: string }
  const gone = await t.post(t.boss, 'gone')
  await t.post(t.boss, 'a reply keeps the thread alive', gone.id)
  await t.send('DELETE', `/posts/${gone.id}`, t.boss)
  const other = await t.post(t.boss, '静かな復活')
  for (const id of [waiting.id, gone.id, 'nope', other.id]) expect((await t.app.request(`/post/${id}/card.jpg`)).status, id).toBe(404)
  expect(t.asked).toEqual([])
})

test('a person has a name card; someone waiting for approval and an unknown name do not', async () => {
  const t = await setup()
  const { user } = await t.me(t.boss)
  await t.post(t.boss, 'x')
  expect((await t.app.request(`/users/${user.handle}/card.jpg`)).status).toBe(200)
  expect(t.asked).toEqual([{ name: `@${user.handle}`, body: user.displayName, site: 'RSC', photoUrl: null }])
  const waiting = await t.me(await t.register('new@x.test'))
  expect((await t.app.request(`/users/${waiting.user.handle}/card.jpg`)).status).toBe(404)
  expect((await t.app.request('/users/nobody/card.jpg')).status).toBe(404)
  expect((await t.app.request('/publishers/nothing/card.jpg')).status).toBe(404)
})
```

Add a publisher success case by copying `seedRemoteItem` and `drain` from `core/test/logical-feeds.test.ts:31-61`: seed one item, drain, read its `selected_publisher_id`, and expect `/publishers/<id>/card.jpg` to be 200 with `name` equal to the feed's host (`feed.test`). Then set `hidden_at` on that item and expect `/post/<item id>/card.jpg` to be 404. Only remote items can be hidden; do not change the projector for a local one.

- [ ] **Step 6: Run it, expect failure:** `npm test -w core -- card-routes`

- [ ] **Step 7: Create `core/src/api/card-routes.ts`**

```ts
import type { Context, Hono } from 'hono'
import { cardText, nameCard, DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'
import { renderPostHtml } from '@rsc/render/src/render.ts'
import type { Cards } from '../cards/cards.ts'
import type { Service } from '../domain/service.ts'
import type { LogicalReader } from '../logical/store.ts'
import type { ProjectionViewer } from '../logical/types.ts'

// The pictures shown when a link to this instance is shared. Everything is read as an
// anonymous visitor and drawn only from what that visitor may see; nothing in the
// request reaches the picture (`?v=` only gives an edited post a new address).
export function mountCardRoutes(app: Hono, { store, service, cards }: { store: LogicalReader; service: Service; cards: Cards }): void {
  const ANON: ProjectionViewer = { localAccountId: null, activeSourceIds: [] }
  const siteName = async (): Promise<string> => (await service.getSetting('site_name')) || DEFAULT_SITE_NAME
  const notFound = (c: Context) => c.json({ error: 'not found' }, 404)

  async function send(c: Context, spec: Parameters<Cards['get']>[0]) {
    const card = await cards.get(spec)
    if (card === 'busy') return c.json({ error: 'busy' }, 503, { 'retry-after': '30' })
    return c.body(new Uint8Array(card.jpeg), 200, {
      'content-type': 'image/jpeg',
      'cache-control': `public, max-age=${card.complete ? 86400 : 600}`,
      'x-content-type-options': 'nosniff',
    })
  }
  async function sendName(c: Context, name: string, line: string) {
    const site = await siteName()
    const card = nameCard({ name, line, siteName: site })
    return card.drawable ? send(c, { name: line, body: card.body, site, photoUrl: null }) : notFound(c)
  }

  app.get('/post/:id/card.jpg', async (c) => {
    const item = store.snapshot((tx) => tx.projectItem(c.req.param('id'), ANON))
    if (!item) return notFound(c)
    const site = await siteName()
    const author = item.selectedAuthor.displayName
    const html = renderPostHtml({ content: item.content ?? item.contentMarkdown ?? '', contentMarkdown: item.contentMarkdown, source: item.origin })
    const t = cardText({ title: item.title, author, html, enclosures: item.enclosures, siteName: site })
    return t.drawable ? send(c, { name: author, body: t.body, site, photoUrl: t.photo }) : notFound(c)
  })

  app.get('/users/:handle/card.jpg', async (c) => {
    const user = await service.getPublicUser(c.req.param('handle').toLowerCase())
    return user && user.kind === 'local' ? sendName(c, user.displayName, `@${user.handle}`) : notFound(c)
  })

  app.get('/publishers/:id/card.jpg', async (c) => {
    const publisher = store.snapshot((tx) => tx.resolvePublisher(c.req.param('id')))
    return publisher ? sendName(c, publisher.displayName, new URL(publisher.canonicalFeedUrl).host) : notFound(c)
  })
}
```

In `core/src/api/app.ts`: add `cards?: Cards` to `createApp`'s deps and, right after `mountLogicalReadRoutes(...)`:

```ts
  mountCardRoutes(app, {
    store: deps.logical.store, service,
    cards: deps.cards ?? createCards({ loadPhoto: createPhotoLoader({ isTombstoned: (url) => deps.logical.store.isTombstoned(url) }) }),
  })
```

- [ ] **Step 8: Run the whole core suite and typecheck.** PASS.
- [ ] **Step 9: Commit** `feat(core): card routes for posts, people and publishers`.

---

### Task 6: Titles, tags and pages in web

**Files:**
- Create: `web/src/lib/MetaTags.svelte`, `web/src/lib/MetaTags.test.ts`, `web/src/lib/server/meta.ts`, `web/src/lib/server/meta.test.ts`, `web/src/lib/server/card.ts`, `web/src/routes/post/[id]/card.jpg/+server.ts`, `web/src/routes/u/[handle]/card.jpg/+server.ts`, `web/src/routes/p/[publisherId]/card.jpg/+server.ts`, `web/src/routes/card.server.test.ts`, `web/src/routes/+error.svelte`, `web/src/routes/post/[id]/post.load.test.ts`
- Modify: `web/src/lib/types.ts`, `web/src/lib/logical-api.ts:54-67`, `web/src/app.d.ts`, `web/src/lib/assets/favicon.svg`, `web/src/routes/+layout.svelte`, `+page.svelte:132`, `about/+page.svelte:10-13`, and `+page.server.ts` / `+page.svelte` in `post/[id]`, `u/[handle]`, `p/[publisherId]`
- Test (update): `web/src/lib/logical-api.test.ts:199`, `u-page.test.ts`, `publisher.load.test.ts`, `delete.actions.test.ts`, `web/src/routes/page.render.test.ts:26-36` and `profile.render.test.ts` (add `site: { name: 'RSC', description: '', imageUrl: null }` to their data)

**Interfaces — Consumes:** `Site` and `data.site` (Task 2); `cardText`, `nameCard` (Task 1); core card routes (Task 5).

- [ ] **Step 1: Write the failing tests.** `web/src/lib/server/meta.test.ts`:

```ts
import { test, expect } from 'vitest'
import { postMeta, nameMeta } from './meta.ts'
import type { TimelineEntry } from '#lib/types.ts'

const entry = (over: Partial<TimelineEntry> = {}): TimelineEntry & { contentHtml: string } => ({
	id: 'p1', title: null, content: 'Hello there', contentHtml: '<p>Hello there</p>', url: null, publishedAt: '2026-12-29T00:00:00.000Z',
	source: 'local', author: { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' }, ...over
})

test('a local post: first words in the title, our own address', () => {
	const m = postMeta(entry(), 'RSC')
	expect(m).toMatchObject({ title: 'Hello there — RSC', ogTitle: 'Ann', description: 'Hello there', type: 'article', alt: 'Ann: Hello there' })
	expect(m.image).toMatch(/^\/post\/p1\/card\.jpg\?v=[0-9a-f]{10}$/)
	expect(m.canonical).toBeUndefined()
})

test('a remote post names its original for search engines', () => {
	expect(postMeta(entry({ source: 'remote', url: 'https://ann.test/1' }), 'RSC').canonical).toBe('https://ann.test/1')
	expect(postMeta(entry({ source: 'remote', url: null }), 'RSC').canonical).toBeUndefined()
	expect(postMeta(entry({ source: 'local', url: 'https://rsc.test/post/p1' }), 'RSC').canonical).toBeUndefined()
})

test('the picture address changes with text, author, site name and photo', () => {
	const image = (e = entry(), site = 'RSC') => postMeta(e, site).image
	const all = [image(), image({ ...entry(), contentHtml: '<p>Edited</p>' }), image(entry({ author: { ...entry().author, displayName: 'Bo' } })), image(entry(), 'River'),
		image({ ...entry(), contentHtml: '<p>Hello there<img src="https://x.test/a.jpg" /></p>' })]
	expect(new Set(all).size).toBe(all.length)
	expect(image()).toBe(all[0])
})

test('no card for another alphabet; an unavailable post is not listed', () => {
	expect(postMeta({ ...entry(), contentHtml: '<p>静かな復活</p>' }, 'RSC').image).toBeUndefined()
	expect(postMeta(entry({ placeholder: true }), 'RSC')).toEqual({ title: 'Conversation — RSC', noindex: true })
	expect(postMeta(undefined, 'RSC')).toEqual({ title: 'Conversation — RSC', noindex: true })
})

test('people and publishers', () => {
	expect(nameMeta({ title: '@ann', name: 'Ann', line: '@ann', path: '/u/ann' }, 'River')).toMatchObject({
		title: '@ann — River', ogTitle: 'Ann', description: 'Posts by Ann on River', type: 'profile', alt: 'Ann'
	})
})
```

`web/src/lib/MetaTags.test.ts`:

```ts
import { test, expect } from 'vitest'
import { render } from 'svelte/server'
import MetaTags from './MetaTags.svelte'
import type { PageMeta } from './types.ts'

const site = { name: 'River', description: 'About us', imageUrl: null as string | null }
const head = (meta: PageMeta | undefined, url = 'https://rsc.test/post/p1', s = site) => render(MetaTags, { props: { meta, site: s, url: new URL(url) } }).head
const all = (html: string, key: string) => [...html.matchAll(new RegExp(`<(?:meta|link)[^>]*"${key}"[^>]*>`, 'g'))].map((m) => m[0])

test('a page without its own values shows the site, each tag exactly once', () => {
	const h = head(undefined, 'https://rsc.test/login?next=/x')
	for (const k of ['description', 'og:title', 'og:description', 'og:url', 'og:image', 'og:image:alt', 'og:type', 'og:site_name', 'twitter:card', 'canonical']) expect(all(h, k), k).toHaveLength(1)
	expect(all(h, 'og:title')[0]).toContain('content="River"')
	expect(all(h, 'og:url')[0]).toContain('content="https://rsc.test/login"')
	expect(all(h, 'og:image')[0]).toContain('https://rsc.test/site-card.jpg')
	expect(all(h, 'og:image:width')).toHaveLength(1)
	expect(all(h, 'robots')).toHaveLength(0)
})

test('a remote post: our address for sharing, the original for search', () => {
	const h = head({ title: 't', ogTitle: 'T', description: 'D', type: 'article', image: '/post/p1/card.jpg?v=1', alt: 'A', canonical: 'https://ann.test/1' })
	expect(all(h, 'og:url')[0]).toContain('https://rsc.test/post/p1')
	expect(all(h, 'canonical')[0]).toContain('https://ann.test/1')
	expect(all(h, 'og:image')[0]).toContain('https://rsc.test/post/p1/card.jpg?v=1')
})

test('older pages have no canonical; an admin image has no size; noindex is written', () => {
	expect(all(head(undefined, 'https://rsc.test/?before=x'), 'canonical')).toHaveLength(0)
	const h = head({ title: 't', noindex: true }, 'https://rsc.test/', { ...site, imageUrl: 'https://img.test/a.png' })
	expect(all(h, 'og:image')[0]).toContain('https://img.test/a.png')
	expect(all(h, 'og:image:width')).toHaveLength(0)
	expect(all(h, 'robots')).toHaveLength(1)
})

test('hostile text cannot leave its attribute', () => {
	const h = head({ title: 't', ogTitle: '"><script>alert(1)</script>', description: '</script><img src=x>' })
	expect(h).not.toContain('<script>')
	expect(h).not.toContain('"><')
})
```

`web/src/routes/post/[id]/post.load.test.ts`:

```ts
import { test, expect, vi } from 'vitest'
import { load, actions } from './+page.server.ts'

const event = (fetch: unknown) => ({ fetch, params: { id: 'p1' }, url: new URL('http://x/post/p1'), parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } }) }) as never

test('a missing post is a 404, a backend failure is a 503', async () => {
	await expect(load(event(vi.fn(async () => new Response('{}', { status: 404 }))))).rejects.toMatchObject({ status: 404 })
	await expect(load(event(vi.fn(async () => new Response('{}', { status: 500 }))))).rejects.toMatchObject({ status: 503 })
	await expect(load(event(vi.fn(async () => new Response('{"model":"other"}', { status: 200 }))))).rejects.toMatchObject({ status: 503 })
})

test("a reply's page describes the reply, not the post that started the thread", async () => {
	const item = (id: string, content: string, parent: string | null) => ({ kind: 'item', item: {
		kind: 'logical_item', id, origin: 'local', parentResolutionState: parent ? 'resolved' : 'none', parentLogicalItemId: parent, threadRootId: parent,
		selectedAuthor: { kind: 'local', id: 'u1', handle: 'ann', displayName: 'Ann' }, title: null, content, contentMarkdown: null, permalink: `/post/${id}`,
		sourceLink: null, replyContext: null, enclosures: [], publishedAt: '2026-12-29T00:00:00.000Z', updatedAt: null, updatedAtProvenance: null,
		directReplyCount: 0, conversationReplyCount: 0, classification: { personal: false, federated: false } } })
	const body = { model: 'logical-v2', requestedLogicalItemId: 'p1', rootId: 'root', nodes: [item('root', 'The question', null), item('p1', 'The answer', 'root')], truncated: { depth: false, nodes: false, cycle: false } }
	const out = (await load(event(vi.fn(async () => new Response(JSON.stringify(body)))))) as { meta: { title: string } }
	expect(out.meta.title).toBe('The answer — RSC')
})

test('removing the post you are viewing goes home; removing another one stays', async () => {
	const run = (id: string) => actions.deletePost({
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams({ id }) }),
		fetch: vi.fn(async () => new Response('{}', { status: 200 })), params: { id: 'p1' }, url: new URL('http://x/'),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }
	} as never)
	await expect(run('p1')).rejects.toMatchObject({ status: 303, location: '/' })
	expect(await run('p2')).toEqual({ removed: true })
})
```

`web/src/routes/card.server.test.ts`:

```ts
import { test, expect, vi } from 'vitest'
import { GET as post } from './post/[id]/card.jpg/+server.ts'
import { GET as person } from './u/[handle]/card.jpg/+server.ts'
import { GET as publisher } from './p/[publisherId]/card.jpg/+server.ts'

const core = (status = 200) => vi.fn(async (..._a: unknown[]) => new Response('jpg', { status, headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=600', 'retry-after': '30', 'set-cookie': 'a=b' } }))

test.each([
	[post, { id: 'a/../b' }, '/post/a%2F..%2Fb/card.jpg'],
	[person, { handle: 'ann' }, '/users/ann/card.jpg'],
	[publisher, { publisherId: 'p1' }, '/publishers/p1/card.jpg']
])('passes the card on, without cookies or the query', async (GET, params, path) => {
	const fetch = core()
	const res = await GET({ params, fetch, url: new URL('http://x/?v=1') } as never)
	expect(String(fetch.mock.calls[0][0]).endsWith(path)).toBe(true)
	expect(fetch.mock.calls[0][1]).toEqual({ credentials: 'omit' })
	expect(res.headers.get('cache-control')).toBe('public, max-age=600')
	expect(res.headers.get('x-content-type-options')).toBe('nosniff')
	expect(res.headers.get('set-cookie')).toBeNull()
})

test('an error keeps its status', async () => {
	const res = await post({ params: { id: 'x' }, fetch: core(503) } as never)
	expect([res.status, res.headers.get('retry-after')]).toEqual([503, '30'])
})
```

- [ ] **Step 2: Run them, expect failure:** `npm test -w web -- meta MetaTags post.load card.server`

- [ ] **Step 3: Types and values.** In `web/src/lib/types.ts`:

```ts
// What a page says about itself outside RSC. Anything left out falls back to the
// site's own values; `canonical` left out means this page's own address.
export interface PageMeta {
	title: string
	ogTitle?: string
	description?: string
	type?: 'article' | 'profile'
	image?: string // path on this site
	alt?: string
	canonical?: string
	noindex?: true
}
```

In `web/src/app.d.ts` replace `// interface PageData {}` with `interface PageData { meta?: import('#lib/types.ts').PageMeta }`.

`web/src/lib/server/meta.ts`:

```ts
import { createHash } from 'node:crypto'
import { cardText, nameCard } from '@rsc/render/src/card-text.ts'
import type { PageMeta, TimelineEntry } from '#lib/types.ts'

// A new address for a changed card: apps keep a preview picture for as long as its
// address stays the same. Core ignores the value.
const version = (...parts: (string | null)[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 10)

export function postMeta(post: (TimelineEntry & { contentHtml: string }) | undefined, siteName: string): PageMeta {
	if (!post || post.placeholder) return { title: `Conversation — ${siteName}`, noindex: true }
	const author = post.author.displayName
	const t = cardText({ title: post.title, author, html: post.contentHtml, enclosures: post.enclosures, siteName })
	return {
		title: `${t.headline} — ${siteName}`,
		ogTitle: t.ogTitle,
		description: t.description,
		type: 'article',
		...(t.drawable ? { image: `/post/${encodeURIComponent(post.id)}/card.jpg?v=${version(author, t.body, siteName, t.photo)}`, alt: `${author}: ${t.body}` } : {}),
		...(post.source === 'remote' && post.url ? { canonical: post.url } : {})
	}
}

// A person or a publisher. `path` is their page; `line` is the small line on the card.
export function nameMeta(p: { title: string; name: string; line: string; path: string }, siteName: string): PageMeta {
	const card = nameCard({ name: p.name, line: p.line, siteName })
	return {
		title: `${p.title} — ${siteName}`,
		ogTitle: p.name,
		description: `Posts by ${p.name} on ${siteName}`,
		type: 'profile',
		...(card.drawable ? { image: `${p.path}/card.jpg?v=${version(p.line, card.body, siteName, null)}`, alt: p.name } : {})
	}
}
```

- [ ] **Step 4: `web/src/lib/MetaTags.svelte`**

```svelte
<script lang="ts">
	import type { PageMeta, Site } from './types'

	// The ONLY writer of preview tags, rendered once by the root layout: Svelte keeps
	// every copy of a <meta> that layouts and pages write, and each must appear once.
	// `url` is typed by what is read: SvelteKit's page.url is a read-only URL.
	let { meta, site, url }: { meta?: PageMeta; site: Site; url: Pick<URL, 'origin' | 'pathname'> & { searchParams: { has(name: string): boolean } } } = $props()

	const self = $derived(url.origin + url.pathname)
	const description = $derived(meta?.description ?? site.description)
	const ours = $derived(meta?.image ?? (site.imageUrl ? null : '/site-card.jpg'))
</script>

<svelte:head>
	<meta name="description" content={description} />
	<meta property="og:site_name" content={site.name} />
	<meta property="og:type" content={meta?.type ?? 'website'} />
	<meta property="og:title" content={meta?.ogTitle ?? site.name} />
	<meta property="og:description" content={description} />
	<meta property="og:url" content={self} />
	<meta property="og:image" content={ours ? url.origin + ours : site.imageUrl} />
	{#if ours}
		<meta property="og:image:width" content="1200" />
		<meta property="og:image:height" content="630" />
	{/if}
	<meta property="og:image:alt" content={meta?.alt ?? site.name} />
	<meta name="twitter:card" content="summary_large_image" />
	{#if meta?.noindex}<meta name="robots" content="noindex" />{/if}
	{#if !url.searchParams.has('before')}<link rel="canonical" href={meta?.canonical ?? self} />{/if}
</svelte:head>
```

In `+layout.svelte`: import it, and put `<MetaTags meta={page.data.meta} site={data.site} url={page.url} />` right after the existing `</svelte:head>`. Delete the `<meta name="description" …/>` from `about/+page.svelte`. In `routes/+page.svelte:132`: `<svelte:head><title>{data.site.name}</title></svelte:head>`.

- [ ] **Step 5: Loads.** `post/[id]/+page.server.ts` — import `error`, `postMeta`; replace `load`:

```ts
export const load: PageServerLoad = async ({ fetch, params, url, parent }) => {
	const heldFlash = url.searchParams.get('held') === '1'
	// A malformed reply throws like an outage does: neither is "no such conversation".
	// Placeholder (unavailable-ancestor) nodes ride through as neutral marker entries;
	// item nodes render as cards (D11). 503, so a search engine tries again.
	const t = await getLogicalThread(fetch, params.id).catch(() => error(503, "Can't load this page right now — try again shortly."))
	if (!t) error(404, 'No such conversation.')
	const thread = enrichEntries(t.entries)
	const { site } = await parent()
	return { postId: params.id, thread, rootId: t.rootId ?? params.id, heldFlash, meta: postMeta(thread.find((e) => e.id === params.id), site.name) }
}
```

At the end of `deletePost`, before `return { removed: true }` and outside the `try`:

```ts
		// This page may be gone now (a post without replies is a 404).
		if (id === event.params.id) redirect(303, '/')
```

`post/[id]/+page.svelte`: title becomes `<title>{data.meta?.title ?? 'Conversation'}</title>`; remove the `data.coreDown` line (an outage is now the error page).

`logical-api.ts`, `getLogicalRiverOrEmpty`: add `lens: TimelineLens | null` to the return type, `lens: page.lens` on success and `lens: null` on a contract violation; add `lens: null` to the expectation at `logical-api.test.ts:199`.

`u/[handle]/+page.server.ts`: take `parent`; destructure `lens` from the river; return also `meta: nameMeta({ title: `@${params.handle}`, name: lens?.kind === 'local_author' ? lens.account.displayName : `@${params.handle}`, line: `@${params.handle}`, path: `/u/${encodeURIComponent(params.handle)}` }, (await parent()).site.name)`. Its `+page.svelte` title: `{data.meta?.title ?? `@${data.handle} — ${data.site.name}`}` (an outage has no `meta`).

`p/[publisherId]/+page.server.ts`: replace the `try/catch` so that only core's 404 is a 404:

```ts
	const page = await getLogicalTimeline(fetch, { publisher: params.publisherId, before }).catch((e: unknown) => {
		// core's 404 (unknown or non-public publisher) and a fail-closed contract
		// violation are the same neutral 404; anything else is an outage.
		if (e instanceof LogicalContractError || (e instanceof Error && e.message === 'timeline 404')) error(404, 'no such page')
		error(503, "Can't load this page right now — try again shortly.")
	})
	if (page.lens.kind !== 'publisher') error(404, 'no such page')
	const { publisher } = page.lens
	const { site } = await parent()
	const line = new URL(publisher.canonicalFeedUrl).host
	return { publisher, timeline: enrichEntries(page.entries), nextCursor: page.nextCursor, isFirstPage: !before,
		meta: nameMeta({ title: publisher.displayName, name: publisher.displayName, line, path: `/p/${encodeURIComponent(params.publisherId)}` }, site.name) }
```

(import `LogicalContractError` from `#lib/logical-types.ts`.) Its title: `{data.meta?.title ?? data.publisher.displayName}`. In `u-page.test.ts` and `publisher.load.test.ts` add `parent: async () => ({ site: { name: 'RSC', description: '', imageUrl: null } })` to the events, and add to them: a live handle's result has `meta` matching `{ title: '@alice — RSC', ogTitle: 'Alice' }`; the empty publisher's has `{ title: 'Pub One — RSC', description: 'Posts by Pub One on RSC' }`; a 500 from core gives the publisher page status 503. In `delete.actions.test.ts` change the default `id = 'p1'` of `sessionedEvent` to `'viewed'`, so those tests keep checking the request rather than the redirect.

- [ ] **Step 6: Card pass-through.** `web/src/lib/server/card.ts`:

```ts
import { base } from './session.ts'

// Core is not reachable by browsers or preview bots, so web hands its cards on. No
// cookies: a card shows what an anonymous visitor may see.
export async function passCard(f: typeof fetch, path: string): Promise<Response> {
	const upstream = await f(`${base()}${path}`, { credentials: 'omit' })
	const headers = new Headers({ 'x-content-type-options': 'nosniff' })
	for (const h of ['content-type', 'cache-control', 'retry-after']) {
		const v = upstream.headers.get(h)
		if (v) headers.set(h, v)
	}
	return new Response(upstream.body, { status: upstream.status, headers })
}
```

The three `+server.ts` files, in order `post/[id]/card.jpg`, `u/[handle]/card.jpg`, `p/[publisherId]/card.jpg`:

```ts
import type { RequestHandler } from './$types'
import { passCard } from '#lib/server/card.ts'

export const GET: RequestHandler = ({ params, fetch }) => passCard(fetch, `/post/${encodeURIComponent(params.id)}/card.jpg`)
```

```ts
import type { RequestHandler } from './$types'
import { passCard } from '#lib/server/card.ts'

export const GET: RequestHandler = ({ params, fetch }) => passCard(fetch, `/users/${encodeURIComponent(params.handle)}/card.jpg`)
```

```ts
import type { RequestHandler } from './$types'
import { passCard } from '#lib/server/card.ts'

export const GET: RequestHandler = ({ params, fetch }) => passCard(fetch, `/publishers/${encodeURIComponent(params.publisherId)}/card.jpg`)
```

- [ ] **Step 7: Error page and icon.** `web/src/routes/+error.svelte` (invoke `ui-ux-pro-max` first; it uses existing classes only):

```svelte
<script lang="ts">
	import { page } from '$app/state'

	const missing = $derived(page.status === 404)
</script>

<svelte:head><title>{missing ? 'Not found' : 'Something went wrong'} — {page.data.site?.name ?? 'RSC'}</title></svelte:head>

<div class="lens">
	<h1>{missing ? 'Not found' : 'Something went wrong'}</h1>
	<p class="notice" role="alert">{page.error?.message}</p>
	<p><a href="/">Back to the timeline</a></p>
</div>
```

Add `site?: import('#lib/types.ts').Site` to `App.PageData`. `web/src/lib/assets/favicon.svg`:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#c2410c" d="M0 0h32v32H0z"/><circle cx="18" cy="25" r="3.6" fill="#f3f2f2"/><path d="M7.5 28.5A10.5 10.5 0 0 1 18 18H28M-1 28.5A19 19 0 0 1 18 9.5H28" fill="none" stroke="#f3f2f2" stroke-width="4.4"/></svg>
```

- [ ] **Step 8: Run the web suite and `npm run check -w web`.** PASS. `grep -rnE 'og:|twitter:|rel="canonical"|name="description"' web/src --include=*.svelte` lists only `MetaTags.svelte`.
- [ ] **Step 9: Commit** `feat(web): page titles, link previews and an error page`.

---

### Task 7: Check it in the real image

**Files:** Modify `CLAUDE.md` (the `render/` bullet and invariants), `docs/superpowers/ideas.md` (two entries), the spec's status line.

- [ ] **Step 1: Docs.** In `CLAUDE.md`, the `render/` bullet also names `src/plaintext.ts` and `src/card-text.ts` ("the text a page's preview tags and its drawn card share"). Add to the load-bearing invariants: "**Preview tags have one writer, cards have one drawing file.** `web/src/lib/MetaTags.svelte` writes every `og:`/`description`/`canonical` tag from the `meta` a `load` returns; `core/src/cards/draw.ts` is the only runtime import of Takumi, which must keep `emoji: false` and images as bytes, or it fetches from the network." In `ideas.md`, mark "OpenGraph, admin-configurable" as done with a link to the spec, and note under "Readable permalinks" that titles, previews and canonical are done while the slug is not.
- [ ] **Step 2: Full checks, in parallel:** core, web and mcp suites, both type checks, `npx npm@12 audit`. All pass; report any audit finding.
- [ ] **Step 3: `/ponytail-review`** on `git diff main...HEAD`; apply what holds. Then `graphify update .`.
- [ ] **Step 4: Build and run the Cloudron image** (`docker build -f cloudron/Dockerfile .`) the way the previous releases were checked, with a throwaway data directory and no network for the photo test's private address. Seed: a plain post, a post with an `https` photo, a reply, an emoji post, a Japanese post. Check over HTTP through nginx: one of each tag per page; `card.jpg` is a 1200×630 JPEG for each kind; 404 for a missing post; `/site-card.jpg` and the icon load; core's memory after 200 cards. Look at each card.
- [ ] **Step 5: Commit** `docs: link previews`. Report. Merging and deploying wait for the operator.
