# Settings

What the site's admins can change while it runs is under **Admin > Settings**, described in
[admin.md](admin.md). This page lists the settings of the server.

## Where to set them

**Docker:** in `.env`, then run `make prod-up`. Only the settings marked *Docker* below are passed on.
To use another one, add it to `core` > `environment` in `compose.prod.yaml`.

**Cloudron:** most are set for you. Admins are in the file `/app/data/config/admin_email`, see
[the install guide](install-cloudron.md#3-become-admin). Set the others with
`cloudron env set --app rsc.example.com NAME=value`. Those marked *fixed* are overwritten at each start.

**Development:** in `core/.env`, see
[RUNNING.md](../superpowers/documentation/RUNNING.md#install-and-seed-env-files).

RSC does not start with an invalid value. The log names the setting.

## Addresses and secrets

| Setting | Default | What it does | Docker | Cloudron |
|---|---|---|---|---|
| `RSC_DOMAIN` | none, required | Your domain. The two addresses below follow from it | Docker | not used |
| `RSC_PUBLIC_URL` | none | Public address of the site. Needed for federation, mentions and webmentions | from the domain | fixed |
| `RSC_WEB_ORIGIN` | `http://localhost:5173` | Address people use in the browser. Must be exact, or logins are refused | from the domain | fixed |
| `RSC_AUTH_SECRET` | none, required | Signs logins. Changing it logs everyone out | Docker | fixed, made once |
| `RSC_TOKEN` | none, required | Lets a script connect other sites (`POST /ops/sources/federation`). It can do nothing else | Docker | fixed, made once |
| `RSC_ADMIN_EMAIL` | none | Admins, separated by commas. Counts once the address is confirmed | Docker | the file above |

## Mail

| Setting | Default | What it does | Docker | Cloudron |
|---|---|---|---|---|
| `RSC_SMTP_URL` | none | Mail server: `smtps://user:password@host:465` or `smtp://host:port`. Without it nobody can register | Docker, Mailpit by default | fixed |
| `RSC_MAIL_FROM` | `rsc@<your domain>` | Sender of the site's mail | Docker | fixed |
| `MAILPIT_USER`, `MAILPIT_PASSWORD_HASH` | made by `make prod-env` | Login for `/mail` | Docker | not used |

## Federation

| Setting | Default | What it does | Docker | Cloudron |
|---|---|---|---|---|
| `RSC_WEBSUB` | `off` | Tells followers about new posts at once. `self` uses the built-in hub, an address uses another hub | Docker, `self` | fixed, `self` |
| `RSC_RSSCLOUD` | `off` | The same for rssCloud: `on` or `off` | Docker, `on` | fixed, `on` |
| `RSC_PUSH_IN` | `on` | Receives new posts at once from feeds that offer it | Docker, `on` | fixed, `on` |

## Fetching feeds

| Setting | Default | What it does |
|---|---|---|
| `RSC_INGEST_CYCLE_MINUTES` | `30` | Every feed is fetched about once in this time |
| `RSC_POLL_SECONDS` | `60` | How often RSC looks which feeds are due |
| `RSC_INGEST_CONCURRENCY` | `8` | Feeds fetched at the same time |
| `RSC_INGEST_MAX_PER_HOST` | `2` | Of those, from one server |

## Cleaning up

| Setting | Default | What it does |
|---|---|---|
| `RSC_ANON_TTL_DAYS` | `7` | Guests who were away this long are deleted, with their posts |
| `RSC_UNVERIFIED_TTL_DAYS` | `7` | Accounts whose address was not confirmed in this time are deleted |

## Rarely needed

| Setting | Default | What it does |
|---|---|---|
| `RSC_DB` | `./data/rsc.db` | Database file. Fixed on Docker and Cloudron |
| `RSC_PORT` | `8787` | Port of core. Fixed on Cloudron |
| `RSC_MIGRATION_MANIFEST` | none | Only for databases from the first versions of RSC, see [RUNNING.md](../superpowers/documentation/RUNNING.md#legacy-data-conversion) |
| `RSC_AUTH_OPENAPI` | `off` | Development only |
| `CORE_API_URL` | none, required | For the web app: where core is. Set for you on Docker and Cloudron |
| `BODY_SIZE_LIMIT` | `512K` | For the web app: the largest form it accepts. `11M` leaves room for 10 MB of pictures and the longest post. Set for you on Docker and Cloudron |
