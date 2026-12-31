# RSC on a phone: installed, and shared to

Status: rev 1, 2026-12-31. The design was approved by rmdes in two parts (installing, sharing) with pictures
of the two new screens. This text waits for their approval; then comes the plan, and only then code.

## What it is for

RSC can be put on a phone like an app, without a store: own icon, own name, full screen. From any Android app a
page can be shared to RSC, where it is bookmarked, liked, reposted, quoted or answered. On an iPhone the
same is reached by Paste and by an Apple Shortcut.

**Decided by rmdes:** icon uploaded by the admin, else the orange feed icon · "Install RSC" in the account menu on
phones, and steps in Settings · after sharing a short confirmation, not the post · a field for words always comes
before posting · iPhone is supported · by hand, without a package.

**Not part of it:** offline reading, notifications, a service worker, sharing pictures from the gallery, another
icon in the browser's tab.

**Order:** the events and RSVP work (branch `worktree-link-cards`) goes to main first. It changes `/new`, `NewFields`,
`ComposerDialog` and takes migration 50. This builds on it.

## 1. The app description

`GET /manifest.webmanifest`, a route of web, made for each request from what core says of the site:

| Member | Value |
|---|---|
| `id`, `start_url`, `scope` | `/` (`id` never changes: it is what a phone knows the app by) |
| `name`, `short_name` | the site name, default "RSC" |
| `description` | the site description |
| `display` | `standalone` |
| `background_color`, `theme_color` | the light ground of the site's palette |
| `icons` | 192 and 512 pixels, PNG, each once with purpose `any` and once `maskable` |
| `shortcuts` | New note `/new?type=note`, Bookmark `/new?type=bookmark`, For you `/for-you` |
| `share_target` | `GET /share` with `title`, `text`, `url` |
| `prefer_related_applications` | `false` |

Chrome needs name, both icon sizes, `start_url` and `display`; it needs no service worker (MDN, "Making PWAs
installable", read 2026-12-31). Answer: `application/manifest+json`, `cache-control: no-cache`. If core does not
answer, the defaults, never an error.

In the head, once, from the root layout: `<link rel="manifest">`, `<link rel="apple-touch-icon">` (180 pixels; iPhones
prefer it over the manifest) and `<meta name="apple-mobile-web-app-title">`.

## 2. The icon

- **Upload:** a file field in the admin settings beside the site name, with "Remove". Below it the icon as a circle and as
  a rounded square, since phones cut it either way, and the hint to keep what matters in the middle.
- **Drawn anew** in `core/src/cards/draw.ts`, the only file that knows Takumi: square, the middle of the picture,
  on white, as PNG in 512, 192 and 180 pixels. The checks for a profile picture apply (size of the file, `isReadable`).
  What was uploaded is never stored or served.
- **Kept** in a table of its own, `site_icon` (migration 51): one row, three pictures, `changed_at`.
- **Core:** `PUT` and `DELETE /admin/site-icon` (behind the one gate for `/admin/*`), `GET /site-icon/:size` for 512, 192 and
  180 only. `GET /instance/config` says `site.icon`: `changed_at`, or null.
- **Web:** `GET /app-icon/[size]` passes on core's picture, or sends the orange one (three PNG files, made once from
  `favicon.svg`, in the repo). The address carries `?v=<changed_at>`, so it may be cached for a year.

An app that is on an iPhone already keeps the icon and name it was installed with. The settings say so.

## 3. How it looks in the app

- **Colour of the top bar:** `<meta name="theme-color">` with the ground of the reader's palette: one for light and one for dark with
  `media`, or a single one if the reader chose. The ten values stand in `look.ts`; a test holds them against `app.css`.
- **Edges:** `viewport-fit=cover`, and `env(safe-area-inset-*)` at the sides of the page, below the footer, in the New window
  (which fills the screen) and the player (which has it below already). The iPhone's status bar keeps its
  default, so nothing slides under it.
- Nothing else differs from the site in the browser.

## 4. "Install RSC"

- **In the account menu**, for members, under Settings. Shown only by script, only on a phone (`pointer: coarse` and the phone
  width of the site), and only while RSC runs in a browser (`display-mode: standalone` does not match and `navigator.standalone` is not
  true).
- **Where the browser offers it** (`beforeinstallprompt`, kept from the first page on) it opens the browser's own window. Everywhere
  else it is a link to `/settings/install`.
- **`/settings/install`**, a tab in Settings for everybody who has one: the steps for Chrome on Android, for an iPhone (first: log
  in, since the login is copied once, at the moment of installing), and that Firefox, Edge and Opera on Android add only a
  link. With what does not work in the app: login links from an email open in the browser, so log in with the password there.

## 5. Sharing

### `GET /share`

Takes `url`, `text`, `title` and, for the Shortcut, `type`. It stores nothing and posts nothing; it only leads on:

1. **The address** is `url` if that is one by http(s), else the first one inside `text`, else inside `title`. Android's Chrome
   leaves `url` empty and puts the address into `text`.
2. **An address was found:** 303 to `/new?type=<type>&to=<address>&shared=1`. The other words are dropped: apps add
   their own ("Look at this!").
3. **None, but text:** 303 to `/new?type=note&text=<text>&shared=1`, at most 5,000 characters.
4. **Neither:** 303 to `/new`.

`type` is the one asked for if it exists; else the type last shared as, from the cookie `rsc.shared`; else `bookmark`. In case 2 only
types that are about a page count (reply, quote, repost, like, bookmark).

**Not logged in:** the address of `/share` with its values is kept as the question of an app is (`after.ts`, ten minutes), and `/login`
comes. All ways to log in end at the front page, which leads back once. `after.ts` then knows two pages, `/apps/allow?` and `/share?`,
and still no other.

### `/new` with `shared=1`

The same page, with these differences:

- `text` starts the field for words, if the type is a note. An unfinished draft stays above it (`restoredText` does this).
- The form says that it was shared. After posting, the server sets `rsc.shared` to that type and leads to `/share/done?id=<post>` instead of
  the post.
- With script the confirmation **takes the place** of New in the history, so that one step back leaves RSC. The form is therefore sent by
  script here: on success `goto(…, { replace: true })`; on a refusal the page shows it as today; where the page has to be read again
  (409), it is loaded anew and the text comes from the draft. Without script everything goes on as today, with one step more.

On narrow screens, for every `/new` and the New window: the card of the page is one row (picture, site, title in two lines), the field for
words is lower, and the empty space below the heading goes. The button must be in sight at 390 × 760 with a page that has everything.
On wide screens nothing changes.

Nothing is ever posted by opening an address. A stranger can link to `/share?…`; it opens New with that page, as `/new?to=…` can today, and the
same guards hold (`sec-fetch-dest`, data requests, the hourly limit of core).

### `/share/done`

- For the author only, 404 for everybody else and for a post that is gone. Says what was done: Bookmarked, Liked, Reposted, Quoted, Replied, Posted;
  with the row of the page it is about, where the copies went or that one did not, **Look at it** and **Undo**. A post that waits for
  approval says so and has no Undo; the timeline shows it.
- **Undo** deletes the post and its copies as Remove does, and says what is left on other networks. With words of the member's own in the post
  it asks first. Then the screen says "Taken back".
- Not for search engines.

### Paste

A button **Paste** at "Address of the page", in the New window and on `/new`, wherever the browser can read the clipboard. It takes the first
http(s) address, fills the field and reads the page at once. No address, or not allowed: a sentence says so, and the field has the focus. The
iPhone shows its own "Paste" to confirm.

### The Apple Shortcut

In the guide, "Share to RSC from an iPhone": a Shortcut that takes a web page from the share menu, asks for the type from a list, and opens
`https://<site>/share?type=<type>&url=<address>`. It opens in the browser, not in the installed app, so one has to be logged in there too.
The steps are written while making it on rmdes's iPhone, not from memory.

## 6. What can go wrong

| Case | What happens |
|---|---|
| Core does not answer | manifest and icon with the defaults; New says it, as today |
| The page cannot be read | the address is shown, posting works, as today |
| Already bookmarked or liked, with words | the refusal of today, with its link |
| Somebody who waits for approval shares | New says what they may do, as today |
| The app runs already when something is shared | Android may show it in that window; then a step back leads to the page before it in RSC, not to the other app |
| Several accounts | the one in use posts, as everywhere |

## 7. Tests

**Automatic.** Core: the icon is drawn anew, wrong files and strangers are refused, sizes other than three are 404, migration 51 on a
database of schema 50. Web: the manifest with and without a site name and icon; the address out of what Chrome, Firefox and others send, and out of nothing;
`javascript:` and friends are never one; the type from address, cookie, default; the way through the login and back; nothing is
posted by a GET; `/share/done` for the author, a stranger and a deleted post; the colours against `app.css`.

**In Chrome on this computer:** `Page.getInstallabilityErrors` must be empty; share → Bookmark → confirmation → one step back; Undo; logged out; without
script; at 360 and 390 pixels with the button in sight, light and dark.

**By rmdes, on rsc.rmendes.net, on an Android phone and an iPhone** (the plan has the list with boxes): install, icon and name, colours and edges,
login in the app, connecting Mastodon, Bluesky and the website from inside the app, New, pictures, Paste, share from three apps and back, the
held icon, the player with the screen locked and after a pause of a minute, links to other sites, the Shortcut. What fails on a phone is
fixed or written down in the guide before rsc.rmdes.be gets it.

## 8. Documents

`docs/guide/using.md`: "RSC on your phone" and "Share to RSC". `docs/guide` for admins: the icon. `MASTER.md`: the narrow New, the edges, the
confirmation. `CLAUDE.md`: opening an address never posts; the app's `id` never changes.
