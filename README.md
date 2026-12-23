# Rivals Website

SvelteKit app for Throw City Rivals standings, match pages, pickems, player stats, and admin imports.

## Getting Started

Requires Node 24 (see `.nvmrc`). Copy `.env.example` to `.env` (and `.env.development.local` for local Supabase overrides):

```sh
npm ci
npm run dev
```

Useful checks:

```sh
npm run verify              # lint, types, unit/component tests, migration tests (cached by Turborepo)
npm run db:check            # new migrations compared with origin/main
npm run check               # svelte-check
npm run lint                # prettier --check . && eslint .
npm test                    # Vitest (server + browser component tests)
npm run build               # production build
npm run test:e2e            # Playwright: signup, scrim, veto and import flows on the sandbox
```

`git push` runs `verify` and `db:check` first (`.husky/pre-push`), against your working tree. Browser tests need Chromium once: `npx playwright install chromium`.

Feature branches have no remote CI and no Vercel previews. A push to `main` runs CI, applies pending migrations and deploys to Vercel. These run independently, so a CI failure does not stop the deploy.

For full contributor/agent conventions, worktree setup, and documentation links, see [CLAUDE.md](./CLAUDE.md) and [docs/README.md](./docs/README.md).

## Sandbox

Test a feature branch against your own copy of the whole site before you merge it:

```sh
npm run sandbox       # start it; also applies this branch's new migrations
npm run sandbox:reset # delete the local database and storage, then rebuild them for this branch
npx supabase@3.7.0 stop # free the memory when you are done; the data is kept
```

It needs Docker and `psql`, and no `.env`. The frontend runs on Vite, and the database, storage and realtime run in a local Supabase, filled with invented teams, matches and players (`supabase/sandbox/seed.sql`). "Log in" lists those players: pick an admin, a captain or a new player, and use two browser profiles to act as both sides of a veto or scrim.

Your `.env` files can't point it at production. Only the Auth0 and HenrikDev keys are read from them, to test real Discord login and Riot lookups. Discord webhook posts are printed in the terminal instead of sent. Features that need the bot (the scrim channel, scheduled events, DMs, slash commands) are off. Cron jobs don't run on their own; call one with `curl -H 'Authorization: Bearer sandbox' localhost:5173/api/cron/<name>`.

All worktrees on one machine share one local database. After switching to a branch with different migrations, `npm run sandbox` tells you if you need a reset.

## Key Areas

- `src/routes/`: SvelteKit pages and API routes. Public pages live directly under `src/routes`; admin pages live under `src/routes/admin`; API handlers live under `src/routes/api`.
- `src/lib/components/`: shared UI, including the main `Header`, page wrapper components, pickem UI, and admin dashboard tabs.
- `src/lib/server/`: server-only domain helpers for auth/session handling, Supabase profile queries, imports, stats, teams, and pickems.
- `src/lib/admin/`: client-side admin API helpers, option lists, and small UI state helpers.
- `src/lib/supabase/`: browser and service-role Supabase clients.
- `supabase/migrations/`: historical schema changes. Treat as append-only once applied.
- `supabase/queries/`: one-off/manual SQL utilities for stats aggregation and repair work.

## Auth And Data

Auth is handled by server routes in `src/routes/auth`. `/auth/login` starts the Auth0 PKCE flow, `/auth/callback` exchanges the code and syncs a Supabase profile, and `/auth/logout` clears the session cookie.

`src/hooks.server.ts` reads the session cookie for every request and exposes `locals.user`. Page server loads and API routes use `locals.user` plus helpers such as `requireAdmin`.

## Imports

Stats imports are centered on `src/lib/components/admin/StatsImport.svelte` and `src/routes/api/admin/stats/+server.ts`. Match imports are centered on `src/routes/admin/matches-import` and `src/routes/api/admin/matches/import/+server.ts`.

Legacy `/add-stats` routes intentionally redirect to `/admin/stats-import` for old bookmarks.
