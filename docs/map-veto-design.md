# In-site VCT-style map veto — design (Historical)

> **Status: Historical design record (implemented).** The VCT sequence engine (`src/lib/matches/veto.ts`), server state machine (`src/lib/server/matches/veto.ts`), BO1 option (`src/lib/admin/options.ts`), and Realtime Broadcast panel are now shipped. See [docs/domain-invariants.md](./domain-invariants.md#5-vct-map-veto) for the current summary.

Every match gets a live map veto on its match page. The two teams' captains take turns banning and picking maps, and choosing sides, in the order VCT uses for BO1, BO3 and BO5. The coin-flip winner chooses who goes first. Admins can act for either team, undo a step or reset the veto. Updates reach the page through Supabase Realtime. The match page displays completed actions directly from the stored run. Discord imports logs only for matches without a site run. Imported or manually entered veto text remains in `map_vetoes`.

## Terms

- **Veto**: the whole ban, pick and side sequence for one match, which decides the maps played and who starts on which side. _Avoid:_ map draft, pick/ban phase.
- **Team A**: a slot in the turn order. The team chosen to go first takes the slot of the first manual turn, which depends on the map pool and match format.
- **Decider**: the one map left after all bans and picks, played last if the series goes the distance. _Avoid:_ tiebreaker map, last map.
- **Side pick**: choosing Attack or Defense to start on a map. It is made by the team that did not pick that map. _Avoid:_ side select.

## Why

> "For each of the matches, I want to include a veto system or a map pick/ban system that can be done in the site, this should be tailored to how VCT does the map picks and bans."

Today the veto happens outside the site, either in a veto bot whose log is pasted in or as shorthand typed in Discord scheduling threads. The site only stores the result as text lines. An earlier interactive veto was removed: `src/lib/matches/veto.ts` is now stubs, but the `match_map_veto_actions` table remains.

## Locked decisions

### 1. Live veto, with admin entry and correction (Q1 → C)

Captains take turns on the match page, and the server enforces the VCT sequence. Admins can enter or correct a veto through the same step validation.

- _Rejected A (live only):_ captains no-show, misclick or veto in Discord anyway, and there would be no repair path.
- _Rejected B (guided entry only):_ it only records a veto done elsewhere, which is not what was asked.

### 2. The coin-flip winner chooses who goes first (Q2 → B)

The ready check triggers the flip. Its winner chooses the team that takes the first manual turn.

- _Rejected A (higher seed):_ early-season standings carry no meaning and ties need a fallback anyway. Playoff seeding could be added later.
- _Rejected C (`team_a` on the match):_ that is arbitrary admin entry order, which isn't fair.
- _Rejected D (admin sets it):_ it puts an admin step on every match.

### 3. A finished veto displays structured history

The match stores the opening pool and format and the ordered actions in `veto_run`. The match page reads structured results such as `Lotus decider · BTS starts Attacker` directly from the actions. Legacy text appears only when there is no site run. Undo or reset leaves any imported or manually entered `metadata.map_vetoes` intact.

### 4. VCT sequences for BO3 and BO5; Team A picks the decider side (Q4 → A)

With 7 maps, the team that did not pick a map picks the side on it:

- **BO3:** A ban, B ban, A pick (B side), B pick (A side), A ban, B ban, decider (A side).
- **BO5:** A ban, B ban, A pick (B side), B pick (A side), A pick (B side), B pick (A side), decider (A side).
- _Rejected A (Team B picks the decider side):_ changed so Team A picks the side after Team B makes the last ban.
- _Rejected C (second coin flip):_ extra randomness for no gain.
- Riot has changed details between years; check against the current VCT global competition rules before shipping if an exact match matters.

### 5. BO1: six alternating bans; Team A picks the side (Q7 → A)

**BO1 (7 maps):** A ban, B ban, A ban, B ban, A ban, B ban, then the remaining map is played and Team A picks the side.

- Team B's last ban effectively chooses the map, so the side goes to Team A to balance it.
- _Rejected B (Team B picks the side):_ Team B would control both the map and the side.
- _Rejected C (four bans, then A picks one of three):_ that isn't the VCT BO1 shape.
- `bestOfOptions` in `src/lib/admin/options.ts` must gain `{ value: '1', label: 'BO1' }`. The DB already allows best_of 1.

### 6. Pools larger than 7 add leading bans (Q13 → B)

Sequence generation is one pure function of `(bestOf, poolSize)`. Each map beyond 7 adds one alternating ban at the **start**, so the VCT ending is unchanged. Implement it as `extra = poolSize - 7` leading bans that alternate and **end with Team B**, followed by the standard 7-map sequence, so bans alternate with no back-to-back turns. So an 8-map BO3 is B ban, then the normal BO3 (A ban, B ban, A pick, …), and a 10-map BO3 opens B, A, B. With an odd number of extra bans Team B gets one more ban than Team A, and the panel says so. A pool smaller than 7 removes leading bans, down to a pool with no bans to remove: BO1 needs 1 map, BO3 needs 3 and BO5 needs 5. Below that the veto is blocked with "Map pool too small for BO<n>".

- _Rejected A (require exactly 7):_ in `competitive` mode the season pool (`seasons.metadata.map_pool`, `src/lib/seasons/mapPool.ts`) only grows, so every veto would break the day a map rotates in.
- _Rejected C (current ranked rotation only):_ the season pool is the league's own decision and must win.

### 7. Live updates via Supabase Realtime

A database trigger broadcasts an empty invalidation signal for approved matches whenever their veto revision changes. The panel refetches the authorized snapshot on a broadcast, on subscription, and when the tab becomes visible. The revision orders both visible and unavailable states, and each command carries the run ID and the revision the viewer confirmed.

## Routine choices

- **Who can act (Q6 → A):** captains and managers, via `isCaptainLike()` in `src/lib/server/teams/membership.ts`. Two people on one team clicking at once is safe because the server rejects a step that is no longer that team's turn or order, backed by a compare-and-set on the match revision.
- **Stalled turns (Q5 → A):** there is no timer. The veto waits, and an admin completes or resets it.
- **When it opens (Q8 → A):** as soon as the match has both teams and is scheduled and approved. Captains can veto any time before the match.
- **Where it lives (Q10 → A):** a panel on `/matches/[id]`. It is interactive while the veto is in progress, then shows the existing finished-veto display and keeps the admin correction controls available until the match closes. Spectators see the in-progress veto read-only.
- **Admin powers (Q11 → A):** an admin can act as either team on the same panel, **Undo last step**, and **Reset veto**, which clears the actions and the coin flip, and re-flips when the veto reopens. Every admin action calls `logAdminAction` with the acting profile.
- **Notifications (Q12 → A):** the bot posts in the match's Discord thread (`src/lib/server/discord-bot/threads.ts`) when the veto opens, with the coin-flip result and a link, and again when it completes, with the final veto. There are no per-turn pings.
- **Captain report (Q14 → A):** `MatchReportPanel` hides its free-text veto box when the match has a completed site veto, and shows it otherwise.
- **Match changes:** a change to the format, either team, or the season clears the run and requires a fresh ready check and coin flip. A reschedule keeps the veto; clearing the time pauses it until a new one is set.

## Verified facts

- The earlier `match_map_veto_actions` table remains available for historical data. New runs use the match row so configuration edits and veto commands share a commit boundary.
- The `matches.best_of` check allows 1, 3, 5 and 7. Admin match creation and editing accept 1, 3 and 5.
- The season map pool is `seasons.metadata.map_pool`, with `map_pool_mode` either `custom` or `competitive`. In competitive mode the pool only grows.
- The match page already resolves `map_vetoes` lines to maps with art (`src/routes/matches/[id]/+page.server.ts` around line 383).
- The site has no realtime yet. `NotificationBell` polls every 45s. `@supabase/supabase-js` ^2.93 is installed.

## Risks

- **VCT accuracy:** the decider-side and BO1 side rules come from the interview, not from a checked rulebook. Confirm them against the current VCT rules.
- **Realtime config:** the match trigger uses database Broadcast. Only approved matches emit a signal, and snapshots are loaded through the match endpoint.
- **Race conditions:** two captain clicks, or a captain and an admin acting at once. The revision check plus server-side turn validation rejects the losing write, and the UI must refetch.
- **Unfair leading bans:** with an 8-map pool Team B gets an extra ban and moves first, so "Team A goes first" in the coin-flip message is wrong for odd extras and the copy must say who opens. The panel should show this.
- **Stale veto text:** completion and correction derive their display from the current run. Imported text remains available as a fallback.
- **Discord thread missing:** if the match has no linked thread, the open and complete posts are skipped silently.

## Deferred

None.

## Open threads

- Playoff seeding for Team A was mentioned as a possible future rule (Q2). It would reopen if the league wants the higher seed to get the first ban in playoffs.
- A per-turn timer (Q5) and per-turn notifications (Q12) were rejected for now. They would reopen if stalled vetoes become common.
