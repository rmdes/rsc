# Run and maintain RSC

For people who run an RSC site. Install first: [Docker](install-docker.md) or
[Cloudron](install-cloudron.md).

Docker commands run in the folder with your checkout and `.env`. In the Cloudron commands,
replace `rsc.example.com` with your own address.

## What to keep safe

| | Docker | Cloudron |
|---|---|---|
| Database: accounts, posts, feeds | volume `core-data`, file `/data/textcaster.db` | `/app/data/textcaster.db` |
| Secrets | `.env` | `/app/data/config/` |

Without the original `RSC_AUTH_SECRET`, everyone has to log in again.

## Back up

### Docker

The site can stay online. This makes a complete copy of the live database:

```bash
docker compose -f compose.prod.yaml exec -T core node -e \
  "require('better-sqlite3')('/data/textcaster.db').backup('/data/backup.db').then(() => console.log('ok'))"
docker compose -f compose.prod.yaml cp core:/data/backup.db ./rsc-backup.db
docker compose -f compose.prod.yaml exec -T core rm /data/backup.db
```

Store `rsc-backup.db` and `.env` on another machine. Both contain private data.

Do not copy `textcaster.db` itself while the site runs. Recent changes are in a second file
next to it, and the copy would miss them.

### Cloudron

Cloudron backs up the app on the schedule of your server, and before each update. To make one now:

```bash
cloudron backup create --app rsc.example.com
cloudron backup list --app rsc.example.com
```

## Restore

Everything written after the backup is lost.

### Docker

```bash
docker compose -f compose.prod.yaml stop core web
docker compose -f compose.prod.yaml run --rm -T --no-deps \
  -v "$PWD/rsc-backup.db:/backup.db:ro" core sh -c \
  'rm -f /data/textcaster.db-wal /data/textcaster.db-shm && cp /backup.db /data/textcaster.db'
make prod-up
```

On a new server, first get the code and put your saved `.env` in place. Skip `make prod-env`.

### Cloudron

```bash
cloudron restore --app rsc.example.com --backup <backup id>
```

## Upgrade

Make a backup first. The database is updated when the new version starts.

A database from before August 2026 must be started once with commit `764473e` before upgrading;
RSC refuses to start otherwise and changes nothing.

### Docker

```bash
git rev-parse HEAD      # write this down, in case you go back
git pull
make prod-up
```

### Cloudron

Build and push a new image as in [the install guide](install-cloudron.md#1-build-the-image), then:

```bash
cloudron update --app rsc.example.com --image $IMG
```

## Go back to an older version

An older version refuses to start on a database that a newer one has updated. The log then says
`database is newer than this build`. Restoring the backup from before the upgrade always works:

- **Docker:** `git checkout <old commit>`, then follow [Restore](#restore).
- **Cloudron:** restore the backup that was made before the update.

A version from before offline use (January 2027) leaves the newer service worker in people's browsers, where it no longer notices when somebody logs out. Build that version with the file under
[Offline use](#offline-use) that ends it.

Phones that have learned to share photos send everything they share, also pages, in a way that a version from before that (January 2027) refuses. Sharing to RSC then fails until the phone has read the
older description of the site again, which takes a day or two.

For some versions you can go back and keep newer posts. See
[RUNNING.md](../superpowers/documentation/RUNNING.md#stale-db-warning).

## Offline use

Browsers keep pages and send waiting posts with a service worker, `/service-worker.js`. It always asks your server first, so there is nothing to clear after an upgrade: each browser takes the
new version at its next visit. While you upgrade, people see the pages they had opened, and what they write goes out afterwards.

If a service worker ever does harm, release a version that ends it: put this into `web/src/service-worker/index.ts` and build. Drafts stay on the devices.
Sharing to RSC from a phone's share menu does not work without the service worker.

```ts
import { self } from '$app/service-worker'

self.addEventListener('install', () => void self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil((async () => {
	for (const name of await self.caches.keys()) if (name.startsWith('rsc-')) await self.caches.delete(name)
	await self.registration.unregister()
})()))
```

## Check that it works

| Check | What it tells you |
|---|---|
| `https://<domain>/healthz` answers 200 | The web app runs |
| `https://<domain>/users/rss.xml` answers 200 | Core and the database work |

Point your monitoring at both. `/healthz` alone stays green when core is down.

Logs:

```bash
make prod-logs                                # Docker
cloudron logs --app rsc.example.com -f        # Cloudron
```

## Replies to web pages

Members can [answer any web page](using.md#reply-to-any-web-page). RSC then reads that page once.
There is nothing to configure.

| Limit | |
|---|---|
| Pages read in an hour | 30 for a member |
| At the same time | 1 for a member, 3 for the site |
| Time for one page, with its pictures | 20 seconds |

Over a limit, people can still reply with the address alone.

What was read is kept in the database: title, first words, author, address, and up to two pictures as
JPEGs of 256 × 256. What no reply uses, or no longer uses, is
deleted after about a day. Private addresses are never read. To take a card away, delete the reply
it stands on.

## Link cards

RSC visits the pages that posts and feeds point to and shows a [card](using.md#link-cards) below the
post. The authors of feeds decide which addresses that are. Pages on this site and private addresses
are never read, nor pages for posts that visitors cannot see.

RSC reads the page once: its OpenGraph title, description and the address of its picture. For YouTube it
asks YouTube's own preview service instead. It reads one page after the other, at most 60 in an hour from
one website; the rest wait. A page that does not answer is tried once more after ten minutes. Posts that a
feed dates more than two days back get none.

The picture is not stored: the visitor's browser loads it from its own site, like the pictures inside
posts of feeds.

**One-time links:** a visit can use up a link that works only once, for example to log in, confirm or
unsubscribe. RSC cannot recognise them. Switch cards off for private feeds that contain such links.
[How to switch cards off](admin.md#link-cards).

## Copies on Mastodon and Bluesky

Members can [connect their own accounts](using.md#copies-on-mastodon-and-bluesky). There is nothing to
configure, but the site needs its public address, `RSC_PUBLIC_URL`, with HTTPS: both networks send people back
to it, and Bluesky reads `/bluesky-client.json` there. Keep that address: after a move to another one,
members connect again.

The access keys are stored encrypted. What opens them is only in a cookie of the member's browser, so a stolen
backup or database opens nobody's account. It still shows who is connected to which account. Somebody who
controls the running server can catch these cookies while members use the site. After a break-in, tell your members to
disconnect under **Settings > Other networks**, or to remove RSC in the settings of the other network.

RSC reads likes, shares and answers to the copies from the public pages of both networks, without a login: first after five
minutes, then less and less often, at most once a day, for 30 days. It keeps at most 200 answers and
100 names of likes and of shares for each copy.

A copy that gets no answer is tried again after 1, 5 and 15 minutes. After a restart RSC stops trying, and
the member sees **Try again**.

## Problems

**There is no HTTPS certificate (Docker).** Look at
`docker compose -f compose.prod.yaml logs caddy`. The usual causes are DNS that does not point at
this server yet, and closed ports 80 or 443.

**The `/mail` password is refused (Docker).** Look at `MAILPIT_PASSWORD_HASH` in `.env`. It must be
in single quotes. Versions before December 2026 wrote it without them. Add the quotes and run
`make prod-up`.

**`/admin` says "not found".** Log in first. Then check that your address is confirmed and is the
one in `RSC_ADMIN_EMAIL` (Docker) or `/app/data/config/admin_email` (Cloudron). Restart after a
change: `make prod-up` or `cloudron restart --app rsc.example.com`.

**Somebody's posts do not appear.** The person is probably waiting for approval under
**Admin > Review**.

**People receive no mail.** On Docker, mail stays in Mailpit until you set `RSC_SMTP_URL`. If you
did, look for errors in the log of core.

**A feed brings no posts.** Open it under **Admin > Feeds**: the reason stands under its address, and
each attempt is listed under *Technical details*, *Run history*. Some sites, and services such as
Cloudflare that stand in front of them, refuse automated readers. Only the owner of the site can
change that. RSC says who it is with every request: `Mozilla/5.0 (compatible; RSC/0.1;
+https://github.com/rmdes/rsc)`.

**Another RSC site is missing from the *federated* tab.** Add it under
[**Admin > Instances**](admin.md#connect-other-rsc-sites).

**Spam.** See [Stop spam](admin.md#stop-spam).
