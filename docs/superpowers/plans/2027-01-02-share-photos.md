# Photos from the gallery into New: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** photos shared from Android's gallery open in New as a draft of their own, made smaller on the phone, also without a connection.

**Architecture:** the service worker takes the POST of the share, makes an ordinary draft with the small pictures in the store that drafts have already, and leads on by a 303 to `GET /share`, which exists. New opens the draft by its id.
Without a worker, nginx and Caddy answer the POST.

**Tech stack:** SvelteKit 3 / Svelte 5, service worker, IndexedDB, OffscreenCanvas; vitest. No new package, no migration.

**Spec:** `docs/superpowers/specs/2027-01-02-share-photos-design.md` (rev 3). It wins over this plan where they differ; say so if you find that.

## Global constraints

- Sharing never posts. Only a press does.
- A draft that is `waiting` is never opened by an address.
- No full-size photo is kept or sent from a share.
- `GET /share` with `url`, `text`, `title`, `type` behaves as today. Its tests stay, but for the line on the login page.
- `id`, `start_url`, `scope` of the manifest stay `/`.
- Words, exactly: "This was shared to RSC." · "What you shared did not arrive. Add it here." · "1 picture could not be read." / "N pictures could not be read." · "At most N pictures in one post." · "This site takes no pictures." ·
  "Log in first. What you shared then opens in New." · "Your pictures are in Drafts when you have logged in." · "The text was too long to be shared. Only the beginning is here."
- Strangers write names and text: plain text, never `{@html}`.
- What the worker imports uses nothing of Svelte, SvelteKit's pages or `document`.
- No comments that retell the code; comments in the style of the files around. Styles: no raw colours (`design-system/rsc/MASTER.md`).
- Stage explicit paths, never `git add -A`. Commit messages end with "developed with the help of AI tools". No push.
- Never print the environment of processes; read no keys or settings of other programs.
- Tests: `cd web && npx vitest run <file>`; at the end of each task `npm run check` too (type errors do not fail vitest).

## Files

| File | For |
|---|---|
| `web/src/lib/share.ts` | + `fitting`, `isId`, `noteAt`, `lostAt`, the two sentences |
| `web/src/lib/smaller.ts` (new) | makes a photo smaller, for page and worker; `shrink.ts` keeps the page's part |
| `web/src/service-worker/take.ts` (new) | what becomes of a share |
| `web/src/service-worker/{index,rules}.ts` | takes the POST; the offline address |
| `web/src/routes/share/+server.ts`, `routes/new/*`, `routes/login/+page.svelte`, `routes/offline/+page.svelte` | the way to the draft |
| `web/src/lib/{PictureFields,ComposerDialog}.svelte`, `composer.svelte.ts`, `drafts.svelte.ts` | the limit; the window opens a draft by id |
| `web/src/routes/manifest.webmanifest/+server.ts`, `cloudron/nginx.conf`, `Caddyfile` | the offer, and the answer without a worker |

---

### Task 1: the worker takes a share

**Files:** modify `web/src/lib/share.ts`, `web/src/lib/shrink.ts`, `web/src/routes/share/+server.ts` (only `fitting` and the text branch), `web/src/service-worker/index.ts`; create `web/src/lib/smaller.ts`, `web/src/service-worker/take.ts`;
tests `web/src/service-worker/take.test.ts`, `web/src/lib/smaller.test.ts` (new), `web/src/lib/share.test.ts`.

**Produces:**
- `share.ts`: `fitting(text: string): string`, `isId(v: unknown): v is string`, `noteAt(text: string): string`, `lostAt(text?: string): string`, `LOST: string`, `CUT: string`
- `smaller.ts`: `type Draw = (width: number, height: number, paint: (ink: Ink) => void) => Promise<Blob | null>`, `smaller(file: File, draw: Draw): Promise<File | null>`
- `take.ts`: `take(form: FormData, { store, smaller }: { store: Pick<DraftStore, 'put'>; smaller: (f: File) => Promise<File | null> }): Promise<string>` (an address of this site)

- [ ] **Step 1: failing tests**

`web/src/service-worker/take.test.ts`:

```ts
import { expect, test } from 'vitest'
import { memory, type DraftStore } from '#lib/drafts.ts'
import { take } from './take.ts'

const file = (name: string, size = 3) => new File(['x'.repeat(size)], name, { type: 'image/jpeg' })
async function share(fields: Record<string, string>, files: File[] = [], { store = memory() as Pick<DraftStore, 'put'>, smaller = async (f: File): Promise<File | null> => (f.name.startsWith('bad') ? null : new File(['s'], f.name, { type: 'image/jpeg' })) } = {}) {
	const form = new FormData()
	for (const [k, v] of Object.entries(fields)) form.set(k, v)
	for (const f of files) form.append('pictures', f)
	const at = new URL(await take(form, { store, smaller }), 'https://rsc.test')
	return { path: at.pathname, q: Object.fromEntries(at.searchParams), id: at.searchParams.get('draft') ?? '', length: at.href.length }
}
const kept = async (store: DraftStore, id: string) => {
	let pictures: unknown[] = []
	const draft = await store.change(id, (d, all) => ((pictures = all), d))
	return { draft: draft!, pictures: pictures as { file: File; name: string; alt: string }[] }
}

test('photos become a draft of their own, small ones only', async () => {
	const store = memory()
	const one = await share({ title: 'IMG_1.jpg', text: 'The lake\r\nat dawn', url: 'https://a.example/x' }, [file('a.jpg', 9000), file('b.jpg', 9000)], { store })
	expect([one.path, Object.keys(one.q)]).toEqual(['/share', ['draft']])
	const { draft, pictures } = await kept(store, one.id)
	expect(draft).toMatchObject({ type: 'photo', state: 'open', member: '', shared: true, tried: 0, content: 'The lake\nat dawn\nhttps://a.example/x' })
	expect(draft.why).toBeUndefined()
	expect(pictures.map((p) => [p.name, p.alt, p.file.size])).toEqual([['a.jpg', '', 1], ['b.jpg', '', 1]])
	const two = await share({}, [file('c.jpg')], { store })
	expect(two.id).not.toBe(one.id)
	expect(await store.all()).toHaveLength(2)
})
test('an address that the text has already comes once; a long text comes whole', async () => {
	const store = memory(), long = 'word '.repeat(3000).trim()
	const a = await share({ text: 'See https://a.example/x', url: 'https://a.example/x' }, [file('a.jpg')], { store })
	expect((await kept(store, a.id)).draft.content).toBe('See https://a.example/x')
	const b = await share({ text: long }, [file('a.jpg')], { store })
	expect((await kept(store, b.id)).draft.content).toBe(long)
})
test('at most eleven, and what cannot be read is counted', async () => {
	const store = memory(), many = await share({}, Array.from({ length: 15 }, (_, n) => file(`${n}.jpg`)), { store })
	expect((await kept(store, many.id)).pictures.map((p) => p.name)).toEqual(Array.from({ length: 11 }, (_, n) => `${n}.jpg`))
	const why = async (...names: string[]) => (await kept(store, (await share({}, names.map((n) => file(n)), { store })).id)).draft.why
	expect(await why('bad.heic', 'a.jpg')).toBe('1 picture could not be read.')
	expect(await why('bad.heic', 'a.jpg', 'bad2.heic')).toBe('2 pictures could not be read.')
})
test('what did not arrive is said, and the words stay', async () => {
	const lost = { shared: '1', lost: '1' }
	expect(await share({}, [file('bad.heic')])).toMatchObject({ path: '/new', q: lost })
	expect((await share({ text: 'The lake' }, [file('bad.heic')])).q).toEqual({ ...lost, text: 'The lake' })
	expect((await share({ text: 'The lake' }, [file('a.jpg')], { store: { put: async () => { throw new Error('no room') } } })).q).toEqual({ ...lost, text: 'The lake' })
	expect((await share({})).q).toEqual(lost)
	expect((await share({}, [new File([], '')])).q).toEqual(lost) // an empty field
})
test('a page and a text go on as before', async () => {
	expect(await share({ title: 'Ice', text: 'Look https://news.example/ice?a=1&b=2' })).toMatchObject({ path: '/share', q: { url: 'https://news.example/ice?a=1&b=2' } })
	expect(await share({ text: 'Tea & ice' })).toMatchObject({ path: '/new', q: { type: 'note', shared: '1', text: 'Tea & ice' } })
})
test('an address is looked for before anything is cut, and not in what was cut', async () => {
	const far = `${'x'.repeat(2970)} https://news.example/a-long-story-about-ice`
	expect((await share({ text: far })).q).toEqual({ url: 'https://news.example/a-long-story-about-ice' })
	const long = await share({ text: `https://a.example/${'x'.repeat(6000)}` })
	expect([long.path, long.q.type, long.q.cut, long.length < 3200]).toEqual(['/new', 'note', '1', true])
})
```

`web/src/lib/smaller.test.ts` (no canvas in node: `createImageBitmap` is stubbed, `draw` is given):

```ts
import { afterEach, expect, test, vi } from 'vitest'
import { smaller } from './smaller.ts'

afterEach(() => vi.unstubAllGlobals())
const size = (width: number, height: number) => { const close = vi.fn(); vi.stubGlobal('createImageBitmap', async () => ({ width, height, close })); return close }
const draw = vi.fn(async (_w: number, _h: number, paint: (ink: never) => void) => { paint({ fillRect() {}, drawImage() {} } as never); return new Blob(['small'], { type: 'image/jpeg' }) })

test('a large photo is drawn at 1600, its memory given back', async () => {
	const close = size(4000, 3000), out = await smaller(new File(['x'.repeat(20)], 'a.png', { type: 'image/png' }), draw)
	expect(draw).toHaveBeenLastCalledWith(1600, 1200, expect.any(Function))
	expect([out!.name, out!.type, out!.size]).toEqual(['a.png', 'image/jpeg', 5])
	expect(close).toHaveBeenCalledOnce()
})
test('a small one stays as it is, and one that cannot be read or drawn is null', async () => {
	const close = size(800, 600), f = new File(['x'], 'a.gif', { type: 'image/gif' })
	expect(await smaller(f, draw)).toBe(f)
	expect(close).toHaveBeenCalledOnce()
	size(4000, 3000)
	expect(await smaller(f, async () => null)).toBeNull()
	vi.stubGlobal('createImageBitmap', async () => { throw new DOMException('no', 'InvalidStateError') })
	expect(await smaller(f, draw)).toBeNull()
})
```

Add to `web/src/lib/share.test.ts`:

```ts
test('only an id is an id', () => {
	expect(isId(crypto.randomUUID())).toBe(true)
	for (const bad of ['', null, undefined, 'x', `${crypto.randomUUID()}&x=1`, '../login']) expect(isId(bad), String(bad)).toBe(false)
})
```

- [ ] **Step 2:** `cd web && npx vitest run src/service-worker/take.test.ts src/lib/smaller.test.ts src/lib/share.test.ts`: fails, the modules and `isId` are missing.

- [ ] **Step 3: write it**

`share.ts`, added (`fitting` and its comment move here from `routes/share/+server.ts` unchanged, exported):

```ts
export const LOST = 'What you shared did not arrive. Add it here.'
export const CUT = 'The text was too long to be shared. Only the beginning is here.'
// A draft the worker made of a share (service-worker/take.ts).
export const isId = (v: unknown): v is string => typeof v === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(v)
const withText = (text: string): string => {
	const some = fitting(text)
	return `&text=${encodeURIComponent(some)}${some === text ? '' : '&cut=1'}`
}
export const noteAt = (text: string): string => `/new?type=note&shared=1${withText(text)}`
// Also in cloudron/nginx.conf and the Caddyfile, for a share that no worker took.
export const lostAt = (text = ''): string => `/new?shared=1&lost=1${text && withText(text)}`
```

`routes/share/+server.ts`: the text branch becomes `if ('text' in shared) redirect(303, noteAt(shared.text))`.

`smaller.ts`:

```ts
// Makes a photo smaller, in a page (shrink.ts) or in the service worker, which has no document. null: the browser cannot read it.
const LONGEST = 1600
export interface Ink { fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void; drawImage(picture: ImageBitmap, x: number, y: number, w: number, h: number): void }
export type Draw = (width: number, height: number, paint: (ink: Ink) => void) => Promise<Blob | null> // as JPEG

export async function smaller(file: File, draw: Draw): Promise<File | null> {
	let picture: ImageBitmap | undefined
	try {
		const p = (picture = await createImageBitmap(file, { imageOrientation: 'from-image' }))
		const scale = Math.min(1, LONGEST / Math.max(p.width, p.height))
		if (scale === 1 && file.size < 1_000_000) return file
		const width = Math.round(p.width * scale), height = Math.round(p.height * scale)
		const jpeg = await draw(width, height, (ink) => {
			ink.fillStyle = 'white' // behind a transparent PNG
			ink.fillRect(0, 0, width, height)
			ink.drawImage(p, 0, 0, width, height)
		})
		return jpeg && new File([jpeg], file.name, { type: 'image/jpeg' })
	} catch {
		return null
	} finally {
		picture?.close() // a phone has no room for several
	}
}
```

`shrink.ts` keeps its comment and becomes:

```ts
import { smaller, type Draw } from './smaller.ts'

const draw: Draw = async (width, height, paint) => {
	const canvas = document.createElement('canvas')
	canvas.width = width
	canvas.height = height
	paint(canvas.getContext('2d')!)
	return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.9))
}
export const shrink = async (file: File): Promise<File> => (await smaller(file, draw)) ?? file
```

`take.ts`:

```ts
import { newDraft, type DraftPicture, type DraftStore } from '#lib/drafts.ts'
import { lostAt, noteAt, shareIn } from '#lib/share.ts'
import { within } from './rules.ts'

// What an app shares (spec 2027-01-02-share-photos). Photos become a draft, which nobody owns until a page opens. The
// answer is where to go on. Nothing is posted.
const MOST = 11 // a site allows at most 10 in one post; with one more PictureFields says that there were too many

export async function take(form: FormData, { store, smaller }: { store: Pick<DraftStore, 'put'>; smaller: (file: File) => Promise<File | null> }): Promise<string> {
	const of = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v.replaceAll('\r\n', '\n').trim() : '' }
	const text = of('text'), url = of('url')
	const files = form.getAll('pictures').filter((f): f is File => typeof f !== 'string' && f.size > 0)
	if (!files.length) {
		const shared = shareIn(new URLSearchParams({ title: of('title'), text, url }))
		return !shared ? lostAt() : 'text' in shared ? noteAt(shared.text) : `/share?url=${encodeURIComponent(shared.to)}`
	}
	const words = [text, text.includes(url) ? '' : url].filter(Boolean).join('\n') // no title: galleries put the name of the file there
	const pictures: DraftPicture[] = []
	let unread = 0
	for (const f of files) {
		if (pictures.length === MOST) break
		const file = await smaller(f)
		if (file) pictures.push({ file, name: file.name, alt: '' })
		else unread++
	}
	const why = unread ? `${unread} picture${unread > 1 ? 's' : ''} could not be read.` : undefined
	const draft = newDraft('', { type: 'photo', shared: true, content: words, why })
	const kept = pictures.length > 0 && (await within(store.put(draft, pictures).then(() => true), 30_000))
	return kept ? `/share?draft=${draft.id}` : lostAt(words)
}
```

`index.ts`: imports `take`, `smaller`, `type Draw`, `lostAt`; in the `fetch` listener, before the line that leaves alone what is no GET:

```ts
	if (!dev && request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share' && opensPage(request, url)) return e.respondWith(shared(request))
```

and beside `page`:

```ts
const draw: Draw = (width, height, paint) => {
	const canvas = new OffscreenCanvas(width, height)
	paint(canvas.getContext('2d')!)
	return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
}
// On by a GET, so that a reload shares nothing again.
async function shared(request: Request): Promise<Response> {
	const to = await request.formData().then((form) => take(form, { store: idb, smaller: (f) => smaller(f, draw) })).catch(() => lostAt())
	const open = new BroadcastChannel('rsc:drafts') // open pages read the list anew
	open.postMessage([])
	open.close()
	return Response.redirect(new URL(to, self.location.origin).href, 303)
}
```

- [ ] **Step 4:** the three test files and `src/routes/share/share.test.ts` pass; `npm run check` has no errors.
- [ ] **Step 5:** commit: `feat(web): the service worker makes a draft of shared photos`

---

### Task 2: New opens that draft

**Files:** modify `web/src/routes/share/+server.ts`, `web/src/routes/new/+page.server.ts`, `web/src/routes/new/+page.svelte`, `web/src/routes/login/+page.svelte`, `web/src/lib/PictureFields.svelte`;
tests `routes/share/share.test.ts`, `routes/new/shared.test.ts`, `lib/pictures.test.ts`, and for the limit a client test with `web/test/tiny-dom.ts` (`lib/picture-limit.svelte.test.ts`).

**Consumes:** `isId`, `LOST`, `CUT` of Task 1. **Produces:** `/new?type=photo&shared=1&draft=<id>`; page data `draft: string` ('' for none) and `lost: boolean`.

- [ ] **Step 1: failing tests**

`share.test.ts`, added; in the last test there 'The page you shared' becomes 'What you shared':

```ts
test('a draft of photos: New opens it, after logging in if need be', async () => {
	const id = crypto.randomUUID()
	expect((await share({ draft: id, text: ICE })).at).toBe(`/new?type=photo&shared=1&draft=${id}`)
	expect((await share({ draft: 'x/../login' })).at).toBe('/new')
	const { at, cookies } = await share({ draft: id }, { cookies: jar({}) })
	expect([at, takeAfter(cookies as never)]).toEqual(['/login', `/share?draft=${id}`])
	expect((await share({ draft: id }, { cookies: jar({}), dest: 'image' })).cookies.all.size).toBe(0)
})
```

`shared.test.ts`, added (`show` and `at` as there; give `at` a way to ask for another query, as its address is fixed to `type=like` today):

```ts
const ID = '0b9d5c1e-7f0a-4c55-9a53-1f6f6f1f2a10'
test('a draft of shared photos', async () => {
	expect(await open(`type=photo&shared=1&draft=${ID}`)).toMatchObject({ type: 'photo', shared: true, draft: ID, lost: false, who: 'member' })
	expect(await open(`type=photo&draft=${ID}`)).toMatchObject({ draft: '' }) // only a share brings one
	expect(await open('type=photo&shared=1&draft=x')).toMatchObject({ draft: '' })
	const photo = { type: 'photo', to: '', looked: null, draft: ID, lost: false }
	expect(show({ ...photo, me: { isAnonymous: false, pictures: { perPost: 4, maxMb: 10 } } })).toMatch(new RegExp(`href="/new\\?type=note&amp;shared=1&amp;draft=${ID}"`))
	const out = show({ ...photo, me: null, who: 'out', back: true })
	expect(out).toContain('then opens again')
	expect(out).not.toContain('Register to do that')
})
test('what did not arrive is said', async () => {
	expect(await open('shared=1&lost=1&text=Lake')).toMatchObject({ type: 'note', lost: true, text: 'Lake' })
	expect(await open('lost=1')).toMatchObject({ lost: false })
	expect(show({ type: 'note', to: '', looked: null, draft: '', lost: true })).toContain('What you shared did not arrive. Add it here.')
})
```
And in the test of the way back: no session and an ended one, with `type=photo&shared=1&draft=<ID>`, give `['out', true, '/share?draft=<ID>']`.
With the page mounted: opened while nobody is logged in, then again in the same tab as the member, it has the words and pictures of the draft; one that waits still waits after two loads, and the page is empty.

`picture-limit.svelte.test.ts` (`// @vitest-environment client`, as `one-place.svelte.test.ts` does it): mount `PictureFields` with six pictures in `start`. With `perPost: 4`: `changed` is called once with the first four, and the status says "At most 4 pictures in one post.".
With `perPost: 4` and one in `had`: three are kept. With `perPost: 0`: `changed` is not called and "This site takes no pictures." is there. With two in `start`: `changed` is not called.
`tiny-dom` lacks `closest`: add it there. Stub `DataTransfer` and `URL.createObjectURL` in the test.

- [ ] **Step 2:** run them; they fail for the missing branch, data and sentences.

- [ ] **Step 3: write it**

`routes/share/+server.ts`, first in `GET`:

```ts
	const draft = url.searchParams.get('draft')
	if (isId(draft)) {
		if (hasSession(cookies)) redirect(303, `/new?type=photo&shared=1&draft=${draft}`)
		if (isOpened(request)) keepAfter(cookies, '/share?', new URLSearchParams({ draft }))
		redirect(303, '/login')
	}
```

`routes/login/+page.svelte`: "Log in first. What you shared then opens in New."

`routes/new/+page.server.ts`: `const given = url.searchParams.get('draft'), draft = shared && isId(given) ? given : ''`; `page` gets `draft, lost: shared && url.searchParams.has('lost')`; the early return becomes
`if (!POST_TYPES[type].about && !draft) return …` (its comment: a draft of photos needs an account); in `loggedOff`: `const keeps = shared && !!(to || draft) && real` and
`keepAfter(cookies, '/share?', new URLSearchParams(draft && !to ? { draft } : { url: to, type }))`.

`routes/new/+page.svelte`:

```ts
	const mark = $derived(data.shared ? `&shared=1${data.draft ? `&draft=${data.draft}` : ''}${data.text ? `&text=${encodeURIComponent(data.text)}` : ''}` : '')
	// Photos that the worker made a draft of: its id is in the address. Logging in comes before the question who may.
	const first = $derived(!!data.draft && (as === 'out' || as === 'down'))
	const placeOf = (to: string) => HERE + (data.draft && !to ? `share:draft:${data.draft}` : (data.shared && shareKey(to, data.text)) || 'new')
```
In the effect that opens the draft, after `sessionStorage` was asked: `id = data.draft || id`. The address wins: a page opened before logging in has stored the id of an empty draft there. It needs no more: `openHere` skips one that waits and gives an empty one in its place.
Markup: `{#if data.cut}…{CUT}…`, beside it `{#if data.lost}<p class="notice" role="status">{LOST}</p>{/if}`; the first two branches become `{#if !first && !t.about && who().mustLogInToPost}` and `{:else if !first && !may}`; in the form, before the line on shared text:
`{#if data.draft && keep.draft?.id === data.draft}<p class="hint">This was shared to RSC.</p>{/if}`.

`PictureFields.svelte`:

```ts
	// A draft may have more than this site allows: a share does not know it. Where pictures are off nothing is taken out of it.
	const most = untrack(() => Math.max(0, limits.perPost - had.length)), over = untrack(() => limits.perPost > 0 && start.length > most)
```
`first()` uses `(over ? start.slice(0, most) : start)`, and the effect's first line becomes
`untrack(() => { items = first(); if (over) { said = `At most ${limits.perPost} pictures in one post.`; tell() } })`.
At the end of the markup: `{:else if start.length}<p class="field-hint" role="status">This site takes no pictures.</p>{/if}`.
Mind: `changed` of `NewFields` empties and fills the very array that is `start`. So read from it before `tell`, and do not look at `start` again afterwards to decide.

- [ ] **Step 4:** these tests, all of `src/routes/new`, `src/routes/share`, `src/lib`, and `npm run check`.
- [ ] **Step 5:** commit: `feat(web): New opens a draft of shared photos`

---

### Task 3: without a connection

**Files:** modify `web/src/service-worker/rules.ts`, `web/src/lib/composer.svelte.ts`, `web/src/lib/drafts.svelte.ts`, `web/src/lib/ComposerDialog.svelte`, `web/src/routes/offline/+page.svelte`; tests `service-worker/rules.test.ts`, `lib/drafts.svelte.test.ts`, `lib/one-place.svelte.test.ts`, `routes/offline/offline.render.test.ts`.

**Consumes:** Task 1 (`isId`, `LOST`, `CUT`). **Produces:** `Ask = { list: true } | { draft: string } | { type?: TypeName; to?: string; text?: string; cut?: boolean; lost?: boolean }`; `drafts.find(id: string): Promise<Draft | undefined>`, after `ready`.

- [ ] **Step 1: failing tests**

`rules.test.ts`, in the test of the offline page's address (the line with `&shared=1&cut=1` and no text stays as it is):

```ts
	const id = '0b9d5c1e-7f0a-4c55-9a53-1f6f6f1f2a10', photos = ['/offline', { type: 'photo', draft: id }]
	expect([to(`/share?draft=${id}`), to(`/new?type=photo&shared=1&draft=${id}`)]).toEqual([photos, photos])
	expect(to('/share?draft=x')).toEqual(['/offline', { type: 'note' }])
	expect(to('/new?shared=1&lost=1&text=Lake&cut=1')).toEqual(['/offline', { type: 'note', text: 'Lake', lost: '1', cut: '1' }])
```
`drafts.svelte.test.ts`: `find` waits for `begin`, finds a draft of '' after it was given to the member, and not one of somebody else.
For the window, mounted in `lib/one-place.svelte.test.ts` with a stub for `ResizeObserver`: `composer.ask = { draft }` with an `open` one fills the fields, its `why` is said, and the window is open;
with one that is `waiting` the window is empty and the draft still `waiting`. With `lost` and `cut` and a text, both sentences and the text are there.
Offline page: with `draft`, for nobody and for a guest, it says "Your pictures are in Drafts when you have logged in."

- [ ] **Step 2:** run them; they fail.

- [ ] **Step 3: write it**

`rules.ts`:

```ts
export function offlineAt({ pathname, search, searchParams: q }: URL): string {
	const draft = q.get('draft'), photos = isId(draft) && { type: 'photo', draft } // made by take.ts
	const own = () => Object.fromEntries(['type', 'to', 'text', 'lost', ...(q.get('text') ? ['cut'] : [])].flatMap((k) => (q.get(k) ? [[k, q.get(k)!]] : [])))
	const wanted: Record<string, string> = pathname === '/share' ? photos || (shareIn(q) ?? { type: 'note' }) : pathname === '/new' ? photos || { type: 'note', ...own() } : { from: pathname + search }
	return `/offline?${new URLSearchParams(wanted)}`
}
```

`drafts.svelte.ts`, in `drafts`:

```ts
	// For an address that names one: known only once it is known who this is.
	async find(id: string): Promise<Draft | undefined> {
		await ready
		return list.find((d) => d.id === id)
	},
```

`offline/+page.svelte`: `asked` becomes `isId(q.get('draft')) ? { draft } : q.has('type') ? { type, to, text, cut: q.has('cut') || undefined, lost: q.has('lost') || undefined } : null` (`undefined`, or the test there of today fails). `may` and `words` are written for both kinds (the type of a draft is `photo`).
Under "Log in when you're connected to post this.", for a draft where `!who().me || who().me.isAnonymous`: "Your pictures are in Drafts when you have logged in."

`ComposerDialog.svelte`:
- `let told = $state.raw<string[]>([])`; `fill` sets `told = []`, `given = ''`, `error = d.why ?? ''`, `had = d.link ?? ''`.
- `open(asked: Exclude<Ask, { draft: string }> = {}, …)`; in it, after the text: `if (fresh && 'type' in asked) told = [asked.lost && LOST, asked.cut && CUT].filter((s) => !!s) as string[]`, shown above the form as
  `{#each told as s (s)}<p class="notice" role="status">{s}</p>{/each}`.
- the effect on `composer.ask`: wait also for `'draft' in asked && drafts.busy`; then `'draft' in asked ? reopen(asked.draft) : open(…)`.

```ts
	// From an address. One that waits stays so: taken, it would not go out any more.
	async function reopen(id: string) {
		open()
		const d = await drafts.find(id)
		if (d && d.state !== 'waiting') await bring(d)
	}
```
- above the fields: `{#if keep.draft?.shared}<p class="hint">This was shared to RSC.</p>{/if}`, and the line on shared text only where that one is not shown.

- [ ] **Step 4:** `npx vitest run` for all of web, and `npm run check`.
- [ ] **Step 5:** commit: `feat(web): shared photos open in New without a connection`

---

### Task 4: the offer, the answer without a worker, the guide

**Files:** modify `web/src/routes/manifest.webmanifest/+server.ts`, `web/src/routes/installable.test.ts`, `cloudron/nginx.conf`, `Caddyfile`, `docs/guide/using.md`, `docs/guide/operate.md`, `CLAUDE.md`, `design-system/rsc/MASTER.md`.

- [ ] **Step 1:** the test of the manifest expects, and fails on:

```ts
	expect(m.share_target).toEqual({ action: '/share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'pictures', accept: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] }] } })
```
- [ ] **Step 2:** the manifest says so, with the comment that the service worker takes it and that `GET /share` stays for apps installed before.
- [ ] **Step 3:** `cloudron/nginx.conf`, before `location /`:

```nginx
        # What a phone shares is a POST that the service worker takes (web/src/service-worker/take.ts). Without one it comes
        # here, perhaps with photos of any size, and SvelteKit would refuse its Origin: New opens and says so (lostAt in share.ts).
        location = /share {
            client_max_body_size 0;
            absolute_redirect off;   # or the address names the inner port
            if ($request_method = POST) { return 303 "/new?shared=1&lost=1"; }
            proxy_pass http://127.0.0.1:3000;
            include /app/pkg/proxy_params;
        }
```
`Caddyfile`, before the last `handle`:

```
	# What a phone shares, where no service worker took it (cloudron/nginx.conf does the same).
	@shared {
		method POST
		path /share
	}
	handle @shared {
		redir * "/new?shared=1&lost=1" 303
	}
```
- [ ] **Step 4:** try both rules. nginx: with the newest local `rmdes/rsc` image, the real `cloudron/nginx.conf` and `proxy_params` mounted over those of the image, and a small server on 3000 in the container's network that answers "web" (or only `nginx -t` and the POST
if that is not at hand; say which). Expect: POST of 60 MB → 303 with `Location: /new?shared=1&lost=1`, no host; POST with `Origin: null` → the same; GET `/share?url=x` reaches 3000. Caddy: the image that `compose.prod.yaml` names, `caddy validate`, then the same three (the `*` in the rule is needed: without it Caddy takes the address for a path to match). Listen on 127.0.0.1 only, and
stop only the containers you started.
- [ ] **Step 5: the words.**
  - `using.md`, after "Share a page to RSC", before the part on the iPhone moves nowhere:
    "**Photos:** choose one or more in your gallery, press **Share** and choose the site. New opens as a Photo with them, made smaller on your phone. Words and a link that came along are in the text. Nothing goes out before you press the button, and until then they are in
    **Drafts**, also without a connection. An unfinished post of yours stays in Drafts too. If there are more than the site allows in one post, the first ones are taken. Videos and HEIC photos cannot be shared this way.
    If you installed RSC before January 2027, your phone learns this by itself a day or two after you open it. Installing it again is quicker."
  - `operate.md`, in "Go back to an older version": "Phones that have learned to share photos send them in a way that a version from before January 2027 refuses. Sharing to RSC then fails until the phone has read the older description again, which takes a day or two."
  - `CLAUDE.md`, in the point "Opening an address never posts": "What a phone shares is a POST that the service worker takes (`service-worker/take.ts`): photos become a draft, and New opens it by its id, unless it waits to be sent."
  - `MASTER.md`, at "After a share": one line on "This was shared to RSC." (hint above the form) and "What you shared did not arrive. Add it here." (notice).
- [ ] **Step 6:** `npx vitest run src/routes/installable.test.ts`, commit: `feat: RSC takes photos from the share menu of Android`

---

### Task 5: try it in Chrome

With the built app (`npm run build -w web`, preview as in the walks of the offline work), Chrome at 390 × 844, and a form on the site's own page that posts `multipart/form-data` to `/share` as Android does. Photos of 12 megapixels are drawn in the page. Each of these, with what was seen:

1. Four photos: New has four, draft in the list, nothing posted; pressed: one post with four pictures, `/share/done`. Time from the POST to pictures in sight.
2. 15 photos: four, and the sentence. The draft has four.
3. A photo with words and a link; a photo and a file that is no picture.
4. A page alone: as by GET. A text of 15,000 letters: cut, and said.
5. Offline: New opens with the photo; Post; **reload**; it still waits; connected again it arrives, once.
6. Logged out: log in, New opens with the photo. An ended session: the same.
7. Words typed, reload: words and photos are there.
8. Two shares quickly: two drafts. An unfinished article before: still there.
9. Log out: the question counts the drafts, and they are gone.
10. Pictures switched off on the site: the sentence, and the draft still has its photos.
11. Add pictures in New as before (the changed `shrink`), and a Bookmark by `GET /share`.
12. The worker taken away (`unregister`), then the POST: here without nginx it is SvelteKit's refusal; the front was tried in Task 4.

Each fault is mended with a test first. Then all tests: `npm test -w web`, `npm test -w mcp`, core in parts one after the other, `npm run check -w web`, core's `tsc`.

### Afterwards

A review of the whole branch, `/ponytail-review`, `graphify update .`. Then ask rmdes, naming commit and sites, before pushing to main and before each deployment (rsc.rmendes.net first); ask the other session first. Then rmdes tries it on the phone; the devlog comes when both sites have it.

## The spec, point by point

| Spec | Task |
|---|---|
| §1 form, worker, GET stays | 1, 4 |
| §1 without a worker | 4 |
| §2 the draft | 1 |
| §3 `/share`, `/new`, logging in, limit, off | 2 |
| §3 offline, window, `cut`, `lost` | 3 |
| §4 safety | 1 (id, text), 2, 3 (one that waits) |
| §5, §6 | 4 |
| §7 | all, 5 |
