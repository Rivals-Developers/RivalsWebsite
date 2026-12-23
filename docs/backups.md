# Database backups

`.github/workflows/db-backup.yml` dumps the production database every night, encrypts it and keeps it for 30 days as a GitHub Actions artifact. It covers the `public` schema: tables, data, policies and functions. **Uploaded files (logos, article images) are not included.**

## Setup, once

1. Generate a passphrase with `openssl rand -base64 32` and save it in a password manager. Without it the backups can't be opened. The repository is public, so this passphrase is the only thing protecting them.
2. Add it as `BACKUP_PASSPHRASE` in GitHub → **Settings → Environments → Production → Secrets**. `SUPABASE_DB_URL` is already there. It must be a direct or session pooler connection (port 5432), not the transaction pooler (6543).
3. After the workflow is on `main`, open **Actions → Database Backup → Run workflow** and check that it passes.

GitHub emails the person who last edited the schedule when a run fails, and turns schedules off in a public repository after 60 days without activity.

## Restore

Restore into a new, empty database first and check it. Never restore straight over production.

1. Download `db-backup` from the run's page in **Actions** and unzip it.
2. Decrypt it: `gpg --output rivals.dump --decrypt rivals-YYYY-MM-DD.dump.gpg`
3. Load it: `pg_restore --dbname "$NEW_DATABASE_URL" --clean --if-exists --no-owner rivals.dump`
4. Delete `rivals.dump`: it holds everyone's data, unencrypted.

`npm run db:backup` still saves a quick JSON copy on your own machine.
