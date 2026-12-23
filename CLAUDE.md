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
npm run test:e2e            # Playwright E2E (builds + previews; run when testing full flows)
```

Pin Node 24 (`.nvmrc`, `engines.node >= 24`).

## Worktrees & Environment

- `.env` holds shared/production credentials (used by `tsx --env-file=.env` scripts). Keep it `chmod 600`.
- `.env.development.local` holds local development overrides (local Supabase on `127.0.0.1:54321`, `DISCORD_DRY_RUN=1`).
- New git worktrees start without `.env*` files. Copy them from the main checkout and see `.env.example` for every key.
- `src/lib/supabase/admin.ts` and `src/lib/supabase/client.ts` lazily fail fast if Supabase env vars are missing — never silently default back to localhost.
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
- **Client/server boundary:** `.svelte` files may only import from `$lib/server/*` using `import type`.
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
