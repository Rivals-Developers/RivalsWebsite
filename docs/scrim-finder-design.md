# Scrim finder: design (Historical)

> **Status: Historical design record.** Parts of the original plan below were changed during implementation (e.g., pickup sides, max 6 open requests, per-offer private `#scrims` threads, no `DISCORD_WEBHOOK_SCRIMS` webhook, no `season_id`). For current behavior, see [PRODUCT.md](../PRODUCT.md), [docs/domain-invariants.md](./domain-invariants.md), and [docs/discord-bot.md#scrim-threads](./discord-bot.md#scrim-threads).

A public `/scrims` page that works as a constant pool of **scrim requests**. A **captain** (team role captain or manager) of a current-season team posts a request with an availability window, map count, optional maps, and a note. Other captains send **scrim offers** naming an exact time inside that window, and the poster accepts one. Accepting turns the request into a **booked scrim**: the Discord bot opens a private thread for the two teams in a new `#scrims` channel and closes it 6 hours after the scrim time. Each new request is announced in Discord through the existing webhook system. Offers are announced through on-site notifications. Requests leave the pool when an offer is accepted, when the poster withdraws them, or when their window ends (filtered at read time, no cron).

> **As built (December 2026), this changes the plan below:**
>
> - Anyone signed in can scrim. Captains and managers of an approved active-season team act as their team; everyone else acts as a pickup side named after them ("Name Team"), because preseason rosters change all the time. Requests and offers carry `team_id` or `profile_id`, and there is no `season_id`.
> - The bot opens a private thread in `#scrims` for **every offer**, not just booked scrims. Both sides chat there and can accept, decline, withdraw or cancel with buttons. The bot posts requests in `#scrims` itself (`DISCORD_SCRIMS_CHANNEL_ID`); there is no webhook and no on-site notification. See `docs/discord-bot.md#scrim-threads`.
> - The calendar view and double-booking warning were dropped.

## Terms

- **Scrim request**: a posted offer by one team to play a practice match, with an availability window and preferences. It stays open until accepted, withdrawn, or past its window. _Avoid:_ listing, ad, post.
- **Scrim offer**: a captain's proposal to play another team's scrim request at an exact time inside its window. The poster accepts one. _Avoid:_ bid, challenge.
- **Booked scrim**: a scrim request with one accepted offer, so it has a fixed time, two teams, and a private bot thread. _Avoid:_ match, fixture. "Match" means league matches in this codebase.
- **Captain**: a team member whose team role is `captain` or `manager`, the existing check in `src/lib/server/teams/membership.ts:130`. _Avoid:_ leader, owner.

## Why

"A page that acts as a constant pool of people asking for scrims or practice matches, and a captain can post a request or try to find one from the ones available." Today teams find scrims by asking around in Discord. The site knows the teams, their captains, and their Discord roles, so it can run the matching and hand off to Discord once a scrim is booked.

## Locked decisions

### 1. Only captains of current-season teams act, on behalf of their team (Q1 → A)

Posting, offering, accepting, withdrawing, and cancelling all require the signed-in user to be a captain or manager of a team in the current season. Every request and offer belongs to a team, so the board can show the team's logo, name, and roster.

- _Rejected B (any signed-in player):_ invites spam, and a request would have nobody accountable or no team to show.
- _Rejected C (also free-agent LFG requests):_ doubles the scope into a separate looking-for-group feature.
- _Accepted cost:_ teams outside the league, and players whose captain is inactive, cannot use it.

### 2. Availability window on the request, exact time on the offer (Q4 → B)

A request has `window_start` and `window_end` (timestamptz). An offer has `proposed_at`, which must fall inside the window. Accepting an offer books `proposed_at` as the scrim time. Times are stored in UTC and displayed in the league time zone (`LEAGUE_TIME_ZONE` in `src/lib`). Showing local time next to it is optional.

- _Rejected A (one fixed start time):_ forces reposting for every slot and gets fewer offers.
- _Rejected C (free text):_ can't be sorted, validated, or expired.

### 3. Booked scrims get a private Discord thread opened by the bot (Q7 → B)

On accept, the bot opens a private thread for the two teams.

- _Rejected A (show captains' Discord names on-site):_ was the simpler recommendation. It was turned down in favour of an actual shared space for both rosters.
- _Rejected C (on-site chat):_ builds a chat product nobody asked for.

### 4. Thread placement and lifecycle (Q9 → A)

- Threads are **private threads in a new `#scrims` text channel**. Forum threads are visible to everyone who can see the forum, which would break Q6's privacy.
- The bot mentions both teams' `teams.discord_role_id` in the opening message. Discord adds mentioned role members to a private thread. A team without a role id gets its captain(s) added by Discord user id (profiles already carry Discord identity, see `src/lib/server/auth/session.ts`).
- The existing sync loop (`runThreadSync` in `src/lib/server/discord-bot/thread-sync.ts`, triggered via `/api/discord/sync`) gains a step that **locks and archives** scrim threads 6 hours after the scrim time. It reuses the existing lock + archive helper (`thread-sync.ts:646`).
- The bot needs the _Create Private Threads_ and _Send Messages in Threads_ permissions in `#scrims`. Channel id goes in config/env next to the other Discord settings.
- _Rejected B (public forum threads):_ shows everyone who scrims whom.
- _Rejected C (never closed by the bot):_ leaves threads open that get reused in confusing ways.

## Routine choices

- **Matching (Q2 → B):** several captains can offer on one request, and the poster accepts one. Accepting declines every other pending offer on that request. A team cannot offer on its own request.
- **Discovery (Q3 → B):** each new request is posted as an embed to a new `scrims` channel in `DISCORD_CHANNELS` (`src/lib/server/discord/config.ts`, env `DISCORD_WEBHOOK_SCRIMS`), linking to `/scrims`. If the env var is missing, the post is skipped quietly, like the other channels. New offers, accepts, declines, and cancellations notify the affected team's captains through the existing on-site notifications (`src/lib/server/notifications`, new `NOTIFICATION_TYPES` entries). No Discord DMs.
- **Leaving the pool (Q5 → A):** a request closes on accept, on withdraw, or when `window_end` passes. Expiry is computed at read time (`status = 'open' and window_end > now()`), with no cron. The Discord request embed is not edited on expiry, because the window it shows already tells readers when it ends.
- **Visibility (Q6 → A):** the board of open requests is public with no login. Offers, booked scrims, and thread links are visible only to the two teams' captains. Server loads must never put private fields in the public payload.
- **Open requests per team (Q8 → B):** at most **3** open (non-expired) requests per team, checked in the create action (count of `status = 'open' and window_end > now()`). A partial unique index can't express "3", so this is a server check.
- **Cancelling a booked scrim (Q10 → A):** either team's captain can cancel on-site. The bot posts a cancellation note in the thread, then locks and archives it. If the request's window is still running, the request goes back to `open` and the old offers stay declined. If the window has ended, it closes. There is no new Discord announcement on reopen.
- **Double-booking (Q11 → B):** when a captain sends an offer or accepts one whose time is within 2 hours of a scrim their team already has booked, show a warning but allow it.
- **Format and maps (Q12 → B):** `map_count` (1–5, required), `maps` (optional `text[]`, each validated against the current season's pool, falling back to `DEFAULT_MAP_POOL` in `src/lib/matches/veto.ts`), and `note` (optional, length-capped free text).
- **Page layout (Q13 → A):** one route, `/scrims`, with a nav item after Matches in `src/lib/components/Header.svelte`. For captains, a "Your team" panel sits at the top:
  - their requests with incoming offers (accept or decline) and a withdraw button,
  - offers they have sent, with their status,
  - booked scrims with time, opponent, thread link, and a cancel button.

  Long lists collapse.

- **Board views:** Timeline (default on wide screens) and List (the only board on phones), switched with `?view=`. Log which view captains open; if Timeline sees little use after a few weeks, delete it. Below the panel is the public board of open requests sorted by `window_start`. Each card shows the team, the window, the map count and maps, the note, and, for captains of other teams, a "Send offer" action. "Post request" opens a dialog. Non-captains see only the board.

## Suggested data model

(Derived from the decisions above. Adjust names to the repo's migration conventions.)

```
scrim_requests
  id uuid pk, team_id fk teams, season_id fk, created_by fk profiles,
  window_start timestamptz, window_end timestamptz (check window_end > window_start),
  map_count smallint check 1..5, maps text[] default '{}', note text,
  status text check in ('open','booked','withdrawn','closed'),
  discord_message_id text null, created_at, updated_at

scrim_offers
  id uuid pk, request_id fk scrim_requests, team_id fk teams, created_by fk profiles,
  proposed_at timestamptz, note text,
  status text check in ('pending','accepted','declined','withdrawn','cancelled'),  -- cancelled: its booking was cancelled
  created_at
  unique (request_id, team_id) where status = 'pending'

scrim_bookings  (or columns on scrim_requests)
  request_id pk fk, offer_id fk, scheduled_at timestamptz,
  discord_thread_id text null, cancelled_at timestamptz null, cancelled_by fk null,
  thread_closed_at timestamptz null
```

Accepting an offer must happen in one transaction (an RPC or a conditional update on `status = 'open'`), so two accepts racing can't both succeed.

## Verified facts

- The team roles `captain` / `manager` exist, and the captain check is at `src/lib/server/teams/membership.ts:130`.
- Discord channels are webhook env vars in `DISCORD_CHANNELS` (`src/lib/server/discord/config.ts`). A missing URL is skipped quietly, and dry-run mode exists.
- The on-site notifications module has `createNotification`, `notifyMany`, and typed `NOTIFICATION_TYPES` (`src/lib/server/notifications/index.ts`).
- The bot already opens and closes match threads in `thread-sync.ts`, driven by `/api/discord/sync`. `teams.discord_role_id` exists (migration `20261125_002_bot_scheduling_threads.sql`).
- `DEFAULT_MAP_POOL` is in `src/lib/matches/veto.ts`. Seasons have map pool modes (`src/lib/seasons`).
- The nav items are in `src/lib/components/Header.svelte`.

## Risks

- **Bot permissions:** private threads need permissions the bot may not have in a new channel. If thread creation fails, the booking should still succeed and the panel should show "thread not created" so the booking isn't lost.
- **Teams without `discord_role_id`:** only captains get added to the thread, and the rest of the roster must be added by hand.
- **Thread close depends on the sync cadence:** if `/api/discord/sync` runs rarely, threads close late. That's harmless but untidy.
- **Accept race:** two accepts at once, or an accept racing a withdraw, must be guarded with a conditional update.
- **Private data leaking into the public load:** the single-page layout mixes public and private data, so keep the captain panel's data in a separate, auth-checked part of the load.
- **Stale Discord embeds:** expired or booked requests still appear in the `#scrims` webhook channel history.
- **Season rollover:** requests are scoped to the current season, and teams from a past season lose access.

## Deferred

None.

## Open threads

None. Possible follow-ups mentioned during the interview: editing the Discord request embed on expiry (would need a scheduler), and Discord DMs to captains for offers (needs a bot with DM permission and per-user Discord ids).
