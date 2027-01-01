# Domain Invariants

Non-obvious business rules enforced across the codebase. Check these before editing the corresponding subsystem.

## 1. League Time Zone (Central Time & DST)

- All database timestamps are stored in **UTC**.
- League times are interpreted and displayed in `LEAGUE_TIME_ZONE` (`America/Chicago`, defined in `src/lib/meta.ts`).
- Always convert wall-clock inputs with `src/lib/central-time.ts` (`centralToUtc`, `parseCentralDateTime`, `centralInputValue`) — never `new Date('YYYY-MM-DDTHH:MM')`, which silently assumes the server/browser local zone.
- `centralToUtc` applies the offset calculation **twice** to stay accurate across spring/fall DST transitions; `parseCentralDateTime` rejects invalid/nonexistent spring-forward wall-clock times.

## 2. Riot Identity, PUUID Registry & Claim/Relink

- `src/lib/server/players/riot-identities.ts` automatically records every PUUID seen in match imports into `riot_accounts`.
- **Linking is an explicit admin action, never an import side effect:** `upsertRiotIdentities` refreshes `last_seen_at` and latest name/tag, but leaves `profile_id` untouched so unowned PUUIDs wait in the admin review queue (`/admin/riot-identities`).
- Once linked, stats and history follow the PUUID across Riot name/tag renames.
- `src/lib/server/players/claim-relink.ts` only relinks claimed stats to a profile when the identity index agrees, preventing accidental stat theft across shared or reused handles.
- Roster slots link automatically only by Riot account, never by display name. Captain and manager slots grant team permissions, so they never link automatically: an admin confirms them at `/admin/riot-identities`.

## 3. Signup Score & Performance Model

- Stored signup score (`player_signups.computed_value`) combines rank + historical league performance (`src/lib/signups/formula.ts`, `src/lib/server/signups/performance.ts`).
- A season's ratings look back on the two most recent **finished** Rivals seasons before it that have stats (`src/lib/server/signups/performance-seasons.ts`): the latest at weight 1, the one before at 0.5. Season codes must stay `rivals<number>`, and a season whose `ends_on` is today or later does not count yet. This rolls forward on its own. The model is cached for 10 minutes; `clearPerformanceCache()` drops it after stat relinks.
- `manual_adjustment` and `manual_value_override` sit on top of `computed_value` and must not be overwritten by score recalculation scripts.
- `high_cap_override` decides whether a player counts toward the Immortal-level limit (`true` always, `false` never, `null` by `highCapReason`). A manual adjustment changes the rating only, never who counts.

## 4. Scrim Finder & Unified Move Path

- **Limits (`src/lib/scrims/input.ts`):** `MAX_OPEN_REQUESTS = 6` per side, `MAX_MAPS = 10`, `MAX_WINDOW_MS = 12h`, `MAX_ADVANCE_MS = 14 days`.
- **Sides (`src/lib/server/scrims/sides.ts`):** anyone signed in can scrim. Captains/managers of an approved current team act as their team (`team_id`); everyone else's rows are stored under them (`profile_id`). A `profile_id` row **belongs to the league team its player is on now** (`ownerOf`) and shows as that team; a player on no team is a **pickup side** named `"<Name> Team"`. The whole team sees its rows; only its captains/managers, or the player who made one, can change it (`manages`).
- **Current teams (`currentTeamSeasons`):** a team counts from the moment it is approved, before its season is marked active: the running league season first, then the next one. `/subs` uses the same rule.
- **Overlap protection (`src/lib/server/scrims/overlap.ts`):** a side cannot post a window that overlaps one of its own open requests or booked scrims, including its teammates'.
- **Single move path (`src/lib/server/scrims/moves.ts`):** both the `/scrims` web actions and Discord `#scrims` thread buttons call the same atomic move functions, so state transitions, limits, and thread status stay consistent.
- **Privacy:** open requests on `/scrims` are public without login; offers, booked scrims, chat, and thread links are private to the two participating sides (and admins). Never leak private fields into the public board payload.
- **Chat transport (`docs/discord-bot.md#website-chat-on-vercel`):** production Vercel polls the Discord thread (2s cadence while active, pauses after 1m idle) because serverless functions cannot hold a persistent Discord Gateway socket; local dev may use the Gateway (`src/lib/server/scrims/live-chat.ts`) for instant updates.

## 5. VCT Map Veto

- Pure VCT sequences for BO1, BO3, and BO5 live in `src/lib/matches/veto.ts`.
- Pools larger than 7 maps prepend alternating leading bans ending with Team B so the standard 7-map ending is preserved; pools smaller than 7 drop leading bans down to the format minimum (BO1: 1, BO3: 3, BO5: 5).
- Live updates use Supabase Realtime **Broadcast** invalidation triggers + optimistic revision compare-and-set (`src/lib/server/matches/veto.ts`). Changing a match's format, teams, or season clears the veto run and requires a fresh ready check and coin flip.
- Completed site runs render structured history; legacy `metadata.map_vetoes` text is only shown as a fallback when no site run exists.

## 6. Rate Limiting

- `src/hooks.server.ts` applies `enforceLocalRateLimit` (`src/lib/server/rate-limit.ts`) as a blanket per-instance ceiling across `/api/*` (except `/api/discord/interactions`, which is ed25519-signed). Because it is in-memory per Vercel serverless instance, treat it as a coarse abuse ceiling, not an exact global counter.
- Use `enforceRateLimit` (backed by the Postgres `consume_rate_limit` RPC, falling back to local on DB error) for strict per-user or per-action rate limits.

## 7. Rivalsdle

- Rules live in `src/lib/rivalsdle.ts`; the server compares guesses (`src/lib/server/rivalsdle/`). Never send the answer or the pool's clue values to a browser before the game is over: names only.
- The first visitor of a Central day creates that day's row in `rivalsdle_puzzles`, with every player's clue values stored in it. A later stat import must not change a running game, so never recompute a stored day.
- Players with 10 or more career maps can be guessed. A missing value is an unknown clue, never a wrong one, and an answer has at most one.
- Guests play from their browser's storage. Their games don't count toward streaks or points until they log in on the same day.

## 8. Queued Teams

- **Rule (`src/lib/server/teams/queued.ts`):** an approved team is only in the event once it is announced in #team-creation (its first `team_roster_announcements` row). From the season's `starts_on` (Central Time), public pages leave unannounced teams out, along with matches they have yet to play. Before that date every approved team shows. Any new public list of teams must filter with `loadQueuedTeams()`.
- **Exceptions:** admin pages show every team, and admins can open a queued team's page. External events, seasons without a start date, and seasons that started before announcements existed (2026-11-25) are never filtered. Played matches stay visible.

## 9. Predictions

- Rules live in `src/lib/predictions.ts`. Regular season matches only; Swiss, LCQ, Grudge Match and playoff brackets are pick'ems (`src/lib/rolling-pickems.ts`, `src/lib/pickems.ts`), and the two never share a leaderboard.
- Everyone starts with 1,000 points and gets 100 more each league week until the regular season ends. Nothing is paid into an account: `pointsGiven` works it out from the season's dates, so moving those dates changes everyone's points.
- A winner gets `points × whole pool ÷ winning side's pool`, with 100 house points on each side so an untouched match pays 2x. Balances and odds are always computed from `match_predictions` and the real results, so correcting a result corrects every balance.
- Points come back when a match is void, cancelled or a no-show, when the prediction was saved after the match really started, and for a free schedule match added under 24 hours before its start.
- A match deleted or cancelled and posted again within 24 hours (same season, same two teams) keeps its predictions and Swiss/LCQ picks. Database triggers remember it in `removed_matches` and write `metadata.carried_from` on the repost, which then uses the old match's slot key and first posting time. Points are free again in between, so every path that creates a match must call `dropOverspentPredictions`, which drops the predictions people can no longer afford. Assigned matchups are keyed by their teams and need none of this.
- Only the server reads `match_predictions`. Pools and odds are public; who predicted what stays hidden until the match starts, even from admins.
- `save_match_prediction` checks the balance under a lock. Never add or change a row any other way, or two quick saves can spend the same points.
