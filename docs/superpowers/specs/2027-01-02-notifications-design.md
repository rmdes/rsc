# Notifications

Step 3b of the full PWA, after [likes and the rest in For you](2027-01-02-for-you-acts-design.md). Design approved by rmdes on 2027-01-02. Rev 2, after a review against the code and the standards.

A phone or computer says that somebody replied, also while RSC is closed.

**Decided by rmdes:** each person chooses what they are told about · name and first words are shown · bundled by conversation · everything in For you can be told, likes, reposts, bookmarks and event answers only if switched on.
**Not here:** a number on the app's icon; hours of silence (phones have them); notifications by mail; new posts of people one follows; a text in other languages.
Migration: the next free one when it is built. No new package: `node:crypto` has what is needed.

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

**What to tell you about**, for all devices, a tick each and a Save button: Replies · Mentions · An event I answered changes · Answers to my events · Likes · Reposts · Bookmarks · Something waits for my OK. The first three and the last are ticked at first. What has words (a quote, a like with a few words) belongs to "Mentions", which is called "Mentions and quotes".

## 2. Storage (one migration)

```sql
CREATE TABLE push_devices (
  endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE push_choices (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, kinds TEXT NOT NULL); -- JSON; no row: as at first
CREATE TABLE push_told (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (user_id, key));
```

- **A device belongs to a login** (`session_id`, which `sessionAuth` knows). A session counts while its row exists and its `expiresAt` is later than now. So logging out and a deleted account end it, without JavaScript too and whatever the browser does; switching accounts does not. Rows without such a session go in the hourly housekeeping.
- **Logging in again** makes a new session. So the first page of each browser session, where notifications are allowed and the browser has a subscription, tells core of it; core moves the device to the present session **only if it belonged to the same member**.
- The endpoint is the key: turning it on with another account on the same device moves it there, by a press only.
- At most 10 devices for each member; the oldest goes.
- The key of the site (VAPID, P-256) is made at the first start and kept in the settings, as `bluesky_client_key` is. A new one would make all devices useless, so it is never changed by itself.

## 3. What is told, and when

A worker in core (`core/src/push/`) looks every 30 seconds, and two seconds after a post here (`bus.onNewPost`). It only looks for members who have a device, only for the kinds they chose, and only at what arrived in the last 24 hours, which each part of the query filters by itself: this runs in the process that answers pages. Without a public address (`config.publicUrl`) there is none.

For each such member it reads the rows of `WRITTEN` and `ACTS` **before** they are put together (a function exported beside them), which:

- arrived after the device was turned on, and in the last 24 hours;
- are of a kind the member wants;
- arrived after `for_you_seen.seen_at`;
- are not in `push_told`.

**`key` is what was done, not the row:** for posts, feed items and webmentions the `aboutKey` of their own address with the post of mine, reply and mention being one; for Mastodon and Bluesky post, network, kind and person; for a changed event its id and the time of the change. The same like can come by webmention first and by feed later,
be read anew from a network, or get a new time by an edit or an approval, and is told once.

What is found is written to `push_told` first, then sent. So a crash loses one rather than repeating it; it is in For you. Nothing is sent whose entry cannot be built by the function that builds it for the page. `push_told` is kept as long as the member has a device.

**What waits** (websites and held answers of networks) has the tag `waiting` and leads to `/for-you`. It is told once: not again before For you was seen or nothing waits any more, however many come. So no flood of a stranger rings.

**Accepted:** what may be seen only later (a source that an admin allows, a post shown again) stands in For you at its time of arrival, and is not told if something newer was seen or it is over a day old.

**One notification for each conversation.** Its tag is the root of the conversation for a reply or mention, the post and kind for the rest. The text counts everything not seen with that tag from the last 24 hours, and shows the newest:

| | Title | Text |
|---|---|---|
| Reply | "Jane replied" · "Jane and Marc replied" · "Jane and 3 others replied" | its first words |
| Mention | "Jane mentioned you" | its first words |
| Both in one conversation | "Jane and 2 others wrote to you" | the newest |
| Event changed | "The date or place has changed" · "An event is cancelled" | its name |
| Answer to my event | "Jane answered" · … | the event's name |
| Something waits | "Something is waiting for your OK" | none: a stranger must not write on the phone |
| Like, repost, bookmark | "Jane liked your post" · "Jane and 3 others liked your post" · … | the first words of my post; of a quote its own |

First words: plain text, at most 120 characters, cut at a word; "a picture" where there are none. The name is the one For you shows, cut to 40 characters. If the member has more accounts in that browser, the title ends with "(@handle)": the page says so when it tells core of the device.

Where the browser does not replace by `tag` (Safari, so every iPhone), the older ones of a conversation may stay beside the newest. The worker closes those it finds (`getNotifications`); whether an iPhone does that is tried on the phone and not promised.

**Tapping** opens the reply or mention at its place in the conversation (`/post/<id>`; of an answer from a website or network my post, with its `#`), the event, or my post.

## 4. Sending

`core/src/push/encrypt.ts`, by the standards: RFC 8291 and 8188 (`aes128gcm`, a new key pair and salt for each message, padded to 2,048 bytes, so that its length tells nothing; a longer text is shortened until it fits, never inside a character) and RFC 8292 (VAPID, ES256): `aud` is the origin of the endpoint, `exp` 12 hours ahead, one token for each origin kept as long, as Apple asks for no more than one an hour. `sub` is the site's
address, no mail address; Apple and Mozilla name that as valid, for Google it is tried.

- `POST` to the endpoint through `createSafeFetch`: https, no private address, no redirect, 10 seconds. The endpoint comes from a browser, so from a stranger.
- `TTL: 86400`, `Urgency: normal`, `Topic`: the first 32 characters of the base64url SHA-256 of member and tag (RFC 8030 allows no more), so that one that still waits at the service is replaced.
- 2xx: done. 404 and 410: the device is deleted. 400, 401, 403, 413: written to the log without the endpoint, not tried again. 429, 5xx and no answer: again after 1, 5 and 15 minutes (`Retry-After` if longer, up to an hour), from memory; after a restart it is lost, and is in For you.
- At most 8 at once, so many devices do not stop anything else.
- The endpoint is a secret address of a device: never in a log or an answer, except to its own browser.

## 5. Browser

`web/src/service-worker/index.ts`:

- **`push`**: reads `{ title, body, tag, url }` and shows it with `/app-icon.png`. `renotify` only for replies, mentions and events: a hundred likes of one post ring once. A browser takes the right away from a site that shows nothing, so what cannot be read shows "Something new on RSC" and leads to `/for-you`.
- **`notificationclick`**: closes it, brings an open window of RSC to the front and sends it the address; the page goes there with `goto`, so that what is playing goes on. Without an answer within a second, or without a window, a new one opens. Only addresses of this site.

No `pushsubscriptionchange`: iPhones do not have it, and it would not know which account. What the first page of a browser session tells core covers it.

Settings tells core by form actions of its page (`on`, `off`, `choose`), with the session's cookie. Core: `GET /me/push` (public key, choices), `PUT /me/push/device` (turned on by a press), `POST /me/push/known` (is it mine; moves it to this session), `DELETE /me/push/device`, `PUT /me/push/choices`, for members only. Turning on sends a message, so at most 10 an hour.
`p256dh` must be a point on P-256 and `auth` 16 bytes, `endpoint` an https address of at most 1,000 characters.
Whether this device is on is asked of the browser (`getSubscription`) and then of core (`known`; the endpoint never stands in an address, where logs would have it). If only the browser has it, for example after a backup was restored or with another member, "Turn on" stands there.

A browser has one subscription for the whole site. So only logging out of **all** accounts unsubscribes it (`lib/leave.ts`), within the two seconds it has; logging out of one of several ends that account's device on the server by its session, and the others keep theirs.

## 6. Safety and privacy

- Google, Apple and Mozilla see that something came for a device, when, and from which site; not what.
- Whoever has the server's database can send notifications to members' devices, and nothing else: no key of a member is there.
- What is hidden, blocked or taken back before it is sent is not told. What was sent cannot be called back.
- Text and names of strangers are shown by the system as plain text. The address in a notification is always made by core.
- A GET changes nothing.

## 7. Documentation

`using.md`: "Notifications" with turning on, iPhone, choices, what Google and Apple see. `operate.md`: that the server must reach the services (`fcm.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com`, for Edge `*.notify.windows.com`), and that a database without its `push_key` needs everybody to turn them on again. `CLAUDE.md`: told from For you only; a device belongs to a session; never log an endpoint. `MASTER.md`: the page.

## 8. Tests

**Automated:** the example of RFC 8291 (appendix A) byte by byte; the signature checked with the public key; each line of §3 (kinds, seen, own, blocked, before turning on, edited, a day old, a crash between writing and sending; one like by webmention and then by feed; a reply that also mentions; a person who falls out of a network's list and comes back); each answer of a service in §4; the limits; another account on the device; a session that ended or ran out; logging in again; logging out of one of two; private addresses; the time of one look with 50 members of 2,000 posts;
texts in every form of the table, long and without words; the worker's three events; the page in each case of §1, and without JavaScript.

**In Chrome on a computer:** a service of our own stands in for Google's, decrypts what core sends and hands it to the page's service worker by the DevTools protocol: turning on, showing, replacing, tapping with RSC open (while something plays) and closed, logging out. Once with Google's real service, if headless Chrome allows it.

**By rmdes:** Android with the app closed; several replies at once; likes switched on; the iPhone with the installed app; logging out.
