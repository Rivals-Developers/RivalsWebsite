# CLAUDE.md — RivalsWebsite

SvelteKit 2 + Svelte 5 + Tailwind v4 + Supabase + Auth0 PKCE + Discord bot/webhooks site for **Throw City Rivals** (Valorant community league), deployed on Vercel (`@sveltejs/adapter-vercel`).

## Commands

`git push` runs `npm run db:check` and `npm run verify` (`.husky/pre-push`). Feature branches have no remote CI or previews (Dependabot PRs still run CI); a push to `main` runs CI, applies migrations and deploys.

```sh
npm run verify              # lint, check, unit/component and migration tests (cached by Turborepo)
npm run db:check            # new migrations compared with origin/main
npm run sandbox             # whole site on a local Supabase with invented data, no .env needed (see README)
npm run check               # svelte-kit sync && svelte-check
npm run lint                # prettier --check . && eslint .
npm run format              # prettier --write .
npm test                    # Vitest (server + Chromium component tests, single run)
npm run test:unit           # Vitest watch mode (pass -- --run for CI/one-shot)
npm run build               # production Vercel build
npm run test:e2e            # Playwright: signup, scrim, veto and import flows on the sandbox
```

Pin Node 24 (`.nvmrc`, `engines.node >= 24`).

## Validate Your Work Locally

Do every step that applies before handing back:

1. While working, run only the tests for the code you touched: `npx vitest run <path>`. Save `npm run verify` for the end.
2. For a bug fix or new logic, add a test that fails without your change.
3. For UI, route, API or database changes, run `npm run sandbox` in the background and try the change in the running site. Open `/auth/dev` and sign in as each role it affects (player, captain, admin). Check mobile width for UI changes.
4. For a schema change, follow [Database Migrations](#database-migrations).
5. Finish with `npm run verify`. Add `npm run build` for config, route or dependency changes, and `npm run test:e2e` for full user flows. Local lint skips type information, so after changing a component's props also run `CI=1 npx eslint <files>`; otherwise CI on `main` is the first to report unused ones.

Report what you ran, what you saw and what you could not check. If the sandbox can't start (it needs Docker and `psql`), say so. Never test against production instead.

All worktrees share one local database. If the sandbox asks for `npm run sandbox:reset`, ask the user first: it deletes everything in the local database and storage. If port 5173 is taken, pass another: `npm run sandbox -- --port 5174`.

Other agents may be using that database right now:

- Don't run `supabase stop` unless the user asks. It breaks every other session's sandbox and e2e run.
- Run one `npm run test:e2e` at a time across all worktrees. If port 5185 is in use (`lsof -iTCP:5185 -sTCP:LISTEN`), wait for that run to finish.

## Database Migrations

Any change to tables, columns, policies, grants, functions or triggers needs a migration:

1. Create the file with `npm run db:new <name>`. Don't name it by hand.
2. Write plain SQL. Leave out `BEGIN`/`COMMIT` (the runner adds the transaction) and psql `\` commands. Put a `CONCURRENTLY` statement in a file of its own.
3. For a new `public` table, enable RLS in the same file, then add policies or revoke `anon` and `authenticated`. Server code uses `service_role`, which bypasses RLS.
4. Keep it compatible with the code that is live now. The deploy and the migration run separately, so either can finish first. Add new columns or tables first; drop or rename old ones in a later PR, once nothing uses them.
5. Commit the file, then run `npm run db:check`. It only sees committed files, so an uncommitted migration is silently skipped.
6. If existing rows could make it fail or change (a unique, foreign key, check or `NOT NULL` rule, a type change, a backfill, a delete), write a read-only `SELECT` that counts the affected rows and give it to the user to run on production before merging. The sandbox has production's structure but invented data, so it can't catch this.
7. Run `npm run sandbox`, which applies pending migrations locally, and test the feature that uses the change. If you edit a migration the sandbox already applied, it needs a reset to pick up the edit.

Write the migration first, then let the sandbox apply it. Don't change the local database by hand and copy the change into a file afterwards.

Merging to `main` applies the migration to production. Never apply one yourself: no `supabase db push`, no SQL editor and no `apply-migrations.mjs` against a remote database (it refuses outside GitHub Actions), even where older docs say to. Never edit a migration that is on `main`; add a new one. Tell the user when your change includes a migration, and whether it deletes or rewrites data.

## Worktrees & Environment

- `.env` holds shared/production credentials (used by `tsx --env-file=.env` scripts). Keep it `chmod 600`.
- `.env.development.local` holds local development overrides (local Supabase on `127.0.0.1:54321`, `DISCORD_DRY_RUN=1`).
- New git worktrees start without `.env*` files. Use `npm run sandbox`, which needs none. Copy `.env` from the main checkout only when a task needs real credentials; see `.env.example` for every key.
- `src/lib/supabase/admin.ts` and `src/lib/supabase/realtime.ts` lazily fail fast if Supabase env vars are missing — never silently default back to localhost.
- **Script safety:** mutating scripts in `scripts/` use `assertWriteAllowed` (`scripts/lib/guard.ts`). Localhost targets run freely; remote/prod writes require passing `--prod` explicitly. Dry-run first whenever `--apply` is supported.

## Repo Map

- `src/routes/` — public SvelteKit pages, `src/routes/admin/` management views, `src/routes/api/` endpoints, `src/routes/auth/` Auth0 PKCE flow, `src/routes/og/` Satori OG cards.
- `src/lib/components/` — shared Svelte 5 UI components.
- `src/lib/server/` — server-only domain logic (auth, discord, discord-bot, discord-events, matches, players, records, riot, scrims, seasons, signups, stats, teams).
- `src/lib/` — shared pure logic and formatters (`central-time.ts`, `pickems.ts`, `matches/veto.ts`, `scrims/*`, `format/*`).
- `supabase/migrations/` — **append-only** SQL migrations (never edit applied migrations; use expand-and-contract).
- `scripts/` — operational/seed scripts and historical import tools (see `scripts/README.md`).

## Code Conventions & Guardrails

- **Svelte 5 runes only:** use `$props`, `$state`, `$derived`, `$effect`, snippets, and `SvelteSet`/`SvelteMap` from `svelte/reactivity`. Never introduce Svelte 4 syntax (`export let`, `$:`, `createEventDispatcher`, `<slot>`).
- **Client/server boundary:** `.svelte` files may only import from `#lib/server/*` using `import type`.
- **Internal links:** use `resolve()` from `$app/paths` for typed routes; lint does not enforce it (the app has no base path).
- **Admin routes:** every `/api/admin/*` handler must call `requireAdmin(locals.user)` (`src/lib/server/auth/profile.ts`) — `src/hooks.server.ts` does not enforce admin globally.
- **Errors:** use SvelteKit `error(status, message)` consistently in API handlers and server loads.
- **Time zones:** store timestamps in UTC; convert and display league times in Central Time (`LEAGUE_TIME_ZONE`) using `src/lib/central-time.ts`.
- **Database RLS:** every new `public` table must enable RLS and define explicit policies or revoke anon/authenticated grants in the same migration.
- **Local Supabase:** `supabase/config.jsonc` intentionally disables auto-migrations and `seed.sql` (`npm run sandbox` builds the local DB from `supabase/sandbox/`; `npm run sandbox:reset` deletes it, so ask first).

## Where to Read More

- `docs/README.md` — index of active vs historical docs.
- `docs/domain-invariants.md` — Central Time DST, Riot PUUID registry, signup score weights, scrims, map veto, and rate limiting rules.
- `docs/discord-bot.md` — Discord events, scheduling threads, slash commands, and scrim threads.
- `PRODUCT.md` & `GLOSSARY.md` — product context and canonical domain terminology.
- `scripts/README.md` — operational vs historical scripts and safety flags.
