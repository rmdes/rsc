# RSC on a phone: installed, and shared to

Status: rev 2, 2026-12-31, approved by rmdes; three small corrections while the plan was reviewed. The design was approved by rmdes in two parts (installing, sharing), with pictures of the
two new screens. Rev 2 has the findings of a review against the code: see the end. This text waits for rmdes's approval;
then comes the plan, and only then code.

## What it is for

RSC can be put on a phone like an app, without a store: own icon, own name, full screen. From any Android app a
page can be shared to RSC, to bookmark, like, repost, quote or answer it. On an iPhone the same is
reached by Paste and by an Apple Shortcut.

**Decided by rmdes:** the admin uploads the icon, else the orange feed icon · "Install RSC" in the account menu on
phones, and steps in Settings · after sharing a short confirmation, not the post · a field for words always comes
before posting · iPhone is supported · by hand, without a package.

**Not part of it:** offline reading, notifications, a service worker, sharing pictures from the gallery, another
icon in the browser's tab.

Built on main `f8b39df5` (events and RSVPs). No migration.

## 1. The app description

`GET /manifest.webmanifest`, a route of web, made for each request from what core says of the site:

| Member | Value |
|---|---|
| `id`, `start_url`, `scope` | `/` (`id` never changes: a phone knows the app by it) |
| `name`, `short_name` | the site name, default "RSC" |
| `description` | the site description |
| `display` | `standalone` |
| `background_color`, `theme_color` | the light ground of the site's palette |
| `icons` | one PNG of 512 × 512, listed for 192 and 512, for `any` and `maskable` |
| `shortcuts` | New note `/new?type=note`, Bookmark `/new?type=bookmark`, For you `/for-you` |
| `share_target` | `GET /share` with `title`, `text`, `url` |

Chrome needs a name, the icons, `start_url` and `display`, and no service worker (MDN, "Making PWAs installable").
If its check does not take one picture for both sizes, a second file of 192 is added; the test in Chrome decides that.

`application/manifest+json`, `cache-control: no-cache`. **If core does not answer: 503, not the defaults.** Phones
compare the description from time to time, and would take "RSC" with the orange icon for the site's new name. The route
therefore asks core itself; `getInstanceConfig` hides a failure.

In the head, once, from the root layout: `<link rel="manifest">`, `<link rel="apple-touch-icon">` (the same picture; an iPhone
prefers it) and `<meta name="apple-mobile-web-app-title">`.

## 2. The icon

- **Upload:** a small form of its own in the admin settings, below the big one, with its own Save and "Remove": the big form there
  is one JSON request and takes no file. Below it the icon as a circle and as a rounded square, since phones cut
  it either way, and the hint to keep what matters in the middle.
- **Drawn anew** by `squarePicture` in `core/src/cards/draw.ts`, which gets size, ground and format as options: 512 × 512, on white,
  PNG. What was uploaded is never stored or served. Limits as for pictures of posts (`upTo`, `oneOfFew`, `isReadable`).
- **Kept** in `instance_settings` as base64 under `site_icon`, with `site_icon_at`. Only its own route reads the picture.
- **Core:** `PUT` and `DELETE /admin/site-icon` (behind the one gate for `/admin/*`), `GET /site-icon`. `GET /instance/config` says
  `site.icon`: the time, or null.
- **Web:** `GET /app-icon.png?v=<time>` passes core's picture on; the orange one (one PNG, made once from `favicon.svg`, in the repo)
  only if core said that there is none; 503 if core does not answer. Cached for a year only if `v` is the current time, else
  `no-cache`.

An app that is installed already may keep its old icon and name, on both kinds of phones. The settings say so.

## 3. How it looks in the app

- **Colour of the top bar:** `<meta name="theme-color">` with the ground of the reader's palette: one for light and one for dark with `media`,
  or a single one if the reader chose. `Look.svelte` changes colours without a request, so it changes this too. The ten
  values stand in `look.ts`; a test holds them against `app.css`.
- **Edges:** `viewport-fit=cover`, and `env(safe-area-inset-*)` at the sides of the page, below the footer and in the New window, which fills
  the screen. The player has it already. The iPhone's status bar keeps its default, so nothing slides under it.
- Nothing else differs from the site in the browser.

## 4. "Install RSC"

- **In the account menu**, for members, under Settings. Shown only by script, only on a phone (`pointer: coarse` and the phone width of
  the site), and only while RSC runs in a browser (`display-mode: standalone` does not match, `navigator.standalone` is not true).
- **Where the browser offers it** it opens the browser's own window. The offer (`beforeinstallprompt`) can come before the scripts
  have started, so `app.html` keeps it. It works once: after a "no" the entry is the link below, until the browser offers again.
- **Everywhere else** it is a link to **`/settings/install`**, a tab in Settings. Android: Chrome's menu, and that Firefox, Edge and Opera
  add only a link. iPhone: be logged in in the browser you install from, since the login is copied once (iOS 17.2 and later);
  Share, then Add to Home Screen; a login link from an email opens in the browser there, so use the password in the app.

## 5. Sharing

### `GET /share`

A `+server.ts`, not a page. Takes `url`, `text`, `title` and, for the Shortcut, `type`. It posts nothing and leads on:

1. **The address** is `url` if that is one by http(s), else the first one inside `text`, else inside `title`. Chrome on Android
   leaves `url` empty and puts the address into `text`.
2. **An address:** 303 to `/new?type=<type>&to=<address>&shared=1`. Other words are dropped: apps add their own ("Look at this!").
3. **None, but text:** 303 to `/new?type=note&text=<text>&shared=1`. The text is cut at 3,000 bytes as they stand in an address: servers
   on the way refuse longer headers. The page says that it was cut.
4. **Neither:** 303 to `/new`.

`type` is the one asked for, else the type last shared as (cookie `rsc.shared`), else `bookmark`; for an address only the types that are
about a page count (`POST_TYPES[type].about`).

**Logged out** (`!hasSession`, not "no `me`", which core being down gives too) and an address was shared: the way back is kept as for an app's
question, and `/login` comes. `after.ts` then knows two pages, `/apps/allow?` and `/share?`, and still no other, and says which one waits: the
login page has a sentence for each. The cookie is set only where `sec-fetch-dest` is `document` or missing, so
that no picture or link in a stranger's post sets it. Everybody else goes on to `/new`, which already tells guests, people who wait
and a server that is down what to do.

### `/new` with `shared=1`

The same page, with these differences:

- **The type changes in place** by script (`pick`, as in the New window), so the page is not read again and the share is not lost.
  Without script the links, the form and "Use another address" carry `shared` along.
- **Words:** a share has a draft of its own, for its address. The draft of `/new` neither comes in nor is lost. `text` fills the field once
  and then goes out of the address (as the layout does with `replied`). Built otherwise: see "What changed while building".
- **After posting** a type with `about` becomes `rsc.shared`, and the way leads to `/share/done` instead of the post, with the mark
  that `/new` gives today for copies that did not go out (`missed`).
- **With script the confirmation takes the place of New in the history**, so that one step back leaves RSC. The form is sent by script here: on success
  `goto(…, { replace: true })`; a refusal is shown in place, and the button works again; where the page must be read anew (409) it is
  loaded again with that sentence, the words come back from the draft, chosen pictures and ticks do not. A double tap posts once.
  Without script it goes on as today, with one step more.
- **A reply to a page that RSC has as a post** goes to that post, as today, and ends there, without the confirmation.

For every `/new` and the New window on narrow screens, by CSS: the card of the page is one row (picture, site, title in two lines), the
field for words is lower, the empty space below the heading goes. The button must be in sight at 390 × 760 with a page that has
everything. Wide screens stay as they are.

Nothing is ever posted by opening an address. A stranger can link to `/share?…` or `/new?shared=1…`; that opens New, as `/new?to=…` does today, with
the same guards.

### `/share/done`

| Address | Shows |
|---|---|
| `?id=<post>` | What was done, in the words of `saidOf` (also "I go" to an event), the row of the page (the small `AboutCard`), the copies as they stand ("On its way to Mastodon"), **Look at it**, and **Undo** |
| `?held=1` | That it waits for approval, and a link to the timeline. Such a post has no address yet |
| `?undone=<post>` | "Taken back", and what is left on other networks (`leftOf`, `LeftCopies.svelte`) |

- `?id` only for the author; 404 for everybody else and for a post that is gone. Not for search engines.
- **Undo** is there only for ten minutes after the post was made; core gives back the old post when somebody bookmarks a page a second time,
  and one tap must not delete that. For an older one the page says "You had bookmarked this already".
- Undo deletes the post with its copies through `removePost`, as Remove does. It asks first only if the post has words of its own.

### Paste

A button **Paste** at "Address of the page", in the New window and on `/new`, wherever the browser can read the clipboard. It takes the first
http(s) address, fills the field and reads the page at once. No address, or not allowed: a sentence says so and the field has the focus. An
iPhone shows its own "Paste" to confirm.

### The Apple Shortcut

In the guide, "Share to RSC from an iPhone": a Shortcut that takes a web page from the share menu, asks for the type from a list, and opens
`https://<site>/share?type=<type>&url=<address>`. It opens in the browser, not in the installed app, so one has to be logged in there too.
The steps are written while making it on rmdes's iPhone, not from memory.

## 6. What can go wrong

| Case | What happens |
|---|---|
| Core does not answer | manifest and icon 503, so installed apps keep theirs; New says it, as today |
| The page cannot be read | the address is shown, posting works, as today |
| Already bookmarked with words | the refusal of today, with its link |
| Already bookmarked without words | "You had bookmarked this already", or the words are added to it; no Undo |
| A shared text is too long | cut, and the page says so |
| RSC runs already when something is shared | Android probably uses that window; a step back then leads to the page before it in RSC, not to the other app |
| Several accounts | the one in use posts, as everywhere |

## 7. Tests

**Automatic.** Core: the icon is drawn anew at 512; wrong files, large files and non-admins are refused; config says the time or null. Web: the
manifest with and without name and icon, and 503; the address out of what Chrome, Firefox and others send, and out of nothing; `javascript:` and
friends are never one; the type from address, cookie, default, and a shared text does not change the remembered one; the cut in bytes; the
way through the login and back, and that a picture or a pointed-at link sets no cookie; a shared text and an old draft do not mix; nothing
is posted by a GET; `/share/done` in its three forms, for a stranger, for an old post; the colours against `app.css`.

**In Chrome on this computer.** `Page.getInstallabilityErrors` is empty; share → another type → words → post → confirmation → one step back; Undo; a second
bookmark of the same page; an event answered; logged out; a double tap; without script; the button in sight at 360 and 390 pixels, light and dark.

**By rmdes, on rsc.rmendes.net, on an Android phone and an iPhone** (the plan has the list with boxes): install, icon and name, colours and edges,
login in the app, connecting Mastodon, Bluesky and the website from inside the app, New, pictures, Paste, share from three apps and back, the
held icon, the player with the screen locked and after a pause of a minute, links to other sites, the Shortcut. What fails on a phone is
fixed, or written in the guide, before rsc.rmdes.be gets it.

## 8. Documents

`docs/guide/using.md`: "RSC on your phone" and "Share to RSC". `docs/guide/admin.md`: the icon. `docs/guide/configuration.md`: the limit for uploads
without Docker or Cloudron. `MASTER.md`: the narrow New, the edges, the confirmation. `CLAUDE.md`: opening an address never posts; the app's
`id` never changes.

## What changed while building

A shared text stays in the address, since SvelteKit brings the old address back on going back; the draft has its own key for each address or text. "Use another address" takes the words along and
stands below the form on a phone. A Reply to an event scrolls a little on small phones; RSVP fits. Undo is refused after ten minutes also from a page that was left open. RSVP does not become the remembered type.

## Changes in rev 2

From a review in a clean context: Undo could have deleted an old bookmark; the confirmation could not show a post that waits, nor "Taken back"; a
sent text came back in the next share; changing the type lost the share; long texts would have broken the redirect; `/share` as a page would have let
a stranger's post set a cookie; defaults while core is down would have renamed installed apps; the top bar kept the old colour. Dropped: the table and
migration, two of three icon sizes, a new card component.
