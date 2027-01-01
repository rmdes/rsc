# RSC without a connection: reading, writing, Drafts

Status: rev 2, 2027-01-01. The design was approved by rmdes in two parts (reading; writing, with the Drafts list). Rev 2 has the findings
of a review against the code: see the end. Approved by rmdes 2027-01-01 16:59. Next: the plan, and only then code.

Step 1 of the full PWA. Step 2 is pictures from the gallery in Android's share menu, step 3 is notifications. Each is live before the next begins.

Built on main `69a7daea`. One migration: 53.

## What it is for

On a train, in a cellar, abroad: RSC opens, shows what was read before, and takes what somebody writes. It goes out by itself.

**Decided by rmdes:** read and write offline · always the real page when there is a connection · one Drafts list, in New, for everything
that did not go out · drafts stay on the device · New opens empty · no package.

**Not part of it:** drafts on the server, editing or deleting published posts offline, following and settings offline, videos and podcasts offline,
pictures from the gallery, notifications.

Without JavaScript nothing changes.

## 1. The service worker

`web/src/service-worker/index.ts`, built and registered by SvelteKit. In development it does nothing. It takes over at once (`skipWaiting`, `clients.claim`),
which is safe because it asks the server first.

It answers four kinds of GET and leaves every other request alone (no `respondWith`): forms, `/stream`, `__data.json`, sound and video, `/api`.

| Request | Answer |
|---|---|
| Opening a page of this site | the server; without an answer the saved page, else the offline page |
| `/_app/immutable/…` | the saved file, else the server, and saved. The names change with the content |
| Pictures (`destination` is `image`), also of other sites | the server or the browser's own store; a copy is saved; the copy only if that fails |
| `/share` and `/new` without an answer | the offline page, which opens New with the type, the address and the text (§3) |

**"No answer"** is: the request fails, 502, 503 or 504, a page that says core did not answer (below), or 10 seconds without an answer while there is a saved page.

**The offline page** is reached by a redirect to `/offline?from=<path and query>`; for a share and for New with their fields. It is saved without its query, outside the 50 pages, and fetched
anew after every change of member and with every new version.

**A link tapped in the app** asks for `__data.json`. Without a connection SvelteKit then loads the whole page (`load_root_error_page` in its `client.js`),
and the first row applies. So only whole pages are saved. Two cases need help:

- Core is down but web answers: SvelteKit shows the error page in place. That page then loads the address once in full, and the first row applies.
- Back or forward to an address with `#` is only a jump for the browser. There the layout loads the page itself.

### What is saved

- **Pages:** `/`, `/for-you`, `/post/:id`, `/u/:handle`, `/u/:handle/following`, `/p/:publisherId`, `/tag/:tag`, `/about`. A list of what is allowed, in one file with its
  test; a new route is not saved until somebody adds it. The address counts with its query, but without the marks `replied`, `missed`, `held`.
- **Only 200,** HTML and not redirected.
- **A page opened in full** is saved from its own answer. One reached by a link in the app is fetched once more, quietly, if the person is still there after
  two seconds and the device does not save data. Never while a link is only pointed at. Reading `/for-you` changes nothing, so this marks nothing as seen.
- **At most 50 pages and 200 pictures.** The oldest go. If the device has no room, half of the pictures go, and otherwise it is not saved.
- **Files of RSC:** the worker reads the `/_app/immutable/` addresses out of each page it saves and saves those files too. What a page loads on demand is saved when it is asked for. All files would be 11 MB, so
  they are not fetched in advance. For whoever is logged in, the editor is loaded once per version when the browser has time, unless the device saves data: New must open offline also where it never was
  opened. Without the editor there is the plain text field, as today while it loads.
- **A file goes** when neither a saved page nor the current version names it.
- **A picture of another site** is saved once and not replaced, at most 50 of them: the worker cannot see whether such an answer is an error, and Chrome counts each as several MB.

`/` takes the cookie that brings somebody back after a login (`takeAfter`). The quiet second fetch must not: it takes only if somebody opened the page (`isOpened`, also for `/share` and `/new`: a page that goes through the worker comes with other headers).

### Whose pages

The server sends `x-rsc-page` with each HTML page: the member's id, `-` for a visitor or guest, or `down`. It is set in `hooks.server.ts` from what the loads found. The worker remembers the last member.
**If another one comes, all saved pages and pictures are deleted first.** That one rule covers logging out, switching, a session that ended and a device that was removed. An answer
whose request began before the change is not saved. Logging out and switching also delete them from the page, before the form is sent.

**`down` is never saved and never a change of member.** Today a page cannot be told apart from one for a visitor if core does not answer: the layout then says `me: null`, and `/`, `/for-you` and the pages of people
answer 200 with "Can't load this page". So the layout's `catch`, a failed `/instance/config`, and every load that says `coreDown` mark it in `locals`. Without this, a restart of core would delete what people saved.

## 2. What a reader sees

- **The line on top,** where "RSC was updated" stands: "You're offline. This page is from 14:20." (another day: with the date). If the device has a connection but RSC does not answer:
  "RSC does not answer. This page is from 14:20." The worker writes the time into the `<html>` tag of the saved page; the layout reads it.
- **Connected again:** the page first asks for something that core answers (`/healthz` does not ask core), and then loads its data anew in place. While somebody writes on the page it does not: the line then
  offers "Show what is new".
- **The offline page** (`/offline`), for what was never opened: "You're offline", "Try again" for the page that was wanted, and what is there, newest first, with its title and time. It is saved by
  itself for whoever opened RSC once. Opened with a connection it says so. Its `from` is only ever a path of this site.
- **Buttons that need a connection** (following, editing, deleting, settings): pressing one offline says "That needs a connection." One listener in the layout, not a
  rule in each form. The forms that can wait are marked. Taking back something that is published is one of those that cannot.
- **Unfolding replies** that were not on the page says what it says today when it fails.

## 3. Drafts

One list for everything that did not go out. It is in the browser (IndexedDB `rsc`, `web/src/lib/drafts.ts`, used by the pages and the worker) and replaces the drafts in
`localStorage` and `sessionStorage`; those that exist are moved into it once, to whoever is logged in then.

### A draft

| | |
|---|---|
| `id`, `number` | its place on the device, which stays; and a UUID that the server checks (§4), also the id of its copies |
| `member` | whose it is; empty for a visitor or guest |
| `state` | `open`, `waiting` or `refused`, with the reason |
| what was entered | type, title, text, the event's fields, the answer to an event, the ticks for copies |
| `about` | the post or page it is about: a post's id, or an address and what RSC read of it; the response it answers (`answers`, `answerThere`); a few words to show |
| `pictures` | made smaller already, with their descriptions. In a store of their own, so that a letter typed does not write them again |
| `written`, `tried`, `was` | when it was last changed, when its number was first sent, and the numbers it had before: a draft that was sent and is then changed gets a new one |

Saved with every change, as today. A draft in which nothing is filled in is removed, unless it waits (a like has no words). For an event the date or the place is enough to keep it.

### In New

- **"Drafts (3)"** in the head of the window, if there is at least one. The list takes the place of the form: type, first words or what it is about, the time, and for two of the
  states a line: "Waiting for a connection", "Couldn't be sent: " and the reason. Newest first. Each has Delete, which asks.
- **A tap opens it** with everything as it was. What RSC read of a page is shown again without a connection.
- **Opening one that waits** makes it `open`: it does not go out while it is changed. If it is on its way in that moment, New says so and waits for the answer. Deleting one does the same.
- **An address without a connection:** if "Next" gets no answer, New goes on with the bare address and says: "RSC reads the page when this goes out." So a page can be bookmarked, answered or quoted offline.
- **New opens empty.** What is begun and closed is in Drafts. The dot on "+" stays while there are drafts.
- **The reply box below a post** has its own unfinished text again, as today: it takes the open draft of this member for that post. The same for a quote.
- **The page `/new`** keeps its draft for its tab over a reload, and what was shared has one of its own for its address (`shareKey`), which takes the words along to another address: all as today. It sends as
  New does; the mark `replied`, by which the layout cleared its draft, is then only needed for links that exist. Its Drafts button opens the window with the list.
- **On an iPhone in Safari** the list says: "Safari may delete these after a week without a visit. In the installed app they stay." The app has a storage of its own: these do not move there. With the first draft the browser is asked to keep the storage
  (`navigator.storage.persist`).

If the browser refuses the storage, New works without Drafts and sends directly.

### Whose drafts

Only those of whoever is logged in are shown and sent. Switching keeps them. A session that ended keeps them too: "2 drafts wait until you log in again" stands in the login page. **Logging out
asks:** "Your 3 drafts on this device will be deleted." This holds for all four buttons (two in the account menu, two in the account's settings); a button for one account asks about and deletes only that one's.

What a visitor or guest wrote goes to the account that logs in next, as today. If it was waiting, it becomes `open`: it was not meant to appear under that name.

## 4. Going out

**One way for everything.** With JavaScript, New, the reply box, a quote and the page's reply form all do the same: the draft becomes `waiting`, and is sent at once. So nothing is lost if the connection, the
browser or the phone stops halfway. The forms and their actions stay as they are for who has no JavaScript.

`POST /drafts` in web (`routes/drafts/+server.ts`): the fields of `/new?/publish` and the draft's `id` and `member`; the answer is JSON. It uses `publishNew`, which learns `answers`
and `answerThere`. There is no new way to publish.

- **Whose:** whoever is logged in must be the draft's `member`; an empty one matches no session or a guest's. Else code `other`, and nothing happens.
- **A visitor** gets a guest's session first, in an answer of its own; the draft is sent in a second request. In one request, a lost answer would also lose the session, and the repetition would come from
  another guest, whose number core does not know. A reply to a post here may begin a guest's session, as its form does today; `publishNew` learns that.
- **Known already?** If the draft was sent before, web first asks core for its number, before a page is read or a picture uploaded: uploads count against a limit.
- A page elsewhere: with the card if core still has it, else the address is read now. Where the look finds a post here, it is that one. What may not be read is refused, as today.
- SvelteKit's check of `Origin` holds for it. The device's key for copies is a cookie and goes along by itself; neither the page nor the worker sees it.

**Likes, reposts, bookmarks and answers to events** go to `/act` as today. Only if there is no answer, a draft is made that waits, and the button stays pressed; on a page opened later the buttons look in Drafts.
Pressing again removes the draft if it was never sent; if it was, it may be out, and taking it back needs a connection. A second answer to the same event replaces the first.

### When

- At once, when Post is pressed.
- When the page is opened, looked at again, or the browser says it is connected.
- Chrome on Android: a `sync` event of the worker, also if RSC is closed. Android chooses the time. Other browsers have no such event.
- One at a time, oldest first, for the whole browser. A Web Lock that pages and worker share is held for one draft, not for the round. Whoever sends, opens, deletes or takes back a waiting draft takes it and
  then reads the draft again.
- After 60 seconds without an answer it counts as none; with pictures after 5 minutes. Android may stop a `sync` earlier; the draft then waits for the next time.

A post has the time it went out. Feeds and timelines go by it.

### What the answer means

The JSON has a `code` where the draft does not simply go out.

| Answer | The draft |
|---|---|
| published, or waiting for review | is removed. The page says "Your post is out." with a link; if New is still open, it goes on as today |
| published before, with this number | the same |
| published before, with one of the numbers in `was` | `open`: "It went out before you changed it." with a link to the post. Posting it again is then possible |
| none, 408, 425, 429, 502, 503, 504 | waits; the round stops |
| 401, `other` | waits; the round stops. The login page says so |
| another 5xx; the list of 10 posts for review is full | waits; the next one is tried |
| the response it answers is no longer shown | `open`, without that response, with today's sentence: it goes to the post if sent again |
| `had` (that page is bookmarked already, with words) | `refused`, with today's link to it |
| any other | `refused` with the sentence New shows today; the next one is tried |

Refused while New is open: it stays open with the reason, and the draft is `open`.

After Post without a connection: "Saved in Drafts. It goes out when you're connected." and the window closes. After a share, this stands in place of the form.

### Never twice

`POST /posts` in core takes `once`, a UUID. Migration 53:

```sql
CREATE TABLE posted_once (
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  post_id TEXT,        -- null: it waits for review
  at TEXT NOT NULL,
  PRIMARY KEY (author_id, key)
) WITHOUT ROWID
```

- The row is written in the same transaction as the post, the act or the held post: by `createLocalPost`, by `hold`, and by `createAct` where it adds words to a like there is. `createAct` calls `createLocalPost` for
  a new one, so it does not write it a second time.
- Two requests with one number at the same moment: the second finds the row and is answered like a known number.
- A number that is known is answered before anything else is checked, with 200 and `before: true` and the post's id; the post it replies to may be gone by now.
- `post_id` has no foreign key on purpose: if the post was deleted, a late repetition must not publish it again.
- A refusal writes no row, so the same number can be sent again after a change.
- `GET /me/posted/:key` says whether a number is known, for `/drafts`. Through web it is reached by nobody else.
- `/acts` needs none: the same like twice is one like already.
- MCP, the API and Micropub send none and change nothing.

Pictures are uploaded before the post. What a broken attempt left is removed by the cleanup that exists.

## 5. What could go wrong

- **An old page that never goes away.** Pages always come from the server first; files only by names that change with their content.
- **A broken worker.** The browser asks for `/service-worker.js` at every visit. A release can send one that deletes its stores and unregisters. Drafts are not in those stores. The guide says how.
- **Somebody else at the same device.** §1 and §3: saved pages go with the session; drafts of another account are neither shown nor sent.
- **A stranger's link** can open `/offline?…` or New with an address filled in. Nothing is posted without a press, as `/share` today.
- **A deleted post** can be seen offline until the next visit. That cannot be avoided; the guide says so.

## 6. How it is checked

- **Tests:** the list of pages that may be saved; whose pages; the limits; files of older versions; the table of answers; the order and the lock; moving the old drafts; `once` in all three places, also after
  deletion and for a held post; a wrong member.
- **Chrome, the built version,** with and without a connection: open, read, unopened page, New with pictures, reply, like and undo, share, edit a waiting draft, connection lost right after Post (one post
  only), log out, switch, a new version while offline pages are saved, core down while web answers (nothing saved is lost), back to `/post/…#reply`, no JavaScript. Measured there: how much room the
  pictures take, and how long a `sync` may run.
- **rmdes's phones:** Android with RSC closed when the connection comes back; the iPhone in the app and in Safari. Before the release on localhost, after it on `rsc.rmendes.net` first.

## 7. Documents

`docs/guide/using.md` ("It needs a connection" goes; offline and Drafts come), `docs/guide` for operators (the way back), `MASTER.md` (the line on top, the list), `CLAUDE.md` (what the worker may save, whose, one way out).

## Rev 2: what the review found

Two would have been serious: a restart of core looked like a logout and deleted every saved page; a visitor's offline reply could not go out, or could go out twice. The others are in the text above: one number is asked for before
uploads, a changed draft gets a new number, longer time for pictures, whom a reply answers, files are read out of the page, an address without "Next", the offline page as a redirect, nothing reloads under
somebody who writes, one lock for each draft, the draft of a share, back to an address with `#`, the cookie of `/`, pictures of other sites, codes instead of bare numbers. Approved behaviour did not change.

## Checked in Chrome

Chrome on Linux, the built version, a new profile, 2027-01-01. Not checked: Android, Safari, and that an installed iPhone app has its own storage.

- **Pictures of other sites:** 50 pictures of 34 KB count as 361 MB, about 7 MB each. Chrome adds a random amount to each. That is under 500 MB, so the limit stays 50.
- **A `sync` may run three minutes.** With a server that did not answer, Chrome ended the worker after 184 seconds (180 and its start). Pictures sent by the worker therefore have 170 seconds, as set. The draft waits then, and its number keeps it from going out twice.
  Measure it without DevTools on the worker: they take the limit away.
- **The editor asks for five more files** after `import('carta-md')` and the others have settled, when `Carta` makes its highlighter: the core of Shiki, a light and a dark theme, the grammar for Markdown, and a file of 622 KB with the
  regular expressions (wasm); 680 KB together. So loading the editor beforehand must also make the highlighter. A block of code in another language asks for the file of that language.
- **Back to `/post/x#reply`** without a connection shows that page as it was kept, with the line on top.
