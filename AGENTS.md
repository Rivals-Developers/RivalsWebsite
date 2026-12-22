# AGENTS.md

Read [CLAUDE.md](./CLAUDE.md) for the full project guide, architecture map, and conventions.

## Quick Checklist for Agents

- **Verify before finishing:** run `npm run verify` (`svelte-check`, Prettier, ESLint, Vitest, migration tests). Run `npm run build` for config/route/dependency changes.
- **Worktrees:** copy `.env` and `.env.development.local` from the main checkout (see `.env.example`). Never print or commit secret values.
- **Prod safety:** mutating `scripts/*.ts` refuse non-local `SUPABASE_URL` unless `--prod` is explicitly passed. Never run scripts against prod unless asked.
- **Migrations:** append-only in `supabase/migrations/`; always enable RLS + policies/grants on new `public` tables.
- **Domain rules:** check `docs/domain-invariants.md`, `PRODUCT.md`, and `GLOSSARY.md` before changing scrims, veto, Riot identity, signup scoring, or time handling.
