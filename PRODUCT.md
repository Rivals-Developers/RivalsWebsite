# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Throw City Rivals is a community Valorant league site. Fans, players and team captains matter about equally.

- Fans and players browse standings, matches, player stats and the rulebook, and predict matches.
- Captains and managers of current-season teams run their team's logistics. For scrims, a captain is often posting or answering under time pressure, with Discord open alongside.

## Product Purpose

The site runs the league: standings, match pages, predictions, pick'ems, player stats, team balance, and admin imports. The scrim finder (`/scrims`) replaces asking around in Discord for practice matches. Captains post availability windows, other captains offer an exact time, the poster accepts one, and a Discord thread is opened for the two teams.

Success for the scrim finder is booked scrims per week, with fewer "anyone scrim?" messages in Discord.

## Positioning

The site already knows the teams, captains, rosters, standings and Discord roles, so it can match opponents and hand off to Discord. A generic scheduling tool cannot.

## Operating Context

- Auth is Auth0 PKCE with a Supabase profile. Discord webhooks, a Discord bot (private threads, sync loop) and on-site notifications are the surrounding systems.
- Scrims happen in the evening, Central Time. League times are stored in UTC and shown in CT (`LEAGUE_TIME_ZONE`), with local time as an optional second line.
- Stack: SvelteKit, Supabase, deployed on Vercel.

## Capabilities and Constraints

- Anyone signed in can use the scrim finder. Captains and managers of approved active-season teams act on behalf of their team; everyone else acts as a pickup side named after them (`"<Name> Team"`).
- The board of open requests is public with no login. Offers, booked scrims, live thread chat, and Discord thread links are visible only to the two participating sides (and admins). Server loads must never put private fields in a public payload.
- Max 6 open requests per side (`MAX_OPEN_REQUESTS = 6` in `src/lib/scrims/input.ts`). Requests leave the pool on accept, on withdraw, or when their window ends (filtered at read time).
- A side cannot post a window that overlaps one of its own open requests or booked scrims (`src/lib/server/scrims/overlap.ts`).
- Accepting an offer declines the other pending offers. Cancelling a booked scrim reopens the request if its window is still running.
- Discord threads and website thread chat are live: the bot opens a private `#scrims` thread for every offer, with interactive buttons shared with the site's move path (`docs/discord-bot.md#scrim-threads`).
- Terminology (`GLOSSARY.md`): Captain, Pickup side, Scrim request, Scrim offer, Booked scrim, Reopen. Avoid listing, ad, post, bid, challenge, match and fixture for these. "Match" means a league match.

## Brand Commitments

The Valorant look is binding for the scrim finder: clipped corners, the Nippo font, the teal and purple palette, and map art. This was stated by the user during the 2026-12-09 critique.

## Evidence on Hand

- `docs/scrim-finder-design.md`: locked decisions and rejected alternatives.
- `GLOSSARY.md`: scrim vocabulary.
- No usage data or booking metrics are on hand. Do not invent them.

## Product Principles

- Reduce the work for a captain who has 90 minutes and a Discord window open.
- The site matches teams, and Discord is where they coordinate.
- Privacy follows the board: public requests, private offers.
- Reuse league data (standing, map pool, veto logic) rather than building a generic scheduler.

## Accessibility & Inclusion

None established beyond what the existing scrims code does (aria-live notices, keyboard slot navigation). Treat WCAG AA as the working floor.
