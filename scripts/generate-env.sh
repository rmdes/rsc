#!/usr/bin/env bash
# Generate the production .env for RSC: domain, strong secrets, and the Mailpit
# bcrypt hash.
set -euo pipefail
cd "$(dirname "$0")/.."

# The hash is single-quoted in .env: Compose expands every $ in an unquoted value.
read -rp "Domain (e.g. rsc.example.com): " DOMAIN
read -rp "Admin email (you, for approving people): " ADMIN
read -rsp "Mailpit /mail password: " MP_PW; echo
# Pipe the password via stdin, NOT --plaintext as an argv: a CLI arg is visible
# in `ps`/audit logs to any local user, defeating the silent read above.
HASH="$(printf '%s\n' "$MP_PW" | docker run --rm -i caddy:2-alpine caddy hash-password)"
umask 077 # .env holds AUTH_SECRET/TOKEN/hash — owner-only
cat > .env <<EOF
RSC_DOMAIN=$DOMAIN
RSC_ADMIN_EMAIL=$ADMIN
RSC_AUTH_SECRET=$(openssl rand -hex 32)
RSC_TOKEN=$(openssl rand -hex 32)
MAILPIT_USER=mail
MAILPIT_PASSWORD_HASH='$HASH'
EOF
echo "Wrote .env (chmod 600). Review it, then: docker compose -f compose.prod.yaml up -d --build"
