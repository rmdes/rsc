# Photos from the gallery into New

Step 2 of the full PWA (step 1: [offline](2027-01-01-offline-design.md); sharing a page: [installable](2026-12-31-installable-design.md)).
Design approved by rmdes on 2027-01-02. Rev 3, after two reviews against the code: the photos go straight into a draft (§2), no longer into a store of their own for an hour.

Somebody picks photos in the gallery of an Android phone, presses Share and chooses RSC. New opens as a Photo with them in it,
made smaller on the phone. It also works without a connection. Nothing goes out before a person presses the button.

**Decided by rmdes:** photos always get a draft of their own; an unfinished post stays in Drafts. The phone takes them, not the server.
**Not in this step:** iPhone (web apps are not in its share menu), videos, HEIC, adding to an unfinished post, one post for each photo.
No migration, no new package.

## 1. The way in

`manifest.webmanifest`:

```json
"share_target": {
  "action": "/share", "method": "POST", "enctype": "multipart/form-data",
  "params": { "title": "title", "text": "text", "url": "url",
    "files": [{ "name": "pictures", "accept": ["image/jpeg", "image/png", "image/webp", "image/gif"] }] }
}
```

A manifest has one `share_target`, and files need POST, so pages and text come by POST too. Chrome renews an installed app a day or two
after it was opened, so **`GET /share` stays as it is**: for apps not renewed yet, and for the iPhone's Shortcut. `id`, `start_url` and `scope` do not change.

**The service worker takes the POST** (path `/share`, own origin, `opensPage`) and always answers with a 303:

| In the form | Leads to |
|---|---|
| Pictures | A draft is made (§2); `/share?draft=<id>` |
| An address, no pictures | `/share?url=<address>` |
| Text, no pictures | `/new?type=note&shared=1&text=<text>`, cut to what fits, with `cut=1` if it was. Not through `/share`, which would look for an address in the cut text |
| Nothing it can use, or the draft could not be kept | `/new?shared=1&lost=1`, and `text` if there was any, cut in the same way |

- Address or text is decided by `shareIn` on the whole form, before anything is cut, so an address is never cut in two.
  `fitting` moves from the route to `lib/share.ts` for both.
- A field for files that is empty (no name, 0 bytes) is no file.
- From there on everything is as for a page: the browser opens that address through the worker, and without an answer `offlineAt` makes `/offline?…` of it.

**Without a worker** (somebody cleared the browser's data) the POST reaches the server. SvelteKit refuses a form whose `Origin` is not its
own, and nginx more than 12 MB. So the front answers before either, in `cloudron/nginx.conf` and `Caddyfile`: **POST `/share` → 303 `/new?shared=1&lost=1`**.
In nginx: a `location = /share` with `client_max_body_size 0`, `absolute_redirect off` and a `return` for POST; GET goes on to web. Measured
with the nginx of our image: a form of 60 MB and one with `Origin: null` both got the 303; without `absolute_redirect off` the address names the inner port.
In dev the worker does nothing and there is no such rule: sharing files is tried with the built app.

## 2. The draft

The worker makes it, in the store it already uses for sending (`idb`, `lib/drafts.ts`), in one transaction with its pictures:

```ts
newDraft('', { type: 'photo', shared: true, content: words, why })   // state 'open'
```

- **Nobody's ('')** at first. The next page that opens gives a draft of '' to whoever is logged in, as today (`drafts.begin`), before New looks for it. The worker need not guess who that is.
- **words:** `text`, then `url` on a line of its own if `text` does not hold it. Whole, never cut: they are in no address. `title` is left out: galleries put file names there.
- **pictures:** each made smaller in the worker, one after the other, so that the memory holds one large photo at a time. The first 11 are kept: 10 is the most a site can allow (`PICTURE_LIMITS.perPost.max`), and one more
  lets `PictureFields` say that there were too many (§3).
  No full-size photo is ever kept, so none can be sent.
- **shrink** (`lib/shrink.ts`) gets its work split: `smaller(file): Promise<File | null>`, null if the browser cannot read it, which draws on an `OffscreenCanvas` where there is no `document`; and `shrink`, which
  gives the file back unchanged for null, as today. The worker leaves out what is null.
- **why** says what could not be read: "1 picture could not be read." (or the number). `/new` and Drafts show it already; the window's `fill` must show it too. If none could be read: no draft, `lost`.
- Afterwards `rsc:drafts` tells open pages to read the list anew.

Measured in Chrome 150 on a desktop computer, in a service worker, with photos of 12 megapixels and 6.2 MB each: 0.09 s and 0.5 MB each; four 0.4 s, ten 1.0 s in all, reading the form included.

What follows from it being an ordinary draft, without new code: it outlives a reload, logging in, a closed RSC and a lost connection; switching accounts keeps it; logging out deletes it after the question; it goes out only after a press,
as only `waiting` drafts are sent; a second share makes a second draft and the first stays. It also stays in Drafts if somebody shares photos and then does nothing with them.

## 3. New

**`GET /share?draft=<id>`** (a UUID, anything else is ignored), looked at before `shareIn`: with a session 303 to `/new?type=photo&shared=1&draft=<id>`. Without one, `keepAfter('/share?', draft=<id>)` and `/login`, as for a
page; the line there becomes "Log in first. What you shared then opens in New." If logging in takes longer than that cookie lives (10 minutes), the draft is in Drafts.

**`/new`** opens that draft, where today it asks `sessionStorage` which one it had: the id in the address wins, or a page opened before logging in would bring back its empty draft. The place is `share:draft:<id>`. `mark` carries `draft` along, so type links keep it.
Above the form, as long as it is that draft: "This was shared to RSC." (In the window until the first change, which takes the mark off the draft there.)
A draft in an address is opened only if it is `open` or `refused`. **One that waits is left waiting**, or a reload would take it out of the queue. If it waits, was sent or was deleted, New is empty and says nothing: it was not lost.
With `draft` and no valid session, `/new` does as for `to`: it keeps the way back and says "Log in first", before it looks at the types. Guests and people without an account see what `/new` says to them today; the draft stays in Drafts.

**Offline:** `offlineAt` gives `/offline?type=photo&draft=<id>`, `Ask` gets `{ draft: string }`, and the New window opens first and then brings the draft in as from its list (`bring`). The state is looked at after
`drafts` has begun and before `take`, which would make a waiting one `open`. What was asked also waits while `drafts.busy`, or it would be dropped. If who this is may not post, `/offline` says as today to log in when
connected, and "Your pictures are in Drafts when you have logged in."

`offlineAt`, `/offline` and `Ask` pass `cut` on too, and the window says what `/new` says: the worker has cut the text before, so its end would be missing without a word.

**`lost`** (in `/new`, and passed on in the same way): "What you shared did not arrive. Add it here." Type Note, since nobody knows what it was. A link by a stranger can show that sentence and nothing else.

**More than this site allows.** The worker does not know the limit. `PictureFields` begins with at most `perPost` of a draft's pictures, says "At most 4 pictures in one post." as it does today, and tells the draft. This holds for every draft.
Where a site has pictures switched off (`perPost` 0, and Photo is offered there all the same), nothing is cut and the draft is not told, or it would be emptied; New says "This site takes no pictures."

The type can be changed in place; what a type does not take stays out of sight, as today. After posting, `/new` leads to `/share/done` and the window to the timeline, both as today.

**Without JavaScript** there is no worker, so no photos arrive this way.

## 4. Safety

- **Nothing is posted** by a share. A form on another site can send pictures to `/share` too, since the worker cannot tell who sent it (tried). It then opens New with a draft, in sight, which says that it was shared. Each takes a whole page to be
  opened, so it cannot be done unseen; frames are left alone. Once 20 shared drafts belong to nobody, which the next page of a member changes, no more are kept: such a site cannot fill the device.
- Names and text are a stranger's: plain text only, never markup. The id is checked before it becomes part of an address.
- Only the smaller copy is kept and sent, and core draws it anew, so the place where a photo was taken is never published.
- A GET still changes nothing on the server.

## 5. Going back to an older version

Phones that were renewed send POST to `/share`. An older version answers that with an error, so sharing does not work until the phone is renewed again. `docs/guide/operate.md` gets one sentence on it.

## 6. Documentation

`docs/guide/using.md`: "Share photos to RSC" under "Share a page to RSC", with the sentence that an app installed before gets it after a day or two, or at once when installed again. CLAUDE.md: the line on
`/share` gains that the worker takes its POST and makes a draft. MASTER.md: the sentences above the form.

## 7. Tests

**Automated** (vitest): the worker's answer for each row of §1; an address at the end of a very long text; other file types, an empty field, more than 11, one or all unreadable, a store that fails;
`GET /share` with `draft`, a bad id, logged out, `cut`; `/new` with a draft, after a reload, and with one that waits or is gone; `offlineAt` and the window for `draft`, `lost` and `cut`; the limit in `PictureFields`, also 0; the manifest. The tests of `GET /share`
today stay as they are, but for the line on the login page.

**In Chrome, with the built app and a form that posts to `/share`** as Android does: four photos of 12 megapixels; 15 photos; a photo with words and a link; a page alone; offline, then connected again, arriving once;
logged out, then logged in; a reload after typing; a reload after Post without a connection, and that it still goes out; two shares quickly; an unfinished draft stays; logging out.

**In the image:** the nginx rule with a large form, and GET `/share` as before. The Caddy rule in its own image.

**By rmdes on the phone:** whether the gallery offers RSC for one photo and for several; speed from Share to New; offline; a page from Chrome still works, before and after the app is renewed; a HEIC photo, if the phone makes them.
