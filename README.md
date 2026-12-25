# Rivals Website

Site for Throw City Rivals, a Valorant community league: signups, teams, standings, match pages with map veto, scrims, pickems, player stats, articles and admin tools. Built with SvelteKit 3, Svelte 5, Tailwind 4 and Supabase, with Discord login through Auth0, and deployed on Vercel.

## Getting Started

Requires Node 24 (see `.nvmrc`), plus Docker and `psql` for the [sandbox](#sandbox):

```sh
npm ci
npx playwright install chromium # once, for the component and end-to-end tests
npm run sandbox                 # the whole site on a local database, no .env needed
```

To run against your own settings instead, copy `.env.example` to `.env`, put local overrides in `.env.development.local`, and use `npm run dev`. It uses whatever database and Discord webhooks those files name, including production's.

## Testing Changes

```sh
npx vitest run <path>       # only the tests for the code you touched
npm run verify              # lint, types, unit/component tests, migration tests (cached by Turborepo)
npm run test:e2e            # Playwright: signup, scrim, sub, veto and import flows on the sandbox
npm run db:check            # new migrations compared with origin/main (committed files only)
npm run build               # production build, for config, route or dependency changes
```

`verify` covers `npm run lint`, `npm run check` (svelte-check) and `npm test` (Vitest, server and browser component tests), which also run on their own. `npm run format` fixes formatting.

For UI, route, API or database changes, also try the change in the sandbox as each role it affects. Agents follow the full steps in [CLAUDE.md](./CLAUDE.md#validate-your-work-locally).

### End-to-End Tests

`npm run test:e2e` starts its own sandbox on port 5185, so it needs Docker and `psql` too. The tests in `e2e/` cover:

- a player signing up and withdrawing, and admin pages turning away everyone else
- two captains booking a scrim
- a captain asking an available player to sub
- two captains readying up and finishing a map veto
- an admin importing a match result, then deleting the match

They add their own "E2E" teams and players to the shared local database and remove them afterwards. To run one file, use `npm run test:e2e -- e2e/scrim.test.ts`. A failed test leaves a trace in `test-results/`; open it with `npx playwright show-trace <trace.zip>`.

### Pushing And Deploying

`git push` runs `db:check` and `verify` first (`.husky/pre-push`), against your working tree.

Feature branches have no remote CI and no Vercel previews. A push to `main` runs CI (`verify` and the end-to-end tests), applies pending migrations and deploys to Vercel. These run independently, so a CI failure does not stop the deploy. The pre-push hook doesn't run the end-to-end tests, so run them yourself before merging; otherwise CI first reports a broken flow after it is live. When they fail in CI, the run keeps their traces as the `e2e-traces` artifact for a week.

For full contributor/agent conventions, worktree setup, and documentation links, see [CLAUDE.md](./CLAUDE.md) and [docs/README.md](./docs/README.md).

## Sandbox

Test a feature branch against your own copy of the whole site before you merge it:

```sh
npm run sandbox       # start it; also applies this branch's new migrations
npm run sandbox:reset # delete the local database and storage, then rebuild them for this branch
npx supabase@3.7.0 stop # free the memory when you are done; the data is kept
```

It needs Docker and `psql`, and no `.env`. The frontend runs on Vite, and the database, storage and realtime run in a local Supabase, filled with invented teams, matches and players (`supabase/sandbox/seed.sql`). "Log in" opens `/auth/dev`, which lists those players: pick an admin, a captain or a new player, and use two browser profiles to act as both sides of a veto or scrim.

Your `.env` files can't point it at production. Only the Auth0 and HenrikDev keys are read from them, to test real Discord login and Riot lookups. Discord webhook posts are printed in the terminal instead of sent. Features that need the bot (the scrim channel, scheduled events, DMs, slash commands) are off. Cron jobs don't run on their own; call one with `curl -H 'Authorization: Bearer sandbox' localhost:5173/api/cron/<name>`.

If port 5173 is taken, pass another: `npm run sandbox -- --port 5174`.

All worktrees on one machine share one local database. After switching to a branch with different migrations, `npm run sandbox` tells you if you need a reset.

## Database Migrations

Create one with `npm run db:new <name>`, commit it, run `npm run db:check`, then let `npm run sandbox` apply it locally. Merging to `main` applies it to production; never apply one there yourself. Migrations must work with the code that is already live, because the deploy and the migration can finish in either order. The full rules are in [CLAUDE.md](./CLAUDE.md#database-migrations).

Production is backed up every night; see [docs/backups.md](./docs/backups.md) for setup and restore.

## Key Areas

- `src/routes/`: SvelteKit pages and API routes. Public pages live directly under `src/routes`; admin pages live under `src/routes/admin`; API handlers live under `src/routes/api`, including the Vercel cron jobs in `api/cron` and Discord interactions in `api/discord`.
- `src/lib/components/`: shared UI, including the main `Header`, page wrapper components, match veto UI, and admin dashboard tabs.
- `src/lib/server/`: server-only domain logic, such as auth, matches, scrims, signups, stats, teams, the Discord bot and webhooks, error alerts, and the alert for when the Discord sync stops ([docs/discord-bot.md](./docs/discord-bot.md#5-schedule-the-every-minute-run)).
- `src/lib/admin/`: client-side admin API helpers, option lists, and small UI state helpers.
- `src/lib/supabase/`: browser and service-role Supabase clients.
- `src/env.ts`: every environment variable the app reads. Add new ones here and in `.env.example`.
- `e2e/`: Playwright tests.
- `scripts/`: sandbox, migration and operational scripts. See [scripts/README.md](./scripts/README.md).
- `supabase/migrations/`: schema changes. Append-only: never edit one that is on `main`.
- `supabase/sandbox/`: the sandbox's schema snapshot and invented data.
- `supabase/queries/`: one-off/manual SQL utilities for stats aggregation and repair work.

## Auth And Data

Auth is handled by server routes in `src/routes/auth`. `/auth/login` starts the Auth0 PKCE flow, `/auth/callback` exchanges the code and syncs a Supabase profile, and `/auth/logout` clears the session cookie. In the sandbox, `/auth/login` goes to `/auth/dev` instead, which doesn't exist anywhere else.

`src/hooks.server.ts` reads the session cookie for every request and exposes `locals.user`. Page server loads and API routes use `locals.user` plus helpers such as `requireAdmin`. The hook does not protect admin routes, so every `/api/admin/*` handler must call `requireAdmin(locals.user)` itself.

## Imports

Stats imports are centered on `src/lib/components/admin/StatsImport.svelte` and `src/routes/api/admin/stats/+server.ts`. Uploads, rebuilds and match imports are saved by database functions, so each one lands completely or not at all. Match imports are centered on `src/routes/admin/matches-import` and `src/routes/api/admin/matches/import/+server.ts`; imports from Riot match ids or tracker.gg links use `import-riot/+server.ts` next to it.
