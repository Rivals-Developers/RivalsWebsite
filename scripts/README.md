# Scripts

Operational utilities, local dev seeders, and historical one-off scripts under `scripts/`. They are not part of the SvelteKit app build — they run under `tsx` using `scripts/tsconfig.json`.

## Environment & Production Write Guard

- Scripts invoked via `npm run ...` pass `--env-file=.env` (except the `*:seed-local` scripts, which read `.env.development.local`).
- **Write safety (`scripts/lib/guard.ts`):** all mutating DB scripts call `assertWriteAllowed(...)`. Writes to local Supabase (`127.0.0.1` / `localhost`) run without extra flags; writes to any non-local `SUPABASE_URL` are **refused unless `--prod` is passed explicitly**.
- Always run without `--apply` first on scripts that support dry-run mode.

## Active Operational & Local Dev Scripts

| Command / Script                         | Purpose                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `npm run storage:seed-local`             | Seed local Supabase storage buckets from `.env` source into `.env.development.local` (refuses non-localhost). |
| `npm run scrims:seed-local`              | Seed local scrim requests & teams into `.env.development.local` (refuses non-localhost).                      |
| `npm run discord:register -- --prod`     | Register Discord slash commands (`scripts/discord-register-commands.ts`; requires `--prod`).                  |
| `npm run discord:sync-ratings`           | Sync `#ratings` channel embed from current signup season (`scripts/sync-ratings.ts`; `--prod` for remote DB). |
| `npm run signups:recalculate`            | Recompute `player_signups.computed_value` (dry-run default; `--apply` + `--prod` for remote).                 |
| `npm run stats:rebuild-player-matches`   | Rebuild `player_match_stats` from map stats (dry-run default; `--apply` + `--prod` for remote).               |
| `npm run db:backup`                      | Export REST snapshot backup of Supabase tables (`scripts/backup-db.ts`).                                      |
| `scripts/dummy-ratings.ts seed \| clean` | Insert or delete dummy signup players for testing `#ratings` (requires `--prod` on non-local DB).             |

## Historical One-Off Repair Scripts

These were written for specific historical backfills and should **not** be re-run routinely (all default to dry-run and require `--apply` + `--prod` on remote DBs):

- `scripts/backfill-map-round-context.ts` — backfill `rounds = 0` rows in `player_match_map_stats`.
- `scripts/round-scheduled-at.ts` — snap historical Riot-imported `matches.scheduled_at` timestamps to quarter-hours.
- `scripts/shrink-storage-logos.ts` — re-encode legacy `team-logos` objects to <=256px WebP with 1-year cache headers.
- `scripts/fix-scheduled-at-central.ts` — **non-idempotent** one-off timezone repair; requires `--apply --force-rerun` (and `--prod` on remote) so it cannot be accidentally re-applied.

## Historical Google Sheets Import Pipeline (`01`–`07`)

One-off pipeline used to import a historical season's matches, leaderboard, and aggregate stats from two Google Sheets workbooks into Supabase:

1. `npm run sheets:fetch` — downloads both workbooks (cached under `scripts/.cache/`, pass `--fresh` to force re-download), writes `scripts/out/wb1.json` and `wb2.json`.
2. `npm run sheets:resolve` — matches sheet team codes/player names against DB rows into `scripts/data/aliases.teams.json` and `aliases.players.json`. Pass `--force` to re-resolve hand-edited entries.
3. `npm run sheets:series` — filters regular season, pairs mirrored rows into `scripts/out/series.json`.
4. `npm run sheets:join` — attaches per-map tabs to each series into `scripts/out/joined.json` (manual overrides in `scripts/data/tab-overrides.json`).
5. `npm run sheets:dry-run` — read-only report written to `scripts/out/dry-run.md`.
6. `npm run sheets:apply` — creates placeholder teams and calls `importCompletedSeries` (supports `--only`, `--limit`, `--rollback`; requires `--prod` on remote DB).
7. `npm run sheets:import-agg` — imports leaderboard and aggregate stats via admin route handlers (supports `--replace-batch`; requires `--prod` on remote DB).

All `sheets:*` scripts accept `--admin <profileId>` to pick which admin profile/auth identity to act as.
