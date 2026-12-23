# Documentation Index

Start with [CLAUDE.md](../CLAUDE.md) for build/test commands, worktree setup, and coding guardrails.

## Active / Current Docs

| Document                                            | Covers                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [PRODUCT.md](../PRODUCT.md)                         | Product purpose, users, scrim finder capabilities, and brand commitments                         |
| [GLOSSARY.md](../GLOSSARY.md)                       | Canonical league and scrim finder terminology                                                    |
| [docs/domain-invariants.md](./domain-invariants.md) | Business rules that are easy to break (CT/DST, PUUIDs, signup scores, scrims, veto, rate limits) |
| [docs/discord-bot.md](./discord-bot.md)             | Discord scheduled events, match scheduling threads, slash commands, scrim chat                   |
| [docs/backups.md](./backups.md)                     | Nightly encrypted database backups: setup and restore                                            |
| [scripts/README.md](../scripts/README.md)           | Operational scripts, local seeders, `--prod` guard, and historical import stages                 |

## Historical Design Records

These capture original design interviews and rationale. When they disagree with code or the active docs above, the code and active docs win.

- [docs/scrim-finder-design.md](./scrim-finder-design.md) — original scrim finder spec (superseded in several areas; see its "As built" banner and `PRODUCT.md`).
- [docs/map-veto-design.md](./map-veto-design.md) — original VCT map veto spec (now implemented in `src/lib/matches/veto.ts` and `src/lib/server/matches/veto.ts`).
- [docs/map-veto-integration-design.md](./map-veto-integration-design.md) — integration notes for veto + match page + Discord threads.

## Human Runbooks

- [docs/map-veto-captain-test.md](./map-veto-captain-test.md) — usability test script for running captains through the veto UI.
