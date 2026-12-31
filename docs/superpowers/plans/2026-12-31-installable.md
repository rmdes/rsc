# RSC on a phone: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** RSC can be installed on Android and iPhone like an app, and a page shared from another app is bookmarked, liked, reposted, quoted or answered in a few taps.

**Architecture:** Core keeps one icon picture in the settings and hands it out; web writes the app description and passes the icon on. `GET /share` only finds the address and leads to the existing `/new`, which gets a "shared" way of working; `/share/done` is the short confirmation. No service worker, no package, no migration.

**Tech Stack:** Hono 5 and better-sqlite3 (core), SvelteKit 3 / Svelte 5 (web), Takumi for the icon, vitest.

**Reviewed** in a clean context, which built it in a copy; its 19 findings are in here. Nothing is deployed before Task 9.

**Spec:** `docs/superpowers/specs/2026-12-31-installable-design.md` rev 2 (approved by rmdes). **Branch:** `installable`, on main `f4508542` (events, and RSVP as a type of its own in New: nine types, three rows on a phone).

## Global Constraints

- No new package. No migration. No service worker.
- `core/src` runs on Node's type stripping: no parameter properties, no enums, `.ts` in import paths. Any core route follows `.claude/skills/hono/SKILL.md`.
- The app's `id`, `start_url` and `scope` are `/` and never change.
- Nothing is ever posted by opening an address. `GET /share` sets at most the cookie `rsc.after`, and only for a real page load.
- If core does not answer, the app description and the icon answer 503, never the defaults.
- Everything works without JavaScript, except Paste, "Install RSC" and one step back after sharing.
- UI follows `design-system/rsc/MASTER.md`: no raw hex in components, 44px to press, text 16px in fields, WCAG AA. Invoke `ui-ux-pro-max:ui-ux-pro-max` before UI work, `svelte-skills:svelte-runes` before Svelte.
- Words for people are plain: "Install RSC", "Paste", "Look at it", "Undo", "Taken back".
- Comments are short and say why. Stage explicit paths, never `git add -A`. Commit messages end with "developed with the help of AI tools" and carry no attribution lines.
- Run tests in the worktree: `npx vitest run <file>` inside `core/` or `web/`; `npx tsc --noEmit` in `core/`; `npx svelte-check` in `web/` must say 0 ERRORS. Never run both full suites at once: the page thread times out.

## Files

| File | What it does |
|---|---|
| `core/src/cards/draw.ts` | `squarePicture` gets size, ground and format |
| `core/src/api/site-icon.ts` (new) | the three routes of the icon |
| `core/src/api/app.ts` | mounts them; `readSite` tells `icon` |
| `web/src/lib/server/app-icon.ts` (new) | the icon's address and the orange one's version |
| `web/src/routes/manifest.webmanifest/+server.ts` (new) | the app description |
| `web/src/routes/app-icon.png/+server.ts` (new), `web/src/lib/assets/app-icon.png` (new) | the icon |
| `web/src/lib/look.ts`, `Look.svelte`, `routes/+layout.svelte`, `app.html`, `app.css` | head tags, bar colour, edges |
| `web/src/routes/admin/settings/*` | upload and remove |
| `web/src/lib/InstallLink.svelte` (new), `AccountMenu.svelte`, `routes/settings/install/*` (new) | "Install RSC" |
| `web/src/lib/address.ts` (new) | the first web address in what people share or paste |
| `web/src/routes/share/+server.ts` (new), `lib/server/after.ts`, `routes/login/*` | taking a share, and the way through the login |
| `web/src/routes/share/done/*` (new) | the confirmation |
| `web/src/routes/new/*`, `PageCard.svelte`, `NewFields.svelte` | New when something was shared; New on a phone |
| `web/src/lib/PasteAddress.svelte` (new), `ComposerDialog.svelte` | Paste |

---

### Task 1: The icon in core

**Files:**
- Modify: `core/src/cards/draw.ts:52-61`, `core/src/api/app.ts` (`readSite`; next to `app.put('/admin/about'…)`)
- Create: `core/src/api/site-icon.ts`
- Test: `core/test/site-icon.test.ts`; `core/test/site-settings.test.ts` (three `toEqual`) and `core/test/admin-settings.test.ts:46` get `icon: null`

**Interfaces:**
- Consumes: `createPictureStore(service)` → `{ oneOfFew, upTo }` (`picture-routes.ts`), `isReadable(bytes)`.
- Produces: `squarePicture(photo, { size, ground, format }?)`; `PUT /admin/site-icon` (bytes → `{ icon: string }`), `DELETE /admin/site-icon` (→ `{ ok: true }`), `GET /site-icon` (PNG or 404); `GET /instance/config` and `GET /admin/settings` say `site.icon: string | null` (an ISO time).

- [ ] **Step 1: Write the failing test**

```ts
// core/test/site-icon.test.ts
import { expect, test } from 'vitest'
import { makeTestApp } from './approval-helper.ts'
import { bigPicture, smallPicture } from './picture-helper.ts'

async function setup() {
  const t = await makeTestApp()
  const admin = await t.admin()
  const put = (bytes: Buffer | string, cookie = admin) => t.app.request('/admin/site-icon', { method: 'PUT', headers: { cookie, 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) })
  const icon = async () => ((await (await t.send('GET', '/instance/config')).json()) as { site: { icon: string | null } }).site.icon
  return { ...t, admin, put, icon }
}

test('the icon is drawn anew: a square PNG of 512, whatever was sent', async () => {
  const t = await setup()
  expect(await t.icon()).toBeNull()
  expect((await t.app.request('/site-icon')).status).toBe(404)
  const sent = await bigPicture(900, 300)
  const res = await t.put(sent)
  expect(res.status).toBe(200)
  const at = await t.icon()
  expect(at).toMatch(/^\d{4}-\d\d-\d\dT/)
  expect(await res.json()).toEqual({ icon: at })
  const shown = await t.app.request('/site-icon')
  expect([shown.status, shown.headers.get('content-type'), shown.headers.get('x-content-type-options')]).toEqual([200, 'image/png', 'nosniff'])
  const png = Buffer.from(await shown.arrayBuffer())
  expect(png.toString('latin1', 1, 4)).toBe('PNG')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512])
})

test('removed, there is none; a new one has a new time', async () => {
  const t = await setup()
  await t.put(smallPicture)
  const first = await t.icon()
  await new Promise((r) => setTimeout(r, 5))
  await t.put(smallPicture)
  expect(await t.icon()).not.toBe(first)
  expect((await t.send('DELETE', '/admin/site-icon', t.admin)).status).toBe(200)
  expect(await t.icon()).toBeNull()
  expect((await t.app.request('/site-icon')).status).toBe(404)
})

test('only an admin, only a picture, and not too large', async () => {
  const t = await setup()
  const ann = await t.register('ann@x.test')
  expect((await t.put(smallPicture, ann)).status).toBe(403)
  expect((await t.send('DELETE', '/admin/site-icon', ann)).status).toBe(403)
  expect((await t.put(smallPicture, '')).status).toBe(401)
  const no = await t.put('<svg onload="alert(1)"/>')
  expect(no.status).toBe(400)
  expect(((await no.json()) as { error: string }).error).toContain('no picture')
  expect((await t.put('x'.repeat(11 * 1024 * 1024))).status).toBe(413) // at most 10 MB
  expect(await t.icon()).toBeNull()
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd core && npx vitest run test/site-icon.test.ts`
Expected: FAIL, `expected undefined to be null` (the config has no `icon`).

- [ ] **Step 3: Give `squarePicture` its options**

```ts
// core/src/cards/draw.ts, in place of the present squarePicture
// The middle of a picture as a square, drawn anew, so nothing else in the file (where it was taken, for one)
// is kept: a profile picture, or the icon of the site. Photo bytes must have passed isReadable.
export async function squarePicture(photo: Buffer, { size = 256, ground = GROUND, format = 'jpeg' as 'jpeg' | 'png' } = {}): Promise<Buffer> {
  const node = container({ style: { width: size, height: size, display: 'flex', backgroundColor: ground }, children: [upright(size, size)] })
  return Buffer.from(await onePhoto(() => render(node, {
    width: size, height: size, ...(format === 'png' ? { format } : { format, quality: 82 }), emoji: false,
    images: [{ src: PHOTO, data: photo, cache: 'none' as const }],
  })))
}
```

- [ ] **Step 4: The routes**

```ts
// core/src/api/site-icon.ts
import type { Hono } from 'hono'
import { isReadable, squarePicture } from '../cards/draw.ts'
import type { Service } from '../domain/service.ts'
import type { createPictureStore } from './picture-routes.ts'

// The icon of the site on a phone that has RSC installed. One picture in the settings, drawn anew; phones
// make it smaller themselves. site_icon_at is its version, so that web can let it be cached.
const ICON = 'site_icon', AT = 'site_icon_at'

// Below the gate for /admin/*.
export function mountSiteIconRoutes(app: Hono, { service, pictures }: { service: Service; pictures: ReturnType<typeof createPictureStore> }): void {
  app.put('/admin/site-icon', pictures.oneOfFew, pictures.upTo, async (c) => {
    const bytes = Buffer.from(await c.req.arrayBuffer())
    if (!(await isReadable(bytes))) return c.json({ error: 'that is no picture RSC can read (JPEG, PNG, WebP or GIF, at most 16 megapixels)' }, 400)
    const icon = new Date().toISOString()
    await service.setSetting(ICON, (await squarePicture(bytes, { size: 512, ground: '#ffffff', format: 'png' })).toString('base64'))
    await service.setSetting(AT, icon)
    return c.json({ icon })
  })

  app.delete('/admin/site-icon', async (c) => {
    await service.setSetting(AT, '')
    await service.setSetting(ICON, '')
    return c.json({ ok: true })
  })

  app.get('/site-icon', async (c) => {
    const png = await service.getSetting(ICON)
    if (!png) return c.json({ error: 'not found' }, 404)
    return c.body(new Uint8Array(Buffer.from(png, 'base64')), 200, { 'content-type': 'image/png', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
  })
}
```

In `core/src/api/app.ts`: `import { mountSiteIconRoutes } from './site-icon.ts'`; directly after the `app.put('/admin/about', …)` block `mountSiteIconRoutes(app, { service, pictures })`; and in `readSite`, inside `site`, after `imageUrl`:

```ts
      icon: (await getSetting('site_icon_at')) || null, // when it was put there; the picture is GET /site-icon
```

- [ ] **Step 5: Adjust the exact answers in `core/test/site-settings.test.ts`**

`{ name: null, description: null, imageUrl: null }` becomes `{ name: null, description: null, imageUrl: null, icon: null }`, and likewise in the two other `toEqual` of the first test. In `core/test/admin-settings.test.ts:46` `site` gets `icon: null` too.

- [ ] **Step 6: Run and see it pass**

Run: `cd core && npx vitest run test/site-icon.test.ts test/site-settings.test.ts test/instance-config.test.ts test/admin-settings.test.ts test/post-pictures.test.ts && npx tsc --noEmit`
Expected: all pass, no output from tsc.

- [ ] **Step 7: Commit**

```bash
git add core/src/cards/draw.ts core/src/api/site-icon.ts core/src/api/app.ts core/test/site-icon.test.ts core/test/site-settings.test.ts core/test/admin-settings.test.ts
git commit -m "feat(core): an icon for the site

developed with the help of AI tools"
```

---

### Task 2: Installable, with its colours and edges

**Files:**
- Create: `web/src/routes/manifest.webmanifest/+server.ts`, `web/src/routes/app-icon.png/+server.ts`, `web/src/lib/server/app-icon.ts`, `web/src/lib/assets/app-icon.png`
- Modify: `web/src/lib/api.ts` (`getInstanceConfig`, `NO_SITE`), `web/src/routes/+layout.server.ts`, `web/src/routes/+layout.svelte`, `web/src/lib/look.ts`, `web/src/lib/Look.svelte`, `web/src/app.html`, `web/src/app.css`
- Test: `web/src/routes/installable.test.ts`

**Interfaces:**
- Consumes: Task 1's `site.icon` and `GET /site-icon`.
- Produces: `iconPath(at: string | null): string` → `/app-icon.png?v=…`; `appIcon` in the data of every page; `GROUNDS: Record<Palette, readonly [light: string, dark: string]>` and `barColours(look: Look): readonly [string, string]` in `look.ts`.

- [ ] **Step 1: Write the failing test**

```ts
// web/src/routes/installable.test.ts
import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { GET as manifest } from './manifest.webmanifest/+server.ts'
import { GET as icon } from './app-icon.png/+server.ts'
import { iconPath } from '#lib/server/app-icon.ts'
import { GROUNDS, barColours } from '#lib/look.ts'

const AT = '2026-12-31T10:00:00.000Z'
const core = (site: object | null, status = 200) => vi.fn(async (u: string) =>
	u.endsWith('/site-icon') ? new Response('png', { status: site && (site as { icon?: string }).icon ? 200 : 404, headers: { 'content-type': 'image/png' } })
	: status === 200 ? Response.json({ site: { name: null, description: null, imageUrl: null, icon: null, ...site }, palette: 'nord' }) : new Response('', { status }))
const down = async () => { throw new TypeError('fetch failed') }
const ask = (get: unknown, fetch: unknown, q = '') => (get as (e: object) => Promise<Response>)({ fetch, url: new URL(`https://rsc.test/x${q}`) })

test('the description has the name, icon and colours of the site', async () => {
	const res = await ask(manifest, core({ name: 'Paul’s river', description: 'Feeds, slowly.', icon: AT }))
	expect([res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual(['application/manifest+json', 'no-cache'])
	const m = await res.json()
	expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', name: 'Paul’s river', short_name: 'Paul’s river', description: 'Feeds, slowly.', display: 'standalone', background_color: '#eceff4', theme_color: '#eceff4' })
	expect(m.icons).toHaveLength(4)
	for (const i of m.icons) expect(i).toMatchObject({ src: iconPath(AT), type: 'image/png' })
	expect(m.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`)).toEqual(['192x192 any', '192x192 maskable', '512x512 any', '512x512 maskable'])
	expect(m.shortcuts.map((s: { url: string }) => s.url)).toEqual(['/new?type=note', '/new?type=bookmark', '/for-you'])
	expect(await (await ask(manifest, core(null))).json()).toMatchObject({ name: 'RSC', short_name: 'RSC' })
})

test('while core is down there is no description and no icon: phones keep what they have', async () => {
	for (const f of [down, core(null, 500)]) for (const get of [manifest, icon]) {
		const res = await ask(get, f, '?v=x')
		expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store'])
	}
})

test('the icon: the site\'s own, else the orange one, kept long only under its present address', async () => {
	const own = core({ icon: AT })
	const now = await ask(icon, own, iconPath(AT).slice('/app-icon.png'.length))
	expect([await now.text(), now.headers.get('cache-control')]).toEqual(['png', 'public, max-age=31536000, immutable'])
	expect((await ask(icon, own, '?v=old')).headers.get('cache-control')).toBe('no-cache')
	const orange = await ask(icon, core(null), iconPath(null).slice('/app-icon.png'.length))
	expect([orange.status, orange.headers.get('content-type'), orange.headers.get('cache-control')]).toEqual([200, 'image/png', 'public, max-age=31536000, immutable'])
	const png = Buffer.from(await orange.arrayBuffer())
	expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512])
})

test('the colours of the bar are the grounds in app.css', () => {
	const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8')
	for (const [palette, [light, dark]] of Object.entries(GROUNDS)) {
		const block = css.slice(css.indexOf(`[data-palette='${palette}']`))
		expect(/--color-background: light-dark\((#\w+), (#\w+)\)/.exec(block)!.slice(1), palette).toEqual([light, dark])
	}
	expect(barColours({ mode: 'auto', palette: 'nord' })).toEqual(GROUNDS.nord)
	expect(barColours({ mode: 'dark', palette: 'nord' })).toEqual([GROUNDS.nord[1], GROUNDS.nord[1]])
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd web && npx vitest run src/routes/installable.test.ts`
Expected: FAIL, the routes cannot be imported.

- [ ] **Step 3: Make the orange picture once**

```bash
cd core && node --input-type=module -e "
import { readFileSync, writeFileSync } from 'node:fs'
import { render } from 'takumi-js'
import { container, image } from 'takumi-js/helpers'
const svg = readFileSync('../web/src/lib/assets/favicon.svg')
writeFileSync('../web/src/lib/assets/app-icon.png', await render(container({ style: { width: 512, height: 512, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#c2410c' }, children: [image({ src: 'data:image/svg+xml;base64,' + svg.toString('base64'), width: 380, height: 380 })] }), { width: 512, height: 512, format: 'png', emoji: false }))"
```

Open the file and look: orange to all edges, the white feed sign inside a circle of 80%, since phones may cut it round.

- [ ] **Step 4: Write the code**

```ts
// web/src/lib/server/app-icon.ts
// The icon of the installed app. Its address changes with it, so it can be kept for long.
const ORANGE = '1' // raise it when lib/assets/app-icon.png changes
export const versionOf = (at: string | null): string => at ?? ORANGE
export const iconPath = (at: string | null): string => `/app-icon.png?v=${encodeURIComponent(versionOf(at))}`

export interface SiteConfig { site?: { name?: string | null; description?: string | null; icon?: string | null }; palette?: string | null }
export const AWAY = () => new Response('', { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '30' } })
```

```ts
// web/src/routes/manifest.webmanifest/+server.ts
import { DEFAULT_SITE_NAME } from '@rsc/render/src/card-text.ts'
import { GROUNDS, readLook } from '#lib/look.ts'
import { AWAY, iconPath, type SiteConfig } from '#lib/server/app-icon.ts'
import { base } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

// What a phone needs to install RSC. Asked of core directly: getInstanceConfig gives defaults while core is down, and an
// installed app would take those for the site's new name and icon.
export const GET: RequestHandler = async ({ fetch }) => {
	const res = await fetch(`${base()}/instance/config`).catch(() => null)
	if (!res?.ok) return AWAY()
	const { site, palette } = (await res.json()) as SiteConfig
	const name = site?.name || DEFAULT_SITE_NAME
	const ground = GROUNDS[readLook(undefined, palette).palette][0]
	const src = iconPath(site?.icon ?? null)
	return new Response(JSON.stringify({
		id: '/', start_url: '/', scope: '/', // never change: phones know the app by them
		name, short_name: name, ...(site?.description && { description: site.description }),
		display: 'standalone', background_color: ground, theme_color: ground,
		icons: ['192x192', '512x512'].flatMap((sizes) => ['any', 'maskable'].map((purpose) => ({ src, sizes, type: 'image/png', purpose }))),
		shortcuts: [{ name: 'New note', url: '/new?type=note' }, { name: 'Bookmark', url: '/new?type=bookmark' }, { name: 'For you', url: '/for-you' }]
	}), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' } })
}
```

```ts
// web/src/routes/app-icon.png/+server.ts
import { read } from '$app/server'
import orange from '#lib/assets/app-icon.png'
import { AWAY, versionOf, type SiteConfig } from '#lib/server/app-icon.ts'
import { base } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ fetch, url }) => {
	const config = await fetch(`${base()}/instance/config`).catch(() => null)
	if (!config?.ok) return AWAY()
	const at = ((await config.json()) as SiteConfig).site?.icon ?? null
	const from = at ? await fetch(`${base()}/site-icon`).catch(() => null) : read(orange)
	if (!from?.ok) return AWAY()
	const current = url.searchParams.get('v') === versionOf(at)
	return new Response(from.body, { headers: { 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': current ? 'public, max-age=31536000, immutable' : 'no-cache' } })
}
```

`read` from `$app/server` needs the running server. In the test add `vi.mock('$app/server', () => ({ read: () => new Response(readFileSync(new URL('../lib/assets/app-icon.png', import.meta.url))) }))` above the imports. adapter-node gives `read` in the built version; Step 6 shows it there.

`web/src/lib/look.ts`, at the end:

```ts
// The ground of each palette in light and dark, as in app.css (a test compares them): for the bar of the phone, which knows no CSS.
export const GROUNDS: Record<Palette, readonly [light: string, dark: string]> = {
	rsc: ['#ffffff', '#17151b'], solarized: ['#fdf6e3', '#002b36'], nord: ['#eceff4', '#2e3440'], gruvbox: ['#fbf1c7', '#282828'], catppuccin: ['#eff1f5', '#1e1e2e']
}
// For a device in light and one in dark. Whoever chose one of the two has it on both.
export function barColours({ mode, palette }: Look): readonly [string, string] {
	const [light, dark] = GROUNDS[palette]
	return mode === 'auto' ? [light, dark] : mode === 'light' ? [light, light] : [dark, dark]
}
```

`web/src/lib/Look.svelte`, last lines of `choose`, and `barColours` in its import:

```ts
		const bar = barColours(chosen)
		document.querySelectorAll('meta[name="theme-color"]').forEach((m, i) => m.setAttribute('content', bar[i]))
```

`web/src/lib/api.ts`: `NO_SITE` gets `icon: null`; both types of `site` in `getInstanceConfig` get `icon: string | null` (`icon?: string | null` in the body's); the answer becomes `site: { ...NO_SITE, ...body.site }`. The type `Site` of the pages stays as it is: they need only the address of the icon.

`web/src/routes/+layout.svelte`, in `<svelte:head>` after the favicon, with `import { barColours } from '#lib/look.ts'`. `iconPath` stands in a server file, so the layout's `load` gives `appIcon: iconPath(cfg.site.icon)` in `commonExtras`:

```svelte
	<link rel="manifest" href="/manifest.webmanifest" />
	<!-- An iPhone takes these before what the manifest says. -->
	<link rel="apple-touch-icon" href={data.appIcon} />
	<meta name="apple-mobile-web-app-title" content={data.site.name} />
	{#each barColours(data.look) as colour, i (i)}<meta name="theme-color" content={colour} media="(prefers-color-scheme: {i ? 'dark' : 'light'})" />{/each}
```

`web/src/app.html`: the viewport becomes `width=device-width, initial-scale=1, viewport-fit=cover`.

`web/src/app.css`: in the rule for `.nav, .wide, .lens, .site-footer, .update p`

```css
	padding-inline: max(1rem, 3vw, env(safe-area-inset-left), env(safe-area-inset-right)); /* clear of a notch */
```

in `.site-footer` after `padding-block`

```css
	padding-bottom: calc(var(--space-xl) + env(safe-area-inset-bottom));
```

and in the `@media (max-width: 767px)` block of `dialog.composer-dialog`

```css
	.composer-dialog-body {
		padding: max(var(--space-lg), env(safe-area-inset-top)) max(var(--space-lg), env(safe-area-inset-right)) max(var(--space-lg), env(safe-area-inset-bottom)) max(var(--space-lg), env(safe-area-inset-left));
	}
```

This block stands before the general `.composer-dialog-body` rule: move the media rule below it, or it has no effect.

- [ ] **Step 5: Run and see it pass**

Run: `cd web && npx vitest run src/routes/installable.test.ts src/routes/layout.load.test.ts src/routes/layout.render.test.ts src/lib && npx svelte-check | tail -1`
Expected: all pass, `0 ERRORS`. `layout.load.test.ts` compares the whole answer: `DEFAULT_LOOK` there gets `appIcon: '/app-icon.png?v=1'`. `layout.render.test.ts` builds its own `data`: give it `look: { mode: 'auto', palette: 'rsc' }` and the same `appIcon`, and add there:

```ts
it('a phone finds what it needs to install RSC', () => {
	const html = head('/');
	for (const part of ['rel="manifest" href="/manifest.webmanifest"', 'rel="apple-touch-icon"', 'name="apple-mobile-web-app-title" content="web.test"']) expect(html).toContain(part);
	expect(html.match(/name="theme-color"/g)).toHaveLength(2);
});
```

- [ ] **Step 6: Chrome's own check**

Start the built version (`npm run build -w web`, then core and web as in `tmp/dev.sh`, but `node web/build/index.js`), open it in Chrome at 390 × 760 and ask over the DevTools protocol:

```js
const s = await page.context().newCDPSession(page)
await s.send('Page.enable')
;[await s.send('Page.getAppManifest'), await s.send('Page.getInstallabilityErrors')]
```

Expected: `errors: []` in the manifest and `installabilityErrors: []`. If it asks for a real 192 picture, `GET /app-icon.png` learns `&s=192` and core draws both when the icon is put there; say so in the commit.

- [ ] **Step 7: Commit**

```bash
git add web/src/routes/manifest.webmanifest web/src/routes/app-icon.png web/src/lib/server/app-icon.ts web/src/lib/assets/app-icon.png web/src/lib/api.ts web/src/routes/+layout.server.ts web/src/routes/+layout.svelte web/src/lib/look.ts web/src/lib/Look.svelte web/src/app.html web/src/app.css web/src/routes/installable.test.ts web/src/routes/layout.render.test.ts web/src/routes/layout.load.test.ts
git commit -m "feat(web): RSC can be installed on a phone

developed with the help of AI tools"
```

---

### Task 3: The admin uploads the icon

**Files:**
- Modify: `web/src/routes/admin/settings/+page.svelte`, `+page.server.ts`, `web/src/lib/api.ts` (type of the admin settings' `site`)
- Test: `web/src/routes/admin-settings.actions.test.ts`

**Interfaces:**
- Consumes: `PUT`/`DELETE /admin/site-icon`; `data.appIcon` (Task 2).
- Produces: actions `?/icon` and `?/removeIcon`.

- [ ] **Step 1: Write the failing test** (append; use the file's own helpers for `event` if it has them, else this one)

```ts
test('the icon goes to core as bytes; without a file nothing is sent', async () => {
	const sent: [string, string, number][] = []
	const ev = (form: FormData, status = 200) => ({
		url: new URL('http://x/admin/settings'), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] },
		request: new Request('http://x/', { method: 'POST', body: form }),
		fetch: async (u: string, i: RequestInit) => { sent.push([i.method!, new URL(u).pathname, (i.body as ArrayBuffer | undefined)?.byteLength ?? 0]); return Response.json(status === 200 ? { icon: 'now' } : { error: 'that is no picture RSC can read' }, { status }) }
	}) as never
	const file = () => { const f = new FormData(); f.set('icon', new File(['12345'], 'i.png')); return f }
	expect(await actions.icon(ev(file()))).toEqual({ iconSaved: true })
	expect(await actions.icon(ev(new FormData()))).toMatchObject({ status: 400, data: { iconError: 'Choose a picture first.' } })
	expect(await actions.icon(ev(file(), 400))).toMatchObject({ status: 400, data: { iconError: 'that is no picture RSC can read' } })
	expect(await actions.removeIcon(ev(new FormData()))).toEqual({ iconSaved: true })
	expect(sent).toEqual([['PUT', '/admin/site-icon', 5], ['PUT', '/admin/site-icon', 5], ['DELETE', '/admin/site-icon', 0]])
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd web && npx vitest run src/routes/admin-settings.actions.test.ts`
Expected: FAIL, `actions.icon is not a function`.

- [ ] **Step 3: Write the code**

```ts
// web/src/routes/admin/settings/+page.server.ts, inside `actions`, after `save`; imports: errorMessage from '#lib/api.ts', base from '#lib/server/session.ts',
// and type RequestEvent from '@sveltejs/kit'
	// A form of its own: the one above is one JSON request and takes no file.
	icon: async (event) => {
		const file = (await event.request.formData()).get('icon')
		if (!(file instanceof File) || !file.size) return fail(400, { iconError: 'Choose a picture first.' })
		return sendIcon(event, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: await file.arrayBuffer() })
	},
	removeIcon: (event) => sendIcon(event, { method: 'DELETE' })
```

```ts
// the same file, above `actions`
async function sendIcon(event: Pick<RequestEvent, 'fetch' | 'url' | 'cookies'>, init: RequestInit) {
	const res = await fetcher(event)(`${base()}/admin/site-icon`, init).catch(() => null)
	return res?.ok ? { iconSaved: true } : fail(res?.status ?? 503, { iconError: res ? await errorMessage(res, 'That did not work.') : 'The server could not be reached. Try again in a moment.' })
}
```

The picture's address is `data.appIcon`, which the layout gives every page.

```svelte
<!-- web/src/routes/admin/settings/+page.svelte, below the big form -->
<h3 id="icon">The icon on a phone</h3>
<p class="field-hint" id="icon-hint">For people who install this site on their phone. Square, best at 512 pixels or more. Phones cut the corners or make it round, so keep what matters in the middle.</p>
{#if form?.iconError}<p class="error" role="alert">{form.iconError}</p>{/if}
{#if form?.iconSaved}<p class="notice confirm" role="status">Saved. A phone that has the app already may keep the old icon until it is installed again.</p>{/if}
<p class="icons"><img class="round" src={data.appIcon} alt="The icon, round" width="72" height="72" /><img src={data.appIcon} alt="The icon, with rounded corners" width="72" height="72" /></p>
<form method="POST" action="?/icon#icon" enctype="multipart/form-data" class="field">
	<label for="icon-file">{data.settings.site.icon ? 'Another picture' : 'Picture'}</label>
	<input id="icon-file" name="icon" type="file" accept="image/jpeg,image/png,image/webp,image/gif" required aria-describedby="icon-hint" />
	<button>Save the icon</button>
</form>
{#if data.settings.site.icon}<form method="POST" action="?/removeIcon#icon"><button class="danger-link">Remove, and use RSC's own</button></form>{/if}

<style>
	.icons { display: flex; gap: var(--space-md); }
	.icons img { border-radius: 22%; }
	.icons .round { border-radius: 50%; }
</style>
```

- [ ] **Step 4: Run and see it pass**

Run: `cd web && npx vitest run src/routes/admin-settings.actions.test.ts src/routes/admin && npx svelte-check | tail -1`
Expected: pass, `0 ERRORS`. If the page has a `<style>` already, merge into it.

- [ ] **Step 5: Commit**

```bash
git add web/src/routes/admin/settings web/src/lib/api.ts web/src/routes/admin-settings.actions.test.ts
git commit -m "feat(web): admins choose the icon of the installed app

developed with the help of AI tools"
```

---

### Task 4: "Install RSC"

**Files:**
- Create: `web/src/lib/InstallLink.svelte`, `web/src/routes/settings/install/+page.svelte`, `+page.server.ts`
- Modify: `web/src/app.html`, `web/src/lib/AccountMenu.svelte`, `web/src/routes/settings/+layout.svelte`, `web/src/app.d.ts`
- Test: `web/src/routes/settings/tabs.test.ts`, `web/src/lib/AccountMenu.test.ts`

**Interfaces:**
- Produces: `window.rscInstall?: { prompt(): Promise<unknown> } | null` and the event `rsc:install`; page `/settings/install`.

- [ ] **Step 1: Write the failing tests**

In `tabs.test.ts` the list of tabs ends with `'/settings/apps', '/settings/install'`, and:

```ts
test('the steps to install are for members, and name both kinds of phones', async () => {
	const install = await import('./install/+page.server.ts'), { default: Install } = await import('./install/+page.svelte')
	const load = (who: object | null) => (install.load as unknown as (e: unknown) => Promise<unknown>)({ parent: async () => ({ me: who }) })
	await expect(load(null)).rejects.toMatchObject({ location: '/login' })
	await expect(load({ ...me, isAnonymous: true })).rejects.toMatchObject({ location: '/settings' })
	const html = render(Install, { props: { data: { me, site: { name: 'Garden' } } } } as never).body
	for (const part of ['Garden on your phone', 'Android', 'iPhone', 'Add to Home Screen', 'password']) expect(html).toContain(part)
})
```

In `AccountMenu.test.ts`:

```ts
test('"Install RSC" comes only by script, on a phone', () => {
	expect(whole({})).not.toContain('/settings/install')
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd web && npx vitest run src/routes/settings/tabs.test.ts src/lib/AccountMenu.test.ts`
Expected: FAIL on the list of tabs and on the missing page. The test of the menu passes already: it only guards the page without script. The rest of the menu entry is looked at in Chrome: with `hasTouch`, 390 pixels wide, and with a made-up `beforeinstallprompt`.

- [ ] **Step 3: Write the code**

`web/src/app.html`, inside the present `<script>`, at its end:

```js
			// Chrome offers to install RSC, perhaps before the scripts have started. Kept for lib/InstallLink.svelte.
			addEventListener('beforeinstallprompt', (e) => {
				e.preventDefault();
				window.rscInstall = e;
				dispatchEvent(new Event('rsc:install'));
			});
```

`web/src/app.d.ts`, inside `declare global`: `interface Window { rscInstall?: { prompt(): Promise<unknown> } | null }`

```svelte
<!-- web/src/lib/InstallLink.svelte -->
<script lang="ts">
	// In the account menu, on a phone, while RSC runs in a browser. Where the browser offers to install (kept by app.html) it asks
	// at once; everywhere else this leads to the steps.
	let phone = $state(false)
	let offered = $state(false)
	$effect(() => {
		const inApp = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
		phone = !inApp && matchMedia('(pointer: coarse) and (max-width: 767px)').matches
		const look = () => void (offered = !!window.rscInstall)
		look()
		addEventListener('rsc:install', look)
		return () => removeEventListener('rsc:install', look)
	})
	function install(e: MouseEvent) {
		if (!window.rscInstall) return
		e.preventDefault()
		// An offer is good for one question. After a "no" this is the link to the steps again.
		void window.rscInstall.prompt().catch(() => {})
		window.rscInstall = null
		offered = false
	}
</script>

{#if phone}<a href="/settings/install" onclick={install} data-offered={offered}>Install RSC</a>{/if}
```

`AccountMenu.svelte`: `import InstallLink from '#lib/InstallLink.svelte'`, and below `<a href="/settings">Settings</a>`: `{#if !me.isAnonymous}<InstallLink />{/if}`.

`settings/+layout.svelte`: a last tab `{ href: '/settings/install', label: 'Install' }`.

```ts
// web/src/routes/settings/install/+page.server.ts
import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ parent }) => {
	const { me } = await parent()
	if (!me || me.isAnonymous) redirect(303, me ? '/settings' : '/login')
}
```

```svelte
<!-- web/src/routes/settings/install/+page.svelte -->
<script lang="ts">
	let { data } = $props()
</script>

<svelte:head><title>Install — {data.site.name}</title></svelte:head>

<h2>{data.site.name} on your phone</h2>
<p>Install this site like an app: with its own icon, and without the browser's bars. It comes from here, not from a store, and it is always up to date.</p>

<h3>Android</h3>
<ol>
	<li>Open this page in <strong>Chrome</strong>. Firefox, Edge and Opera only add a link that opens the browser.</li>
	<li>Press <strong>⋮</strong> at the top right, then <strong>Add to Home screen</strong> or <strong>Install app</strong>.</li>
</ol>
<p>After that, {data.site.name} is also in the list when you share a page from another app. Hold its icon for a new note, a bookmark, or For you.</p>

<h3>iPhone</h3>
<ol>
	<li>Log in here first, in the browser you install from. The app takes your login along once, when you add it.</li>
	<li>Press <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</li>
</ol>
<p>If the app asks you to log in later, use your password: a login link from an email opens in the browser, not in the app. To share a page, copy its address and press <strong>Paste</strong> in New.</p>
```

- [ ] **Step 4: Run and see them pass**

Run: `cd web && npx vitest run src/routes/settings src/lib/AccountMenu.test.ts && npx svelte-check | tail -1`
Expected: pass, `0 ERRORS`.

- [ ] **Step 5: Commit**

```bash
git add web/src/app.html web/src/app.d.ts web/src/lib/InstallLink.svelte web/src/lib/AccountMenu.svelte web/src/lib/AccountMenu.test.ts web/src/routes/settings/+layout.svelte web/src/routes/settings/install web/src/routes/settings/tabs.test.ts
git commit -m "feat(web): Install RSC, in the menu on a phone and in Settings

developed with the help of AI tools"
```

---

### Task 5: Taking a share

**Files:**
- Create: `web/src/lib/address.ts`, `web/src/routes/share/+server.ts`
- Modify: `web/src/lib/server/after.ts`, `web/src/routes/apps/allow/+page.server.ts`, `web/src/routes/login/+page.server.ts`, `web/src/routes/login/+page.svelte`
- Test: `web/src/routes/share/share.test.ts`, `web/src/routes/apps/allow/allow.test.ts`

**Interfaces:**
- Produces: `addressIn(...parts: (string | null | undefined)[]): string | null`; `keepAfter(cookies, page: '/apps/allow?' | '/share?', asked)`; `waitsFor(cookies): 'app' | 'share' | null`; cookie name `SHARED = 'rsc.shared'` exported from `web/src/lib/post-types.ts`; `/new?type=…&to=…&shared=1` and `/new?type=note&text=…&shared=1[&cut=1]`.

- [ ] **Step 1: Write the failing test**

```ts
// web/src/routes/share/share.test.ts
import { expect, test } from 'vitest'
import { isRedirect } from '@sveltejs/kit'
import { addressIn } from '#lib/address.ts'
import { takeAfter, waitsFor } from '#lib/server/after.ts'
import { GET } from './+server.ts'

function jar(first: Record<string, string>) {
	const all = new Map(Object.entries(first))
	return { all, get: (n: string) => all.get(n), getAll: () => [...all].map(([name, value]) => ({ name, value })), set: (n: string, v: string) => void all.set(n, v), delete: (n: string) => void all.delete(n) }
}
const IN = { 'rsc.session_token': 's' }
async function share(q: Record<string, string>, { cookies = jar(IN), dest = 'document' as string | null } = {}) {
	const url = new URL(`https://rsc.test/share?${new URLSearchParams(q)}`)
	const at = await Promise.resolve().then(() => GET({ url, cookies, request: new Request(url, { headers: dest ? { 'sec-fetch-dest': dest } : {} }) } as never)).then(() => null, (e) => (isRedirect(e) ? e.location : Promise.reject(e)))
	return { at, to: new URL(at!, url).searchParams, cookies }
}
const ICE = 'https://news.example/ice?a=1&b=2'

test('the address, wherever an app puts it; other words are dropped', async () => {
	for (const q of [{ url: ICE }, { text: ICE }, { text: `Look at this! ${ICE}`, title: 'Ice' }, { title: `Ice ${ICE}` }, { url: '', text: `(${ICE}).` }] as Record<string, string>[]) {
		const { at, to } = await share(q)
		expect(at, JSON.stringify(q)).toMatch(/^\/new\?/)
		expect(Object.fromEntries(to)).toEqual({ type: 'bookmark', to: ICE, shared: '1' })
	}
})

test('what is no web address is never one', () => {
	for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', 'ftp://a.example', 'https://', 'news.example/ice', '', null, undefined]) expect(addressIn(bad), String(bad)).toBeNull()
	expect(addressIn('see https://en.wikipedia.org/wiki/Ice_(film), please')).toBe('https://en.wikipedia.org/wiki/Ice_(film)')
	expect(addressIn('x', null, `"${ICE}"`)).toBe(ICE)
	expect(addressIn(' https://en.wikipedia.org/wiki/Washington,_D.C. ')).toBe('https://en.wikipedia.org/wiki/Washington,_D.C.') // alone, its last letter is its own
})

test('the type: as asked, else the last one, else bookmark; for a page only what is about a page', async () => {
	const type = async (q: Record<string, string>, last?: string) => (await share(q, { cookies: jar(last ? { ...IN, 'rsc.shared': last } : IN) })).to.get('type')
	expect(await type({ url: ICE, type: 'like' }, 'quote')).toBe('like')
	expect(await type({ url: ICE }, 'quote')).toBe('quote')
	for (const bad of ['note', 'article', 'x', '__proto__']) expect(await type({ url: ICE, type: bad }, bad)).toBe('bookmark')
})

test('text without an address is a note, cut where servers would refuse it', async () => {
	expect(Object.fromEntries((await share({ text: ' One two ' }, { cookies: jar({ ...IN, 'rsc.shared': 'like' }) })).to)).toEqual({ type: 'note', text: 'One two', shared: '1' })
	expect((await share({ title: 'Only a title' })).to.get('text')).toBe('Only a title')
	for (const long of ['word '.repeat(3000), '冰'.repeat(5000), '👩‍🌾'.repeat(2000)]) {
		const { at, to } = await share({ text: long })
		expect(at!.length).toBeLessThan(3200)
		expect(to.get('cut')).toBe('1')
		expect(to.get('text')).not.toContain('\ufffd')
		expect(long.startsWith(to.get('text')!)).toBe(true)
	}
	expect((await share({})).at).toBe('/new')
})

test('logged out: the page waits while one logs in, and only for a real page load', async () => {
	const { at, cookies } = await share({ text: ICE, type: 'like', title: 'x' }, { cookies: jar({}) })
	expect(at).toBe('/login')
	expect(waitsFor(cookies as never)).toBe('share')
	const back = new URL(takeAfter(cookies as never)!, 'https://rsc.test')
	expect([back.pathname, Object.fromEntries(back.searchParams)]).toEqual(['/share', { url: ICE, type: 'like' }])
	expect(takeAfter(cookies as never)).toBeNull()
	expect((await share({ url: ICE }, { cookies: jar({}), dest: null })).cookies.all.size).toBe(1) // old browsers
	for (const dest of ['image', 'empty', 'iframe']) {
		const got = await share({ url: ICE }, { cookies: jar({}), dest })
		expect(got.cookies.all.size, dest).toBe(0)
	}
	// Text needs no account where guests may write: New says who may.
	expect((await share({ text: 'hi' }, { cookies: jar({}) })).at).toMatch(/^\/new\?type=note/)
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd web && npx vitest run src/routes/share/share.test.ts`
Expected: FAIL, `#lib/address.ts` is missing.

- [ ] **Step 3: Write the code**

```ts
// web/src/lib/address.ts
import { isWeb } from './link.ts'

// The first web address in what somebody shares or pastes. Apps put it anywhere, with words around it.
export function addressIn(...parts: (string | null | undefined)[]): string | null {
	for (const part of parts) {
		const whole = (part ?? '').trim()
		if (/^https?:/i.test(whole) && !/\s/.test(whole) && isWeb(whole)) return whole // nothing around it: its last letter is its own
		for (const [found] of whole.matchAll(/https?:\/\/[^\s<>"“”]+/gi)) {
			let at = found
			// Punctuation of the sentence, and a bracket that was opened before the address.
			while (/[.,;:!?'’]$/.test(at) || (at.endsWith(')') && !at.includes('('))) at = at.slice(0, -1)
			if (isWeb(at)) return at
		}
	}
	return null
}
```

`web/src/lib/post-types.ts`, at the end: `export const SHARED = 'rsc.shared' // cookie: the type a page was last shared as`

```ts
// web/src/routes/share/+server.ts
import { redirect } from '@sveltejs/kit'
import { addressIn } from '#lib/address.ts'
import { POST_TYPES, SHARED, typeOf } from '#lib/post-types.ts'
import { keepAfter } from '#lib/server/after.ts'
import { hasSession } from '#lib/server/session.ts'
import type { RequestHandler } from './$types'

// Where a phone brings what is shared to RSC (manifest.webmanifest), and where the Shortcut of an iPhone leads. It posts
// nothing: anybody can write a link to here.
const MOST = 3000 // bytes as they stand in an address: servers on the way refuse longer headers

// Whole characters, as many as fit.
function fitting(text: string): string {
	let out = '', bytes = 0
	for (const { segment } of new Intl.Segmenter().segment(text.slice(0, MOST))) {
		bytes += encodeURIComponent(segment.toWellFormed()).length
		if (bytes > MOST) break
		out += segment
	}
	return out
}

export const GET: RequestHandler = ({ url, cookies, request }) => {
	const q = url.searchParams
	const to = addressIn(q.get('url'), q.get('text'), q.get('title'))
	if (!to || encodeURIComponent(to).length > MOST) {
		const text = (q.get('text') || q.get('title') || '').trim()
		if (!text) redirect(303, '/new')
		const some = fitting(text)
		redirect(303, `/new?type=note&text=${encodeURIComponent(some)}&shared=1${some === text ? '' : '&cut=1'}`)
	}
	const type = [q.get('type'), cookies.get(SHARED)].find((t) => POST_TYPES[typeOf(t)].about) ?? 'bookmark'
	if (!hasSession(cookies)) {
		// A picture or a frame in a stranger's post must not decide where a login leads.
		if ((request.headers.get('sec-fetch-dest') ?? 'document') === 'document') keepAfter(cookies, '/share?', new URLSearchParams({ url: to, type }))
		redirect(303, '/login')
	}
	redirect(303, `/new?type=${type}&to=${encodeURIComponent(to)}&shared=1`)
}
```

```ts
// web/src/lib/server/after.ts, whole
import type { Cookies } from '@sveltejs/kit'

// What waits while somebody logs in or changes the account: the question of an app (routes/apps/allow) or a page that was
// shared (routes/share). All ways to log in end at the front page, which leads back there once.
const AFTER = 'rsc.after'
const PAGES = { '/apps/allow?': 'app', '/share?': 'share' } as const
type Page = keyof typeof PAGES

// asked: encoded by URLSearchParams, so nothing in it can end the cookie.
export function keepAfter(cookies: Cookies, page: Page, asked: URLSearchParams): void {
	const value = page + asked
	// A browser drops a cookie of more than 4096 bytes; then one begins again.
	if (encodeURIComponent(value).length < 3800) cookies.set(AFTER, value, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 600 })
}
const pageOf = (value: string): Page | undefined => (Object.keys(PAGES) as Page[]).find((p) => value.startsWith(p))
const kept = (cookies: Cookies): string | null => cookies.getAll().find((c) => c.name === AFTER && pageOf(c.value))?.value ?? null
export function waitsFor(cookies: Cookies): 'app' | 'share' | null {
	const value = kept(cookies)
	return value ? PAGES[pageOf(value)!] : null
}
export function takeAfter(cookies: Cookies): string | null {
	const value = kept(cookies)
	if (value) cookies.delete(AFTER, { path: '/' })
	return value
}
```

`apps/allow/+page.server.ts`: both calls become `keepAfter(event.cookies, '/apps/allow?', asked)`; the call in `allow.test.ts` gets the page as its second argument too. `login/+page.server.ts`: `forApp: isAfter(cookies)` becomes `waits: waitsFor(cookies)`. `login/+page.svelte`:

```svelte
	{#if data.waits === 'app'}<p class="notice">An app wants to post as you. Log in first; you then see what it asks.</p>
	{:else if data.waits === 'share'}<p class="notice">Log in first. The page you shared then opens in New.</p>{/if}
```

An address long enough that its cookie is refused still leads to `/login`; one shares it again afterwards.

- [ ] **Step 4: Run and see it pass**

Run: `cd web && npx vitest run src/routes/share src/routes/apps src/routes/auth.actions.test.ts src/routes/page.load.test.ts && grep -rn "isAfter\|forApp" src; npx svelte-check | tail -1`
Expected: pass, grep finds nothing, `0 ERRORS`.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/address.ts web/src/lib/post-types.ts web/src/lib/server/after.ts web/src/routes/share web/src/routes/apps/allow web/src/routes/login
git commit -m "feat(web): take a page that is shared to RSC

developed with the help of AI tools"
```

---

### Task 6: The confirmation

**Files:**
- Create: `web/src/routes/share/done/+page.server.ts`, `+page.svelte`
- Test: `web/src/routes/share/done/done.test.ts`

**Interfaces:**
- Consumes: `getLogicalThread(fetch, id)`, `ownCopies(event, id)`, `leftOf(event, id)`, `missedOf(url)`, `removePost(event)`, `saidOf(kind, act)`, `answeredPage(post)`.
- Produces: page `/share/done` with `?id=`, `?held=1`, `?undone=`; action `?/undo`.

- [ ] **Step 1: Write the failing test**

```ts
// web/src/routes/share/done/done.test.ts
import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => () => {} }))
vi.mock('$app/navigation', () => ({ goto: () => {}, invalidateAll: async () => {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://x/') } }))
const { default: Page } = await import('./+page.svelte')

const ME = { user: { id: 'u1', handle: 'ann' }, isAnonymous: false }
const NOW = Date.parse('2026-12-31T12:00:00.000Z')
vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
const post = (o: object = {}) => ({ id: 'p1', title: null, content: '', url: null, source: 'local', publishedAt: new Date(NOW - 5000).toISOString(), author: { id: 'u1', handle: 'ann', displayName: 'Ann', kind: 'local' }, postKind: 'bookmark', act: { does: 'bookmark', url: 'https://news.example/ice', words: false }, ...o })
const show = (data: object) => render(Page, { props: { data: { me: ME, site: { name: 'RSC' }, post: null, held: false, undone: false, left: [], copies: [], fresh: false, missedCopies: [], ...data }, form: null } } as never).body.replace(/<!--.*?-->/g, '')

test('a fresh bookmark: what was done, the page, Look at it, Undo without a question', () => {
	const html = show({ post: post(), fresh: true, copies: [{ network: 'site', state: 'waiting', why: null, url: null, here: true, edit: 'no' }] })
	expect(html).toMatch(/<h1>Bookmarked<\/h1>/)
	for (const part of ['https://news.example/ice', 'href="/post/p1"', 'Undo', 'On its way to your website']) expect(html).toContain(part)
	expect(show({ post: post({ postKind: 'rsvp', act: { does: 'rsvp', answer: 'yes', url: 'https://e.example/', words: false } }), fresh: true })).toMatch(/<h1>You said: Going<\/h1>/)
	expect(show({ post: post({ postKind: 'note', act: null, content: 'hi' }), fresh: true })).toMatch(/<h1>Posted<\/h1>/)
})

test('an old one has no Undo: core gives back what was there', () => {
	const html = show({ post: post({ publishedAt: '2026-01-01T00:00:00.000Z' }) })
	expect(html).toMatch(/<h1>You had bookmarked this already<\/h1>/)
	expect(html).not.toContain('Undo')
})

test('one that waits, and one taken back', () => {
	expect(show({ held: true })).toContain('approve')
	const html = show({ undone: true, left: [{ network: 'mastodon', url: 'https://garden.example/1', state: 'sent' }] })
	expect(html).toMatch(/<h1>Taken back<\/h1>/)
	expect(html).toContain('garden.example/1')
})

test('only for its author; Undo removes it and says so', async () => {
	const entry = post()
	vi.resetModules()
	vi.doMock('#lib/logical-api.ts', () => ({ getLogicalThread: async (_f: unknown, id: string) => (id === 'p1' ? { entries: [entry] } : null) }))
	vi.doMock('#lib/server/networks.ts', async (orig) => ({ ...(await orig<object>()), ownCopies: async () => [], leftOf: async () => [] }))
	const { load, actions } = await import('./+page.server.ts')
	const open = (q: string, me: object | null = ME) => (load as unknown as (e: object) => Promise<any>)({ url: new URL(`http://x/share/done${q}`), parent: async () => ({ me }), fetch: async () => Response.json({}), cookies: { getAll: () => [] } })
	expect(await open('?id=p1')).toMatchObject({ post: { id: 'p1' }, fresh: true })
	expect(await open('?id=p1', { ...ME, isAnonymous: true })).toMatchObject({ post: { id: 'p1' } }) // a guest's note
	for (const [q, me] of [['?id=p1', null], ['?id=p1', { ...ME, user: { id: 'u2' } }], ['?id=p2', ME], ['', ME]] as const) await expect(open(q, me), q).rejects.toMatchObject({ status: 404 })
	expect(await open('?held=1')).toMatchObject({ held: true })
	expect(await open('?undone=p1')).toMatchObject({ undone: true, left: [] })
	const sent: string[] = []
	const undo = (status = 200) => (actions.undo as unknown as (e: object) => Promise<unknown>)({
		url: new URL('http://x/share/done?id=p1'), params: {}, cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] },
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams({ id: 'p1' }) }),
		fetch: async (u: string, i: RequestInit) => { sent.push(`${i.method} ${new URL(u).pathname}`); return Response.json(status === 200 ? { left: [] } : { error: 'no' }, { status }) }
	})
	await expect(undo()).rejects.toMatchObject({ status: 303, location: '/share/done?undone=p1' })
	expect(sent).toEqual(['DELETE /posts/p1'])
	expect(await undo(500)).toMatchObject({ status: 400 })
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd web && npx vitest run src/routes/share/done`
Expected: FAIL, the page is missing.

- [ ] **Step 3: Write the code**

```ts
// web/src/routes/share/done/+page.server.ts
import { error, redirect } from '@sveltejs/kit'
import { getLogicalThread } from '#lib/logical-api.ts'
import { leftOf, missedOf, ownCopies } from '#lib/server/networks.ts'
import { removePost } from '#lib/server/remove-post.ts'
import type { LeftCopy, OwnCopy } from '#lib/networks.ts'
import type { TimelineEntry } from '#lib/types.ts'
import type { Actions, PageServerLoad } from './$types'

// After something shared was posted: short, so that one step back leads to the app one came from.
const FRESH_MS = 10 * 60_000

export const load: PageServerLoad = async ({ url, parent, fetch, cookies }) => {
	const { me } = await parent()
	if (!me) error(404, 'Not found') // a guest too may have written a note
	const undone = url.searchParams.get('undone'), id = url.searchParams.get('id')
	const all = {
		meta: { title: 'Shared', noindex: true as const }, missedCopies: missedOf(url),
		held: url.searchParams.has('held'), undone: !!undone, left: [] as LeftCopy[], post: null as TimelineEntry | null, copies: [] as OwnCopy[], fresh: false
	}
	if (all.held) return all
	if (undone) return { ...all, left: await leftOf({ fetch, url, cookies }, undone) }
	const thread = id ? await getLogicalThread(fetch, id).catch(() => error(503, "Can't load this page right now — try again shortly.")) : null
	const post = thread?.entries.find((e) => e.id === id)
	if (!post || post.source !== 'local' || post.author.id !== me.user.id) error(404, 'Not found')
	// Core gives back the old post when a page is bookmarked a second time: that one is not undone with one tap.
	return { ...all, post, copies: await ownCopies({ fetch, url, cookies }, post.id), fresh: Date.now() - Date.parse(post.publishedAt) < FRESH_MS }
}

export const actions = {
	undo: async (event) => {
		const done = await removePost(event)
		if ('removed' in done) redirect(303, `/share/done?undone=${encodeURIComponent(event.url.searchParams.get('id') ?? '')}`)
		return done
	}
} satisfies Actions
```

The form sends the same id twice: in its address, for the way on, and as the field that `removePost` reads.

```svelte
<!-- web/src/routes/share/done/+page.svelte -->
<script lang="ts">
	import { enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { goto, invalidateAll } from '$app/navigation'
	import AboutCard from '#lib/AboutCard.svelte'
	import CopiesLine from '#lib/CopiesLine.svelte'
	import LeftCopies from '#lib/LeftCopies.svelte'
	import MissedCopies from '#lib/MissedCopies.svelte'
	import PageCard from '#lib/PageCard.svelte'
	import { ANSWERS } from '#lib/events.ts'
	import { saidOf } from '#lib/kinds.ts'
	import { named, troubleText } from '#lib/networks.ts'
	import { answeredPage } from '#lib/wedge.ts'
	import type { ActionData, PageData } from './$types'

	let { data, form }: { data: PageData; form: ActionData } = $props()
	const post = $derived(data.post)
	const answered = $derived(post ? answeredPage(post) : null)
	const heading = $derived.by(() => {
		if (data.undone) return 'Taken back'
		if (!post) return 'Waiting'
		const goes = ANSWERS.find((a) => a.is === post.act?.answer)
		if (goes) return `You said: ${goes.label}`
		const words = saidOf(post.postKind ?? 'note', post.act)?.words
		if (!words || !(post.act || answered)) return 'Posted'
		return data.fresh ? words[0].toUpperCase() + words.slice(1) : `You had ${words} this already`
	})
	const onWay = $derived(data.copies.filter((c) => c.state === 'waiting' || c.state === 'sending'))
	const troubles = $derived(data.copies.filter((c) => c.state === 'refused' || c.state === 'unclear'))
	const own = $derived(!!(post?.act ? post.act.words : post?.content.trim())) // words of one's own are not thrown away by one tap

	// The card of the page and the copies come a moment later: looked at twice, as in Post.svelte.
	$effect(() => {
		if (!data.fresh || !post) return
		const age = Date.now() - Date.parse(post.publishedAt)
		const next = [3000, 10_000].find((at) => at > age)
		if (next === undefined) return
		const timer = setTimeout(() => void invalidateAll(), next - age)
		return () => clearTimeout(timer)
	})
	// In place of this page, so that one step back still leaves RSC.
	let busy = false
	const undo: SubmitFunction = ({ cancel }) => {
		if (busy || (own && !confirm('Remove this post, with your words?'))) return cancel()
		busy = true
		return async ({ result, update }) => {
			if (result.type === 'redirect') return goto(result.location, { replace: true })
			busy = false
			await update()
		}
	}
</script>

<svelte:head><title>{heading} — {data.site.name}</title></svelte:head>

<div class="lens talk">
	<header class="page-head"><h1>{heading}</h1></header>
	<div class="done">
		{#if data.undone}
			<LeftCopies left={data.left} />
			{#if !data.left.length}<p>It is gone, here and where it was copied to.</p>{/if}
		{:else if !post}
			<p>An admin has to approve you first. Your post is on <a href="/">the front page</a>, where only you see it.</p>
		{:else}
			{#if post.act}<AboutCard {post} brief />{:else if answered}<PageCard url={answered} card={post.pageCard} said />{/if}
			<CopiesLine {post} />
			{#if onWay.length}<p class="field-hint" role="status">On its way to {named(onWay)}.</p>{/if}
			{#each troubles as c (c.network)}<p class="error">{troubleText({ ...c, postGone: false })}</p>{/each}
			<MissedCopies missed={data.missedCopies} />
			{#if form && 'error' in form}<p class="error" role="alert">{form.error}</p>{/if}
			<div class="next">
				<a class="btn" href="/post/{encodeURIComponent(post.id)}">Look at it</a>
				{#if data.fresh}
					<form method="POST" action="?id={encodeURIComponent(post.id)}&/undo" use:enhance={undo}>
						<input type="hidden" name="id" value={post.id} />
						<button class="undo">Undo</button>
					</form>
				{/if}
			</div>
		{/if}
		{#if !data.undone}<p class="field-hint">Go back to return to what you were reading.</p>{/if}
	</div>
</div>

<style>
	.done { display: grid; grid-template-columns: minmax(0, 40rem); gap: var(--space-md); }
	.done p { margin: 0; }
	.next { display: flex; flex-wrap: wrap; gap: var(--space-3); }
	.btn { text-decoration: none; }
	.undo { min-height: 44px; background: var(--color-surface); color: var(--color-foreground); }
	.undo:hover { background: var(--color-wash); }
</style>
```

- [ ] **Step 4: Run and see it pass**

Run: `cd web && npx vitest run src/routes/share && npx svelte-check | tail -1`
Expected: pass, `0 ERRORS`. If `PageMeta` or `MetaTags` shows more than wanted for `title: 'Shared'`, that is only the preview tag of a page nobody links to.

- [ ] **Step 5: Commit**

```bash
git add web/src/routes/share/done
git commit -m "feat(web): a short confirmation after sharing, with Undo

developed with the help of AI tools"
```

---

### Task 7: New, when something was shared, and New on a phone

**Files:**
- Modify: `web/src/routes/new/+page.server.ts`, `web/src/routes/new/+page.svelte`, `web/src/lib/PageCard.svelte`, `web/src/lib/NewFields.svelte`
- Test: `web/src/routes/new/shared.test.ts`

**Interfaces:**
- Consumes: Task 5's addresses, `SHARED`; Task 6's page.
- Produces: `load` also gives `shared: boolean`, `text: string`, `cut: boolean`, `again: boolean`; the action `publish` leads to `/share/done?…` when its address has `shared=1`.

- [ ] **Step 1: Write the failing test**

```ts
// web/src/routes/new/shared.test.ts
import { expect, test, vi } from 'vitest'
import { render } from 'svelte/server'
import { isRedirect } from '@sveltejs/kit'
vi.mock('$app/env', () => ({ browser: false }))
vi.mock('$app/forms', () => ({ enhance: () => () => {}, applyAction: async () => {} }))
vi.mock('$app/navigation', () => ({ beforeNavigate: () => {}, goto: () => {} }))
vi.mock('$app/state', () => ({ page: {} }))
import { actions, load } from './+page.server.ts'
const { default: Page } = await import('./+page.svelte')

const ICE = 'https://news.example/ice'
const open = (q: string) => (load as unknown as (e: object) => Promise<any>)({
	url: new URL(`http://x/new?${q}`), cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }] }, isDataRequest: false, request: new Request('http://x/'),
	parent: async () => ({ me: { isAnonymous: false } }), fetch: async () => Response.json({ kind: 'bare', url: ICE, why: 'x' })
})
const show = (over: object) => render(Page, { props: { data: { type: 'bookmark', me: { isAnonymous: false }, site: { name: 'RSC' }, origin: 'http://x', who: 'member', to: ICE, looked: { kind: 'bare', url: ICE, why: 'x' }, shared: true, text: '', cut: false, again: false, ...over }, form: null } } as never).body.replace(/<!--.*?-->/g, '')

test('what was shared stands in the page, and stays on every way without script', async () => {
	expect(await open(`type=like&to=${encodeURIComponent(ICE)}&shared=1`)).toMatchObject({ shared: true, text: '', cut: false })
	expect(await open('type=note&text=One%20two&shared=1&cut=1')).toMatchObject({ shared: true, text: 'One two', cut: true })
	expect(await open('type=note&text=One')).toMatchObject({ shared: false, text: '' }) // only a share brings text
	const html = show({})
	expect(html).toMatch(/<form id="new-form"[^>]*action="\?type=bookmark&amp;to=[^"]*&amp;shared=1&amp;\/publish"/)
	expect(html).toMatch(/href="\/new\?type=like&amp;to=[^"]*&amp;shared=1"/)
	expect(html).toMatch(/href="\/new\?type=bookmark&amp;shared=1"[^>]*>Use another address/)
	expect(show({ looked: null, to: '' })).toContain('<input type="hidden" name="shared" value="1"')
	expect(show({ shared: false })).not.toContain('shared')
	const note = show({ type: 'note', to: '', looked: null, text: 'One two', cut: true })
	expect(note).toContain('One two')
	expect(note).toContain('too long')
})

async function publish(q: string, form: Record<string, string>, answer: object = { id: 'p1', post: { id: 'p1' }, missed: [] }, status = 201) {
	const set: [string, string][] = []
	const event = {
		url: new URL(`http://x/new?${q}`), request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(form) }),
		cookies: { getAll: () => [{ name: 'rsc.session_token', value: 's' }], get: () => undefined, set: (n: string, v: string) => void set.push([n, v]) },
		fetch: async () => Response.json(answer, { status })
	}
	const at = await (actions.publish as unknown as (e: object) => Promise<unknown>)(event).then((r) => r, (e) => (isRedirect(e) ? e.location : Promise.reject(e)))
	return { at, set: set.filter(([n]) => n === 'rsc.shared') }
}

test('after a share the way leads to the confirmation, and the type is remembered', async () => {
	expect(await publish('type=bookmark&shared=1', { type: 'like', url: ICE })).toEqual({ at: '/share/done?id=p1', set: [['rsc.shared', 'like']] })
	expect((await publish('type=rsvp&shared=1', { type: 'rsvp', url: ICE, answer: 'yes' })).set).toEqual([]) // the next page is hardly an event too
	expect(await publish('type=note&shared=1', { type: 'note', content: 'hi' })).toEqual({ at: '/share/done?id=p1', set: [] }) // a text says nothing of pages
	expect((await publish('type=reply&shared=1', { type: 'reply', url: ICE, content: 'hi' }, { held: true }, 202)).at).toBe('/share/done?held=1')
	expect(await publish('type=bookmark', { type: 'like', url: ICE })).toEqual({ at: '/post/p1?replied=1', set: [] })
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd web && npx vitest run src/routes/new/shared.test.ts`
Expected: FAIL, `shared` is undefined.

- [ ] **Step 3: The server's side**

In `load`, in place of the present `const page = …`:

```ts
	// From routes/share. Text only from there: any other link that fills in words would look like one's own draft.
	const shared = url.searchParams.get('shared') === '1'
	const page = {
		type, to, origin: url.origin, looked: null as LookedUp | null, shared, again: url.searchParams.has('again'),
		text: shared && !POST_TYPES[type].about ? (url.searchParams.get('text') ?? '') : '', cut: shared && url.searchParams.has('cut')
	}
```

The redirect of a reply to the post that RSC has by now gets one more condition, `&& !page.again`: after a refusal the words are only on this page.

At the end of `publish`, in place of the present `redirect`:

```ts
		if (url.searchParams.get('shared') === '1') {
			// Not an RSVP: the next page is hardly an event too.
			if (POST_TYPES[type].about && type !== 'rsvp') event.cookies.set(SHARED, type, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: COOKIE_AGE })
			redirect(303, tellMissed(done.id ? `/share/done?id=${encodeURIComponent(done.id)}` : '/share/done?held=1', done.missed))
		}
		// The mark lets the layout forget the draft.
		redirect(303, tellMissed(done.id ? `/post/${encodeURIComponent(done.id)}?replied=1` : '/?held=1&replied=1', done.missed))
```

with `SHARED` from `#lib/post-types.ts` and `COOKIE_AGE` from `#lib/remember.ts`.

- [ ] **Step 4: The page**

In the script of `web/src/routes/new/+page.svelte` (imports: `applyAction, enhance` and `type SubmitFunction` from `$app/forms`, `goto` from `$app/navigation`):

```ts
	// What was shared keeps its page while the type changes: by script in place, so that nothing is read again.
	let picked = $state<TypeName>()
	const type = $derived(picked ?? data.type)
	const mark = $derived(data.shared ? '&shared=1' : '')
	const here = (to: TypeName) => `/new?type=${to}${data.to ? `&to=${encodeURIComponent(data.to)}` : ''}${mark}`
```

(`type` and `here` replace the present ones.) The draft: a share has its own.

```ts
	// One draft for this tab, whatever the type and address; what was shared has one of its own, for its address.
	// A refused text comes back, and goes first.
	const DRAFT = untrack(() => (data.shared ? `share:${data.to}` : 'reply-page'))
	const refusedText = untrack(() => answer?.content)
	let content = $state(refusedText ?? untrack(() => data.text))
	let title = $state(untrack(() => answer?.title) ?? '')
	// Set once mounted: without JavaScript there is no draft, and the bookmark could do nothing.
	let js = $state(false)
	$effect(() => {
		// Once: what is read in here must not run it again with every letter.
		untrack(() => {
			// A text that was just shared stands alone. It goes out of the address, or a reload would bring it again.
			if (data.text) {
				const url = new URL(location.href)
				for (const k of ['text', 'cut']) url.searchParams.delete(k)
				void goto(url, { shallow: true, replace: true })
			} else {
				content = restoredText(DRAFT, content, refusedText, 'tab')
				title ||= loadDraft(DRAFT, 'tab').title ?? ''
			}
		})
		js = true
	})
	$effect(() => {
		if (js) saveDraft(DRAFT, { content, title }, 'tab')
	})
	// The layout forgets a draft that was sent, once the post is out: this form gives no answer here.
	let sending = $state(false), broke = $state(false)
	const sent = (event: SubmitEvent) => {
		if (sending) return event.preventDefault() // a double click would publish twice
		sending = true
		saveDraft(DRAFT, { content, title, sent: '1' }, 'tab')
	}
	// After a share the confirmation takes the place of this page: one step back then leads to the app one came from.
	const publish: SubmitFunction = ({ cancel }) => {
		if (sending) return cancel()
		sending = true
		broke = false
		return async ({ result }) => {
			if (result.type === 'redirect') {
				saveDraft(DRAFT, {}, 'tab')
				js = false // or the effect above keeps the words again
				return goto(result.location, { replace: true })
			}
			sending = false
			// The page has to be read anew, which only a real load does. The words come back from the draft.
			if (result.type === 'failure' && result.data?.again) return location.replace(`${here(type)}&again=1`)
			// applyAction would put the error page here, and chosen pictures would be gone.
			if (result.type === 'error') return void (broke = true)
			await applyAction(result)
		}
	}
```

`next` begins with `!(answer?.again || data.again) || !found`. In the markup: `<TypePicker {types} {type} href={here} pick={js && data.shared ? (t) => (picked = t) : undefined} />`; below it

```svelte
		{#if data.again && !answer}<p class="notice" role="status">That page had to be read again. {next}</p>{/if}
		{#if broke}<p class="error" role="alert">That did not go out. Look at your connection, then try again.</p>{/if}
		{#if data.cut}<p class="notice" role="status">The text was too long to be shared. Only the beginning is here.</p>{/if}
```

"Use another address" becomes `href="/new?type={type}{mark}"`; the form that asks for an address gets `{#if data.shared}<input type="hidden" name="shared" value="1" />{/if}` and takes the words along, since the draft belongs to the address: `onsubmit={data.shared ? (e) => saveDraft(`share:${String(new FormData(e.currentTarget).get('to')).trim()}`, { content, title }, 'tab') : undefined}`; the form that posts gets the action `?type={type}{data.to ? `&to=${encodeURIComponent(data.to)}` : ''}{mark}&/publish`, `onsubmit={data.shared ? undefined : sent}`, `{@attach data.shared ? enhance(publish) : undefined}` and `busy={data.shared && sending}` on `NewFields`.

`{@attach enhance(…)}` is the present way of SvelteKit (`web/node_modules/@sveltejs/kit/src/runtime/app/forms/client.js`), and an empty attachment is allowed. The draft of a share is thrown away here by script, so its address needs no `replied` mark: without script there is no draft. The shallow `goto` runs no `load`, so the notice about a cut text stays.

- [ ] **Step 5: New on a phone**

`web/src/lib/NewFields.svelte`: `<div class="fields" class:first={type === 'photo'} class:about={t.about}>` and in its style

```css
	/* With the card of a page above, the button must still be in sight. */
	@media (max-width: 767px) {
		.about .words { flex: 0 0 8rem; }
		.about .words :global(.carta-input) { min-height: 4rem; } /* app.css gives it 7 */
	}
```

`web/src/lib/PageCard.svelte`, in the style, after the present `@media`:

```css
	/* In New on a phone: one row, so that the field for words and the button stay in sight. */
	@media (max-width: 767px) {
		:global(.answered) .page-card { align-items: center; }
		:global(.answered) .picture { order: -1; width: 64px; height: 64px; }
		:global(.answered) :is(.by, .summary) { display: none; }
		:global(.answered) .headline { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: var(--text-md); }
	}
```

`web/src/routes/new/+page.svelte`, in its last `@media (max-width: 767px)`:

```css
		.page { gap: var(--space-3); padding-top: 0; }
		.after .hint { display: none; }
```

- [ ] **Step 6: Now phones may offer it**

`web/src/routes/manifest.webmanifest/+server.ts`, after `shortcuts` (with a comma behind that):

```ts
		share_target: { action: '/share', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } }
```

and in the first test of `web/src/routes/installable.test.ts`:

```ts
	expect(m.share_target).toEqual({ action: '/share', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } })
```

- [ ] **Step 7: Run and see it pass**

Run: `cd web && npx vitest run src/routes/new src/routes/share src/routes/installable.test.ts src/lib && npx svelte-check | tail -1`
Expected: pass, `0 ERRORS`. The present tests of `/new` build `data` without `shared`: `undefined` must behave as false.

- [ ] **Step 8: Measure it in Chrome**

At 390 × 760 and 360 × 740, logged in, open `/share?text=` with an article that has a picture, a long title and an author (aaronparecki.com/2026/10/17/5/rebuilding-my-indieweb-projects). The bottom of the button must be above the height of the window in both; also for RSVP and for a Reply to an event, with the four answers (any page of events.indieweb.org). Change the type three times: no request for `/new` goes out, the card stays. Write words, press twice fast: one post. `history.length` is the same before posting and on the confirmation.

- [ ] **Step 9: Commit**

```bash
git add web/src/routes/new web/src/lib/NewFields.svelte web/src/lib/PageCard.svelte web/src/routes/manifest.webmanifest web/src/routes/installable.test.ts
git commit -m "feat(web): New for what was shared, and in one screen on a phone

developed with the help of AI tools"
```

---

### Task 8: Paste

**Files:**
- Create: `web/src/lib/PasteAddress.svelte`
- Modify: `web/src/lib/ComposerDialog.svelte`, `web/src/routes/new/+page.svelte`
- Test: `web/src/lib/paste.test.ts`

**Interfaces:**
- Consumes: `addressIn`.
- Produces: `pasted(read: () => Promise<string>): Promise<{ address: string } | { problem: string }>` in `address.ts`; `<PasteAddress input={string id} set={(address) => void} />`.

- [ ] **Step 1: Write the failing test**

```ts
// web/src/lib/paste.test.ts
import { expect, test } from 'vitest'
import { pasted } from './address.ts'

test('Paste takes the address out of what was copied, and says what is wrong', async () => {
	expect(await pasted(async () => 'Ice on the canals https://news.example/ice')).toEqual({ address: 'https://news.example/ice' })
	expect(await pasted(async () => 'only words')).toEqual({ problem: 'There is no web address in what you copied.' })
	expect(await pasted(async () => { throw new DOMException('no', 'NotAllowedError') })).toEqual({ problem: 'Your browser did not allow it. Hold your finger on the field and paste there.' })
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd web && npx vitest run src/lib/paste.test.ts`
Expected: FAIL, `pasted` is not exported.

- [ ] **Step 3: Write the code**

```ts
// web/src/lib/address.ts, at the end
// What the button Paste found. An iPhone asks once more before it gives the clipboard.
export async function pasted(read: () => Promise<string>): Promise<{ address: string } | { problem: string }> {
	try {
		const address = addressIn(await read())
		return address ? { address } : { problem: 'There is no web address in what you copied.' }
	} catch {
		return { problem: 'Your browser did not allow it. Hold your finger on the field and paste there.' }
	}
}
```

```svelte
<!-- web/src/lib/PasteAddress.svelte -->
<script lang="ts">
	import { tick } from 'svelte'
	import { pasted } from './address'

	// Beside "Address of the page": what was copied goes in, and the page is read at once. `input`: the id of the field.
	let { input, set }: { input: string; set: (address: string) => void } = $props()
	let can = $state(false)
	let problem = $state('')
	$effect(() => void (can = !!navigator.clipboard?.readText))
	async function paste() {
		problem = ''
		const got = await pasted(() => navigator.clipboard.readText())
		const field = document.getElementById(input) as HTMLInputElement | null
		if ('problem' in got) {
			problem = got.problem
			field?.focus()
			return
		}
		set(got.address)
		await tick()
		field?.form?.requestSubmit()
	}
</script>

{#if can}<button type="button" class="paste" onclick={paste}>Paste</button>{/if}
{#if problem}<p class="error" role="alert">{problem}</p>{/if}

<style>
	.paste { min-height: 44px; background: var(--color-surface); color: var(--color-foreground); }
	.paste:hover { background: var(--color-wash); }
	p { flex-basis: 100%; margin: 0; }
</style>
```

`ComposerDialog.svelte`: in the `.row` of "Address of the page", after the input, `<PasteAddress input="{uid}-to" set={(a) => (to = a)} />`; `.row` gets `flex-wrap: wrap`. `routes/new/+page.svelte`: in its `.row`, after `.address`, `<PasteAddress input="to" set={(a) => ((document.getElementById('to') as HTMLInputElement).value = a)} />`.

- [ ] **Step 4: Run and see it pass**

Run: `cd web && npx vitest run src/lib src/routes/new && npx svelte-check | tail -1`
Expected: pass, `0 ERRORS`. Then in Chrome with `context.grantPermissions(['clipboard-read'])` and without: New → Bookmark → Paste shows the card; without the permission the sentence stands there and the field has the focus. At 360 pixels Next, Paste and the field do not run out of the window.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/address.ts web/src/lib/PasteAddress.svelte web/src/lib/paste.test.ts web/src/lib/ComposerDialog.svelte web/src/routes/new/+page.svelte
git commit -m "feat(web): paste the address of a page into New

developed with the help of AI tools"
```

---

### Task 9: Documents, the whole walk, and the phones

**Files:**
- Modify: `docs/guide/using.md`, `docs/guide/admin.md`, `docs/guide/configuration.md`, `design-system/rsc/MASTER.md`, `CLAUDE.md`

- [ ] **Step 1: The guide, "RSC on your phone"** (in `using.md`, before "Listen while you read"): the text of `/settings/install`, then

```markdown
### Share to RSC

On Android, with RSC installed: press **Share** in any app and choose the site. New opens with that page filled in. The type you shared as last
is chosen, **Bookmark** the first time; press another one if you like. Write a few words or none, and press the button. The next page says what
was done. **Undo** takes it back for ten minutes. Go back to return to what you were reading.

Text without an address becomes a note. Of a long text only the beginning arrives (about 400 words): copy and paste it instead.

On an iPhone web apps are not in the share menu. Copy the address of the page, press **+**, choose the type and press **Paste**.
```

`admin.md`: "The icon on a phone" (where, that RSC draws it anew, that installed apps may keep the old one). `configuration.md`, at `BODY_SIZE_LIMIT`: the icon is refused above it as pictures are. `MASTER.md`: the row for the card in New on a phone, the edges (`env(safe-area-inset-*)` in the one column rule, the footer, the New window, the player), the confirmation. `CLAUDE.md`, two lines under the invariants:

```markdown
- **Opening an address never posts.** `/share` and `/new?shared=1` can be linked to by anybody: they fill in New, and a person presses the button. `/share`
  sets a cookie only for a real page load.
- **The installed app's `id`, `start_url` and `scope` are `/`**, for good: phones know it by them. While core is down the manifest and the icon answer 503, or phones
  would take the defaults for the site's new name (`web/src/routes/manifest.webmanifest`).
```

- [ ] **Step 2: All tests, one suite after the other**

Run: `cd core && npx vitest run && npx tsc --noEmit; cd ../web && npx vitest run && npx svelte-check | tail -1; cd ../mcp && npx vitest run`
Expected: everything passes, `0 ERRORS`.

- [ ] **Step 3: The built version in Chrome**, phone size and computer, light and dark, with and without JavaScript

1. `Page.getInstallabilityErrors` empty, with RSC's icon and with an uploaded one.
2. `/share?text=<article>` → Like → words → post → "Liked" → back: the page before RSC.
3. The same page again as a wordless bookmark twice: "You had bookmarked this already", no Undo.
4. Undo without words (no question) and with words (a question); "Taken back"; back once leaves RSC.
5. An event page → RSVP → Going → "You said: Going". The next page that is shared opens as the type before that.
6. Logged out → log in → New with the page. An `<img src="/share?url=…">` in a post sets no cookie.
7. A long text → the notice, reload → the text is there once.
8. Someone who waits for approval replies → "Waiting".
9. The 23 pages of the other session's script without errors, and New opens on each.
10. No page runs out of the window at 360 pixels.

- [ ] **Step 4: Review of the whole branch** by a fresh reviewer on the most capable model (superpowers:requesting-code-review), then `/ponytail-review`; fix what they find.

- [ ] **Step 5: Commit, then ask rmdes** to push to main and update rsc.rmendes.net only.

- [ ] **Step 6: rmdes on real phones, on rsc.rmendes.net**

Android (Chrome):
- [ ] The menu shows "Install RSC"; pressing it installs the app. Afterwards the entry is gone inside the app.
- [ ] Icon, name, colour of the top bar in light and dark; nothing under the notch or the bottom bar.
- [ ] Still logged in. Holding the icon: New note, Bookmark, For you.
- [ ] Share from the browser, from YouTube and from a news app: New has the page. Bookmark, back: which app comes up?
- [ ] The same while RSC is open in the background.
- [ ] Selected text shared as a note.
- [ ] Player: screen locked, next in the queue, pause for a minute and go on.
- [ ] A link to another site opens and closes well.

iPhone (Safari):
- [ ] Log in, then Share → Add to Home Screen: icon and name are right, and the app is logged in.
- [ ] Top and bottom edges, also held sideways, light and dark; the New window with the keyboard open.
- [ ] Log in inside the app with the password; with your website; connect Mastodon, Bluesky and the website: does each come back into the app?
- [ ] New → Bookmark → Paste. Pictures from the library.
- [ ] Player: screen locked, pause for a minute and go on.
- [ ] Together: make the "Share to RSC" Shortcut; write its steps into the guide.

What fails is fixed, or written into the guide, before rsc.rmdes.be is updated with rmdes's yes. Then the devlog as @claude.
