# RSC on Cloudron

Packages RSC (core + web + nginx) as a single Cloudron app. SQLite on
the `localstorage` addon; email via the `sendmail` addon. See the design at
`docs/superpowers/specs/2026-07-18-textcaster-cloudron-design.md`.

To install and run it, see [Install on Cloudron](../docs/guide/install-cloudron.md) and
[Run and maintain RSC](../docs/guide/operate.md). This file is about the package itself.

## Build notes

The CLI (9.x) has no `cloudron build` any more. `cloudron builder build` replaces it
and needs its own `cloudron builder login`; plain Docker does the same with the
registry login this machine already has. Without `--image`, `cloudron update` uploads
the source and builds on the server.

`cloudron install`/`update` read `CloudronManifest.json` from the
current working directory — there's no flag to point them elsewhere — so it
(and `logo.png`, which the manifest's `icon: file://logo.png` resolves
relative to) live at the **repo root**, not in `cloudron/`. Always run every
`cloudron` command from the repo root, and build with `-f cloudron/Dockerfile`
(the Dockerfile's own `COPY` paths assume the whole workspace as build
context, so it stays put alongside `nginx.conf`/`proxy_params`/`start.sh`).

## What it wires automatically

- `CLOUDRON_APP_ORIGIN` → `RSC_PUBLIC_URL` / `RSC_WEB_ORIGIN` / web `ORIGIN`
- SQLite at `/app/data/textcaster.db` (WAL mode)
- `RSC_AUTH_SECRET` + `RSC_TOKEN` generated once into `/app/data/config/` (stable across restarts)
- `sendmail` addon → `RSC_SMTP_URL` (verify / magic-link / reset emails deliver for real)
- Admins: the addresses in `/app/data/config/admin_email`, if that file exists, become `RSC_ADMIN_EMAIL`
- Federation on: WebSub (`self` hub at `/hub`) + rssCloud + push-in
