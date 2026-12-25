#!/usr/bin/env bash
# Dump the public schema (tables, data, policies, functions) and encrypt it.
# Run nightly by .github/workflows/db-backup.yml. Restore steps: docs/backups.md.
#   SUPABASE_DB_URL=... BACKUP_PASSPHRASE=... scripts/backup-encrypted.sh out.dump.gpg
set -euo pipefail
: "${SUPABASE_DB_URL:?is not set}" "${1:?Usage: backup-encrypted.sh <output file>}"
# The file is stored where anyone can download it, so a guessable passphrase is no protection.
if [ "${#BACKUP_PASSPHRASE}" -lt 32 ]; then
  echo "BACKUP_PASSPHRASE must be at least 32 characters. Generate one: openssl rand -base64 32" >&2
  exit 1
fi

# pg_dump must be at least as new as the server (supabase/config.jsonc: major_version).
pg() { docker run --rm -i ${DOCKER_NETWORK:+--network "$DOCKER_NETWORK"} -e SUPABASE_DB_URL postgres:17-alpine "$@"; }
key() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 "$@" 3<<<"$BACKUP_PASSPHRASE"; }
export SUPABASE_DB_URL

# The dump goes straight into the encryption, so the readable copy never touches the disk.
pg sh -c 'pg_dump "$SUPABASE_DB_URL" --format=custom --schema=public --no-owner' |
  key --symmetric --cipher-algo AES256 --output "$1"

# Read it back: a backup that can't be opened, or has no data, must fail here and not on the day it is needed.
# pg_restore stops after the table of contents, so cat reads the rest: otherwise gpg fails on a closed pipe.
tables=$(key --decrypt "$1" | pg sh -c 'pg_restore --list && cat >/dev/null' | grep -c ' TABLE DATA public ')
[ "$tables" -ge 20 ] || { echo "The backup only holds $tables tables" >&2; exit 1; }
echo "Backed up $tables tables ($(du -h "$1" | cut -f1))"
