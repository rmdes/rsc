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

For some versions you can go back and keep newer posts. See
[RUNNING.md](../superpowers/documentation/RUNNING.md#stale-db-warning).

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
| Pages read in an hour | 30 for a member, 5 for someone waiting for approval, 200 for the site |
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

| Limit | |
|---|---|
| Cards tried in a day, for posts from feeds | 50 for a feed, 400 for all feeds |
| Cards tried in a day, for posts written here | 50 for a member, 100 for the site |
| Pages read in an hour from one website | 30 |
| At the same time | 1 |

A page that does not answer is tried once more after ten minutes. For YouTube, RSC asks YouTube's own
preview service instead of the page. A post over a daily limit gets no card, and neither does a post that its feed dates more than two days
back. Eight very busy feeds can use up the 400 of all feeds, and then no other feed gets new cards that
day. Switch cards off for such a feed.

**One-time links:** a visit can use up a link that works only once, for example to log in, confirm or
unsubscribe. RSC cannot recognise them. Switch cards off for private feeds that contain such links.
[How to switch cards off](admin.md#link-cards).

Pictures are kept in the database for 90 days, as JPEGs of 256 × 256. Title and first words stay as long
as the post.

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
