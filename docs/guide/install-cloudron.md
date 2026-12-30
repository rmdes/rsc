# Install RSC on Cloudron

This installs RSC as an app on your own Cloudron. Cloudron takes care of HTTPS, mail and backups.

RSC is not in the Cloudron App Store. You build the image yourself and install it with the
Cloudron command line.

## What you need

- Cloudron 8.0.0 or newer, with admin access
- On your computer: `git`, Docker, and the Cloudron CLI (`npm install -g cloudron`).
  These steps were checked with CLI 9.0.5
- A Docker registry you can push to and your Cloudron can pull from

## 1. Build the image

```bash
git clone https://github.com/rmdes/rsc.git && cd rsc
IMG=<registry>/rsc:$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short=9 HEAD)
docker build -f cloudron/Dockerfile -t $IMG .
docker push $IMG
```

The tag contains the commit, so you can always tell which code a site runs.

## 2. Install

Run this from the root of the repository, where `CloudronManifest.json` is:

```bash
cloudron login my.example.com
cloudron install --image $IMG --location rsc.example.com
```

The address, the mail server, the secrets and federation are set up for you.
Check that `https://rsc.example.com/healthz` answers 200.

## 3. Become admin

Without this step the site has no admin, and nobody can approve new people.

```bash
cloudron exec --app rsc.example.com -- sh -c 'echo you@example.com > /app/data/config/admin_email'
cloudron restart --app rsc.example.com
```

1. Register on the site with that address and confirm it from the mail you receive.
2. Log in. Confirming the address does not do that for you.
3. Open `/admin`. If you see "not found", you are not logged in, the email is not confirmed, or it
   does not match the file.

For several admins, separate the addresses with commas. New people's posts stay hidden until you
approve them under **Admin > Review**. You can change this in **Admin > Settings**.

RSC keeps its own accounts. It does not use Cloudron's users or single sign-on.

## Next

- [admin.md](admin.md): approve people, connect other sites, stop spam
- [operate.md](operate.md): backups, upgrades and problems
- [configuration.md](configuration.md): all settings
