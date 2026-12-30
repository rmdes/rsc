# Install RSC with Docker

This sets up RSC on your own server with HTTPS. You end up with a running site and an admin account.

On Cloudron, follow [install-cloudron.md](install-cloudron.md) instead.

## What you need

- A server with Docker Engine and Compose v2 (`docker compose version` prints a version)
- `git`, `make` and `openssl`
- A domain whose DNS (A or AAAA) already points at the server
- Ports 80 and 443 free and open to the internet
- For more people than yourself: an SMTP server that can send mail

Core and web may each use up to 512 MB of memory.

## 1. Get the code

```bash
git clone https://github.com/rmdes/rsc.git && cd rsc
```

There are no numbered releases yet. You install the current `main`. Write down the commit you
run (`git rev-parse HEAD`): you need it if you ever go back.

## 2. Create the settings

```bash
make prod-env
```

It asks for three things and writes them to `.env`, with generated secrets:

| Question | Answer |
|---|---|
| Domain | The domain only, for example `rsc.example.com` |
| Admin email | Your own address. The account with this address becomes admin |
| Mailpit password | A password of your choice, to read the site's mail at `/mail` |

Run this once. A second run overwrites `.env` with new secrets, and everyone has to log in again.

If you edit `.env` by hand, put values that contain a `$` in single quotes. Compose cuts them
off otherwise.

## 3. Start it

```bash
make prod-up
```

The first run builds the images. Caddy then requests the HTTPS certificate by itself.
Check the result:

```bash
docker compose -f compose.prod.yaml ps    # four services; core and web say "healthy"
curl -I https://rsc.example.com/healthz   # 200
```

## 4. Become admin

1. Open the site and register with the admin email from step 2.
2. Confirm the address. Until you set up real mail, the message is at
   `https://<your domain>/mail` (user `mail`, password from step 2).
3. Log in. Confirming the address does not do that for you.
4. Open `/admin`. If you see "not found", you are not logged in, the email is not confirmed, or
   it does not match `RSC_ADMIN_EMAIL`.

New people wait for approval by default. Their posts stay hidden until you approve them under
**Admin > Review**. You can change this in **Admin > Settings**.

To change or add admins later, edit `RSC_ADMIN_EMAIL` in `.env` (separate addresses with commas)
and run `make prod-up` again.

## 5. Set up real mail

The bundled Mailpit catches all mail and delivers none. Other people need real mail to confirm
their address, log in by link or reset a password. Add your SMTP server to `.env`:

```bash
RSC_SMTP_URL='smtps://user:password@smtp.example.com:465'
RSC_MAIL_FROM='rsc@example.com'
```

Special characters in the user name or password must be URL-encoded (`@` becomes `%40`).
Then run `make prod-up` and register a second account to test it.

## Next

- [admin.md](admin.md): approve people, connect other sites, stop spam
- [operate.md](operate.md): backups, upgrades and problems. Make your first backup before you
  invite people
- [configuration.md](configuration.md): all settings
