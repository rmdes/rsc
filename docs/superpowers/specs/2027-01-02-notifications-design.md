# Notifications

Step 3b of the full PWA, after [likes and the rest in For you](2027-01-02-for-you-acts-design.md). Design approved by rmdes on 2027-01-02. Rev 1.

A phone or computer says that somebody replied, also while RSC is closed.

**Decided by rmdes:** each person chooses what they are told about · name and first words are shown · bundled by conversation · everything in For you can be told, likes, reposts, bookmarks and event answers only if switched on.
**Not here:** a number on the app's icon; hours of silence (phones have them); notifications by mail; new posts of people one follows; a text in other languages.
Migration **58**. No new package: `node:crypto` has what is needed.

## 1. Settings > Notifications

A new tab after "Interactions", for members. Two parts:

**This device.** "Turn on for this device" asks the browser, and only when pressed. Then "Notifications are on for this device" and "Turn off". Turning on sends one at once, "Notifications are on", so one sees that it works. What stands there otherwise:

| Case | Words |
|---|---|
| Refused | "Your browser does not let this site show notifications. Allow it in the settings of the site, then come back." |
| iPhone or iPad, in the browser | "On an iPhone or iPad this works in the installed app." with a link to Install |
| No `PushManager` or no service worker | "This browser has no notifications from websites." |
| The browser cannot reach its service (Brave, Vivaldi with it switched off) | "Your browser could not turn them on. Some browsers have this switched off in their own settings." |
| No JavaScript | "This needs JavaScript." The choice below works without |

**What to tell you about**, for all devices, a tick each and a Save button: Replies · Mentions · An event I answered changes · Answers to my events · Likes · Reposts and quotes · Bookmarks. The first three are ticked at first.

## 2. Storage (migration 58)

```sql
CREATE TABLE push_devices (
  endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE push_choices (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, kinds TEXT NOT NULL); -- JSON; no row: as at first
CREATE TABLE push_told (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (user_id, key));
```

- **A device belongs to a login** (`session_id`, which `sessionAuth` knows). Nothing is sent once that session is gone: logging out, "log out everywhere", a new password and a deleted account end it, without JavaScript too and whatever the browser does. Switching accounts keeps it. Rows without a session go in the hourly housekeeping.
- The endpoint is the key: turning it on with another account on the same device moves it there.
- At most 10 devices for each member; the oldest goes.
- The key of the site (VAPID, P-256) is made at the first start and kept in the settings, as `bluesky_client_key` is. A new one would make all devices useless, so it is never changed by itself.

## 3. What is told, and when

A worker in core (`core/src/push/`) looks every 30 seconds, and two seconds after a post here (`bus.onNewPost`). It only looks for members who have a device. Without a public address (`config.publicUrl`) there is none.

For each such member it reads the rows of For you **before** they are put together (the inner part of `FOR_YOU_SQL`, exported as a function beside it), which:

- arrived after the device was turned on, and in the last 24 hours;
- are of a kind the member wants;
- arrived after `for_you_seen.seen_at`;
- are not in `push_told`. `key` is the kind and the id of the row; for a changed event also its time, since it may change again. Times of webmentions and network answers move when they are edited or approved, so time alone would tell things twice.

What is found is written to `push_told` first, then sent. So a crash loses one rather than repeating it; it is in For you. Rows older than 30 days go in the housekeeping.

**One notification for each conversation.** Its tag is the root of the conversation for a reply or mention, the post and kind for the rest. The text counts everything not seen with that tag from the last 24 hours, and shows the newest:

| | Title | Text |
|---|---|---|
| Reply | "Jane replied" · "Jane and Marc replied" · "Jane and 3 others replied" | its first words |
| Mention | "Jane mentioned you" | its first words |
| Both in one conversation | "Jane and 2 others wrote to you" | the newest |
| Event changed | "The date or place has changed" · "An event is cancelled" | its name |
| Answer to my event | "Jane answered" · … | the event's name |
| Like, repost, quote, bookmark | "Jane liked your post" · "Jane and 3 others liked your post" · … | the first words of my post; of a quote its own |

First words: plain text, at most 120 characters, cut at a word; "a picture" where there are none. The name is the one For you shows.

**Tapping** opens the reply or mention at its place in the conversation (`/post/<id>`; of an answer from a website or network my post, with its `#`), the event, or my post.

## 4. Sending

`core/src/push/encrypt.ts`, by the standards: RFC 8291 and 8188 (`aes128gcm`, a new key pair and salt for each message, padded to a fixed size of 2,048 bytes, so that its length tells nothing) and RFC 8292 (VAPID, ES256). `sub` is the site's address, no mail address.

- `POST` to the endpoint through `createSafeFetch`: https, no private address, no redirect, 10 seconds. The endpoint comes from a browser, so from a stranger.
- `TTL: 86400`, `Urgency: normal`, `Topic`: a hash of the tag, so that one that still waits at the service is replaced.
- 2xx: done. 404 and 410: the device is deleted. 400, 401, 403, 413: written to the log without the endpoint, not tried again. 429, 5xx and no answer: again after 1, 5 and 15 minutes (`Retry-After` if longer, up to an hour), from memory; after a restart it is lost, and is in For you.
- At most 8 at once, so many devices do not stop anything else.
- The endpoint is a secret address of a device: never in a log or an answer, except to its own browser.

## 5. Browser

`web/src/service-worker/index.ts`:

- **`push`**: reads `{ title, body, tag, url }` and shows it with `/app-icon.png`, `renotify`. A browser takes the right away from a site that shows nothing, so what cannot be read shows "Something new on RSC" and leads to `/for-you`.
- **`notificationclick`**: closes it; an open window of RSC goes there, otherwise a new one opens. Only addresses of this site.
- **`pushsubscriptionchange`**: turns it on anew and tells core.

Settings tells core by form actions of its page (`on`, `off`, `choose`), the worker by `POST /push`, all with the session's cookie. Core: `GET /me/push` (public key, choices), `PUT /me/push/device`, `DELETE /me/push/device`, `PUT /me/push/choices`, for members only, with the usual limits.
`p256dh` must be a point on P-256 and `auth` 16 bytes, `endpoint` an https address of at most 1,000 characters.
Whether this device is on is asked of the browser (`getSubscription`) and of core (`device` in `GET /me/push?endpoint=…` would put it into logs, so it is asked by `POST /me/push/known`). If only the browser has it, for example after a backup was restored or with another login, "Turn on" stands there.

Logging out also unsubscribes the browser (`lib/leave.ts`), within the two seconds it has. If that fails, the server sends nothing all the same.

## 6. Safety and privacy

- Google, Apple and Mozilla see that something came for a device, when, and from which site; not what.
- Whoever has the server's database can send notifications to members' devices, and nothing else: no key of a member is there.
- What is hidden, blocked or taken back before it is sent is not told. What was sent cannot be called back.
- Text and names of strangers are shown by the system as plain text. The address in a notification is always made by core.
- A GET changes nothing.

## 7. Documentation

`using.md`: "Notifications" with turning on, iPhone, choices, what Google and Apple see. `operate.md`: that the server must reach the services (`fcm.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com`), and that a database without its `push_key` needs everybody to turn them on again. `CLAUDE.md`: told from For you only; a device belongs to a session; never log an endpoint. `MASTER.md`: the page.

## 8. Tests

**Automated:** the example of RFC 8291 (appendix A) byte by byte; the signature checked with the public key; each line of §3 (kinds, seen, own, blocked, before turning on, twice, edited, a day old, a crash between writing and sending); each answer of a service in §4; the limits; another account on the device; a session that ended; private addresses;
texts in every form of the table, long and without words; the worker's three events; the page in each case of §1, and without JavaScript.

**In Chrome on a computer:** a service of our own stands in for Google's, decrypts what core sends and hands it to the page's service worker by the DevTools protocol: turning on, showing, replacing, tapping with RSC open and closed, logging out. Once with Google's real service, if headless Chrome allows it.

**By rmdes:** Android with the app closed; several replies at once; likes switched on; the iPhone with the installed app; logging out.
