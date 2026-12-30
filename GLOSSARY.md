# Glossary

Canonical terms across Throw City Rivals so UI copy, code, and docs stay consistent.

## Scrim Finder

**Captain**:
A team member whose team role is `captain` or `manager` (`isCaptainLike()`). Captains of an approved current-season team act on behalf of their team in the scrim finder and in match map vetoes.
_Avoid_: leader, owner

**Pickup side**:
A non-team scrim side used by any signed-in player who is not acting as a captain/manager of an approved active-season team (displayed as `"<Name> Team"` and keyed by `profile_id` instead of `team_id`).

**Scrim request**:
A side's standing offer to play a practice match, with an availability window, a map count, and optional maps. It stays open until booked, withdrawn, or past its window (up to 6 open requests per side).
_Avoid_: listing, ad, post

**Scrim offer**:
A side's proposal to play another side's **Scrim request** at an exact time inside its window. Every offer opens a private `#scrims` Discord thread for both sides.
_Avoid_: bid, challenge

**Booked scrim**:
A **Scrim request** with one accepted **Scrim offer**, so it has a fixed time and two sides.
_Avoid_: match, fixture ("match" means a league match)

**Scrim lifecycle**:
The allowed moves of a **Scrim request** and its **Scrim offers** (post, edit, offer, accept, decline, withdraw, cancel) shared between the site and Discord buttons (`src/lib/server/scrims/moves.ts`).

**Reopen**:
What happens when a **Booked scrim** is cancelled while its window is still running: the **Scrim request** goes back to open and the old offers stay declined. Once the window has ended it closes instead.

## League & Matches

**Season**:
A league competition cycle (e.g. `rivals4`, `rivals5`) with its own teams, rosters, map pool, standings, pick'ems, and optional signup window.

**Team history**:
A team's past names, tags and logos (`team_identity_changes`, recorded by a trigger once the team is approved) and the seasons it played. A team row belongs to one season, so an admin links a returning team to its earlier row (`teams.continues_team_id`); an unlinked team is a new team.

**Match**:
An official scheduled or completed league series (`BO1`, `BO3`, `BO5`) between two teams in a season. Never use "match" to mean a scrim.

**Prediction**:
Points a member puts on the winner of a regular season match. A win pays out by how everyone's points were split on that match (its **odds**, shown as a multiplier such as `2.40x`). Never "bet" in anything members read.

**Pick'em**:
Picking winners for a fixed score, with no points at stake: the Swiss, LCQ, Grudge Match and playoff brackets.

**Stand-in / Sub**:
A player who fills in for a team in a league match without being a regular starter on that team's roster; tracked via `match_player_subs` overrides and auto-detection.

**Available sub**:
A player on no team this season who listed themselves in the sub finder (`/subs`, `sub_availability`) to be signed as a team's permanent substitute: the weekdays, match start times and roles they can usually play, until a date they chose. **Flex** means any role. Captains and managers compare them with a teammate they would cover for, and can have the bot DM them once per team; an admin then adds them to the roster. Being on a roster, in any role, hides the entry and stops a player making one.
_Avoid_: free agent

**Veto**:
The VCT-style ban, pick, and side-selection sequence for a league match (`src/lib/matches/veto.ts`). Legacy matches without a site run fall back to imported/manual `metadata.map_vetoes` text.
_Avoid_: map draft, pick/ban phase

**Ready check & Coin flip**:
The pre-veto step where both captains confirm readiness on the match page, triggering the server-side coin flip whose winner chooses which team takes the first manual turn.

**Riot account / PUUID**:
A Valorant account tracked in `riot_accounts` by immutable Riot PUUID. Imports automatically observe new PUUIDs as unlinked rows for admin review; once linked to a profile, stats follow the player across Riot ID renames.

**Rivalsdle**:
The daily guess-the-player game (`/rivalsdle`). Everyone gets the same **mystery player** for a Central-time day and six guesses to find them; each guess is compared on six **clues**. Solving earns points toward a monthly leaderboard and keeps a **streak** of days solved in a row.
