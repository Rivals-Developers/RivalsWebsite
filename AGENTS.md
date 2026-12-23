# AGENTS.md

Read [CLAUDE.md](./CLAUDE.md) for the full project guide, architecture map, and conventions.

## Quick Checklist for Agents

- **Verify before finishing:** run `npm run verify` (`svelte-check`, Prettier, ESLint, Vitest, migration tests). Run `npm run build` for config/route/dependency changes.
- **Test it running:** use `npm run sandbox` and sign in at `/auth/dev` for UI, route, API or database changes. Follow "Validate Your Work Locally" in `CLAUDE.md`.
- **Worktrees:** the sandbox needs no `.env`. Copy it from the main checkout only when a task needs real credentials. Never print or commit secret values.
- **Prod safety:** mutating `scripts/*.ts` refuse non-local `SUPABASE_URL` unless `--prod` is explicitly passed. Never run scripts against prod unless asked.
- **Migrations:** create with `npm run db:new <name>`, commit, run `npm run db:check`, then test in the sandbox. Merging to `main` applies them to production; never apply them there yourself. Follow "Database Migrations" in `CLAUDE.md`.
- **Domain rules:** check `docs/domain-invariants.md`, `PRODUCT.md`, and `GLOSSARY.md` before changing scrims, veto, Riot identity, signup scoring, or time handling.
