# Discord bot

The bot keeps match **events** in step with the site (below), handles the **match scheduling threads** (see [Match scheduling threads](#match-scheduling-threads)) and gives players their **team roles** (see [Giving out the roles](#giving-out-the-roles)).

## Match events

The bot keeps a Discord **scheduled event** for every upcoming match, in both directions:

| Where the change happens                               | What changes on the other side                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Match added on the site                                | An event is created: "Team A vs Team B (Bo3)", at the scheduled time, with the Twitch link as its location ("TBD" until there is one: Discord requires a location) and the match page link as its description. It is created as soon as the match is saved, or once it is within 14 days away.                                                                                            |
| Match edited on the site                               | The event moves, is renamed (if a team changes), or gets the new Twitch link.                                                                                                                                                                                                                                                                                                             |
| Match cancelled, completed or deleted on the site      | The event is deleted (or marked ended if it is already live).                                                                                                                                                                                                                                                                                                                             |
| Event created in Discord                               | If its title names two current-season teams ("Sentinels vs Cloud9", "Week 3: SEN vs C9 (Bo5)"), the match is created on the site. Team names and tags are matched ignoring spaces, case and punctuation, so "test 1" finds a team named "test1". If an admin already entered that match within 12 hours of the event's time, the event is linked to it instead. Other events are ignored. |
| Event edited in Discord                                | A new start time moves the match. A Twitch link in the location becomes the match's stream.                                                                                                                                                                                                                                                                                               |
| Event cancelled or deleted in Discord before it starts | The match is marked cancelled.                                                                                                                                                                                                                                                                                                                                                            |

Site edits reach Discord immediately. Discord edits reach the site within about a minute, because Discord only announces event changes over a live Gateway connection, which Vercel can't hold. Instead, Supabase calls `/api/discord/sync` every minute and the site compares both sides.

If both sides change the same field between two runs, the Discord edit wins.

The same call keeps players' Discord usernames current. Each run looks up a sixtieth of the linked accounts, so a rename on Discord reaches the site within about an hour. Signups that showed the old username follow it; a different handle the player typed stays. The report's `names` part counts accounts `checked` and `renamed`. The code is in `src/lib/server/players/discord-names.ts`.

The code is in `src/lib/server/discord-events/` (`plan.ts` decides, `sync.ts` applies). The link table is `discord_match_events`.

## 1. Set up the application

Use the Discord application you already made for Auth0 login. A bot added to it leaves login alone: the Client ID, Client Secret and redirect URLs stay the same. (Or click **New Application** at https://discord.com/developers/applications for a separate one.)

1. Under **Installation**, set **Install Link** to **None** and save. Do this first: Discord won't make the bot private while a default install link is set. The invite URL below does the install, and login is unaffected.
2. Under **Bot**:
   - Click **Reset Token**, copy the token and keep it for `DISCORD_BOT_TOKEN`. Discord shows it only once. This doesn't change the Client Secret that Auth0 uses.
   - Turn off **Public Bot**, so only you can add it to servers.
   - Leave **Requires OAuth2 Code Grant** off.
   - Under **Privileged Gateway Intents**, turn on **Message Content Intent**. The bot needs it to read veto logs pasted into scheduling threads. Leave the other two off.

## 2. Invite the bot to your server

Open this URL, with your application id from **General Information → Application ID** in place of `YOUR_APP_ID`:

```
https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot&permissions=17600775979008
```

`17600775979008` grants **Create Events** and **Manage Events**, and nothing else. Team roles also need **Manage Roles** (see [Giving out the roles](#giving-out-the-roles)). The bot needs Manage Events to edit and delete events, including ones people make by hand.

Then get the server id: in Discord, go to **User Settings → Advanced** and turn on **Developer Mode**. Right-click the server icon and choose **Copy Server ID**. That is `DISCORD_GUILD_ID`.

## 3. Set environment variables

Add these in Vercel (**Project → Settings → Environment Variables**), for **Production only**. Preview deployments then leave Discord alone. Never commit the values.

| Variable              | Value                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `DISCORD_BOT_TOKEN`   | The bot token from step 1                                                                               |
| `DISCORD_GUILD_ID`    | The server id from step 2                                                                               |
| `DISCORD_SYNC_SECRET` | A long random string. Generate one with `node -e "console.log(crypto.randomBytes(32).toString('hex'))"` |
| `SITE_URL`            | The public site address, e.g. `https://tcrivals.com`. Event links use it.                               |

Redeploy so the variables take effect. Until both `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID` are set, the sync does nothing, which is why local dev doesn't touch Discord.

## 4. Apply the migration

Run `supabase/migrations/20261123_001_discord_match_events.sql` in the Supabase SQL editor, or with `supabase db push`.

## 5. Schedule the every-minute run

In the Supabase dashboard, open **Integrations** and enable **Cron** (`pg_cron`) and **pg_net**. Then run this in the SQL editor with your own values. It's kept out of the migrations because it contains the secret.

```sql
select vault.create_secret('PASTE_DISCORD_SYNC_SECRET', 'discord_sync_secret');

select cron.schedule(
  'discord-event-sync',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://YOUR_SITE/api/discord/sync',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'discord_sync_secret')
    ),
    timeout_milliseconds := 30000
  );
  $$
);
```

To check it's working:

```sql
-- Recent runs and their HTTP status (200 is good, 401 is a wrong secret).
select id, status_code, content::text, created from net._http_response order by created desc limit 5;
```

Each response is a JSON report, for example `{"configured":true,"created":2,"updated":0,"closed":0,"imported":0,"adopted":0,"errors":[]}`.

You can also trigger a run by hand:

```powershell
curl.exe -X POST https://YOUR_SITE/api/discord/sync -H "Authorization: Bearer YOUR_SECRET"
```

To pause the sync: `select cron.unschedule('discord-event-sync');`. Site edits will still push to Discord as long as the bot variables are set.

If the sync hasn't finished a run for 10 minutes, the site posts "The Discord sync has stopped" to the alerts channel, and again about every hour until it runs. Visits to the site trigger the check, so an alert can come late when nobody is on it. To silence it while the sync is paused, run `delete from job_runs where name = 'discord-sync';`. The next run turns it back on.

## Things to know

- Anyone with **Manage Events** or **Create Events** permission in your server can create and move matches through Discord. Grant those permissions to staff only.
- Matches created from Discord are approved, in the active season, best of 3 unless the title or description says "Bo5". The creator is recorded on the match if their Discord account is linked to a site profile.
- The bot only manages events in the server set by `DISCORD_GUILD_ID`.
- Deleting an event in Discord only cancels the match if the event hadn't started yet. Events that end on their own are just unlinked.

## Team roles

Match and scrim threads ping a team through its Discord role. Set the role's id in **Admin → Teams → Discord role ID** (with Developer Mode on, right-click the role and choose **Copy Role ID**). It's stored in `teams.discord_role_id`. Teams are made per season, so a new season's teams need theirs set again. Until a team has one, nothing changes for it:

| Message                                                                                          | With a role                                           | Without one                                                                            |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Match created with `/create-match`, time set or moved, time removed (postponed), match cancelled | Both teams' roles, in a new message                   | No extra message if neither team has a role; otherwise that team is named in bold      |
| Opponent changed, match deleted                                                                  | The role                                              | Named in bold (opponent change), or not mentioned if neither team has a role (deleted) |
| Match-day reminder                                                                               | The role                                              | Its rostered players with a linked Discord account                                     |
| Scrim offer not accepted yet (thread opened, declined, withdrawn, expired, put back)             | Its captains and managers, never the role             | That team's captains and managers                                                      |
| Scrim booked                                                                                     | The role, whoever on the team posted or offered       | Everyone on its roster with a linked Discord account                                   |
| Scrim cancelled and the reminder                                                                 | The role, when a captain or manager posted or offered | That team's captains and managers                                                      |

These pings are always new messages, because Discord doesn't notify anyone when a message is edited. The code is `src/lib/server/discord/team-pings.ts`.

### Giving out the roles

The minute sync can give each rostered player their team's role and take it away when they leave. It is off until an admin turns it on at **Admin → Discord Roles**, which first shows who would get a role and what needs fixing.

Set it up once in Discord:

1. In **Server Settings → Roles**, open the bot's role and turn on **Manage Roles**.
2. Drag the bot's role above every team role. Discord doesn't let it give out roles above its own.

How it behaves:

- It follows the live roster of approved teams in the active and upcoming seasons, whether or not the roster was announced. Changes arrive within a minute, or a few minutes when there are many (25 a run).
- It only takes away roles it gave, recorded in `discord_team_roles`. A role given by hand to a coach or friend stays. A rostered player who already had the role by hand counts as given by the bot from then on.
- More than 10 removals at once wait for an admin to approve them on that page, and the alerts channel is told. A new season does this.
- Players need a Discord account linked to their profile, and must be in the server. Someone who wasn't is tried again every 15 minutes.
- A role taken off a rostered player by hand comes back in about an hour. To stop that, take them off the roster or turn the sync off.
- It won't use a role with staff permissions, or one two teams in a season share.
- Turning it off leaves everyone's roles as they are.

The code is `src/lib/server/discord-roles/`.

## Match scheduling threads

Each match gets one thread in the **r5-match-scheduling** forum, where the teams agree a time and run the map veto. The bot:

- **Never opens threads itself.** Players open each match's thread in the forum (usually to run `/create-match` there, below). A match created on the site gets no thread until someone opens one for it; a thread titled with its two teams links to it automatically.
- **Keeps the thread when the opponent changes.** If a match is edited to a new team, the bot pings both current teams and starts the veto over. It removes the veto it had copied onto the match, and only messages after its notice count. (Threads the bot opened itself, before players opened them, are renamed too.) A team's role is `teams.discord_role_id`; see [Team roles](#team-roles). A team without one is named in bold instead of pinged. If a match is **deleted**, the bot posts a notice and unlinks the thread, which stays open for two weeks so the teams can run `/create-match` there for a replacement (or staff can `/link-match` it). A thread that gets no new match in that time is locked.
- **Closes finished threads.** Within a minute of a match's result coming in (imported or entered on the site), or of it being cancelled, the bot posts a closing note with the score, then locks and archives the thread. If a match was marked complete by mistake, unlock the thread by hand in Discord.
- **Links threads people open themselves.** A thread titled with the two teams ("Sentinels vs Cloud9", "SEN vs C9", "Week 3: SEN vs C9") is linked to those teams' next open match within a minute. For any other title, run **`/link-match`** inside the thread and pick the match from the list. Running it again re-links the thread. The bot confirms each link with a message in the thread. Once linked, the announcement webhooks post that match's schedule updates into the thread.
- **Matches start in their thread.** Matches are scheduled freely, so the usual order is now: a player opens a thread in the forum, then runs **`/create-match opponent:<team>`** inside it. Optional fields: `best-of` (Bo3 by default), `date` and `time` (both or neither, read like `/set-time`), `timezone`, `out-of-group:True` (for an out-of-group match: it's left out of the calculated standings, and players can cancel it with `/cancel-match`), and `team` (for a player on more than one team, or for staff, who have to name both sides). The match goes on the site at once in the active season, linked to the thread, with the Discord event and, with a time, the schedule post and roster notifications. The bot replies with the match link, the **veto link**, and what's left to do. A thread already linked to an open match refuses a second one; to point it elsewhere, staff use `/link-match`.
  - **Who can create:** players rostered on one of the two teams this season, matched through the Discord account linked to their site profile, plus staff.
  - **The veto link** points at `/matches/<id>#veto`, the live veto board on the match page. A veto log pasted in the thread still reaches the match as below. To change the address, edit `vetoUrl` in `src/lib/server/discord-bot/review.ts`.
- **Who can change a match:** `/set-time`, `/postpone`, `/stream` and `/link-match` work for players rostered on one of the match's two teams this season (through the Discord account linked to their site profile) and for staff. Anyone else gets a private refusal. A caster who isn't on either team needs a staff permission to use `/stream`.
- **Sets a match's time with `/set-time`.** Run `/set-time date:<day> time:<time>` inside the match's thread. The date accepts "Fri", "tomorrow", "11/28" or "Nov 28", and the time "7pm", "7:30 PM" or "19:30", in **Central time** unless the player picks another `timezone` (Eastern, Central, Mountain or Pacific) or types one after the time ("8pm ET"). Daylight saving is handled, and "EST" and "EDT" both mean Eastern time on that day. Both fields suggest values as you type. Saving does what the site's match editor does: the match page gets the time, both rosters are notified, the thread's schedule post is created or edited, and the Discord event is created or moved (it appears once the match is within 14 days). The bot replies with the time as a Discord timestamp, so everyone reads it in their own time zone. A time in the past or a completed or cancelled match gets a private refusal.
- **Staff review, without holding anything up.** What players do from a thread takes effect straight away, so a last-minute match is never waiting on staff. It is flagged for review instead (`matches.discord_review`), and the bot's reply carries **Approve** and **Reject** buttons only staff can press:
  - for a new match, **Reject & remove** takes it off the site and Discord and leaves the thread open, unlinked, for a corrected `/create-match`. A match that has started or has maps can't be removed this way; edit it on the site.
  - for a time, **Reject & revert** puts back the time from before the player's change (or **Reject & clear** takes a first time off). It only applies while the match still has that time.
  - **Approve** just clears the flag. Admin → Matches also shows a **Review** badge on flagged matches, with an Approve button when you open one.
  - Staff running the commands themselves skip review. Staff means **Manage Threads**, **Manage Events** or **Administrator**. Time proposals posted before this change still work with their old buttons.
- **Match-day DMs with `/match-dms`.** `/match-dms setting:on` (anywhere in the server) asks the bot to DM you on the morning of each of your matches, alongside the usual ping in the thread; `/match-dms setting:off` stops it. It's off until a player turns it on. The reply is private, reminds them to allow DMs from server members, and warns if their Discord account isn't linked to a site profile (the bot finds a player's matches through that link). The choice is a row in `discord_match_dm_optins`, keyed on the Discord user id.
- **Puts a match on hold with `/postpone`.** For a match that isn't cancelled but has no new time yet, run `/postpone` (optional `reason:`) inside its thread. The match stays on the site with no time (shown as unscheduled), its Discord event is removed, and the bot posts that it's postponed, with the old time and the reason. When a new time is agreed, `/set-time` schedules it again and a new Discord event is created. A player on either team, or staff, can postpone; a player's postponement takes effect at once and gets **Approve** / **Reject & restore time** buttons for staff, like a player's `/set-time` (restoring is refused once the old time has passed). A match with no time, or one that is live, completed or cancelled, gets a private refusal.
- **Adds a stream with `/stream`.** `/stream link:<url>` in the thread makes a Twitch, YouTube or Kick link the match's primary stream: it replaces the current primary stream's link, or is added as the primary one. A Twitch link also becomes the Discord event's location. A player on either team, or staff, can run it; the reply is public and names who set it.
- **Cancels a match with `/cancel-match`.** Run `/cancel-match` (optional `reason:`) inside the match's thread. It does what the site's Cancel does: the match stays on the site marked cancelled, both rosters are notified, the thread's schedule post says so, the Discord event is removed, and the thread closes on the next sync. It's meant mainly for **out-of-group** matches: any player on either team can cancel one of those, as long as the match's scheduled start is at least 24 hours away (a match with no time yet can be cancelled any time). Inside 24 hours, only staff can cancel. A group match can only be cancelled by staff (Manage Threads, Manage Events or Administrator). A match that is live, has maps, or is already completed or cancelled gets a private refusal; edit it on the site instead.
- **Copies the veto onto the match.** Paste the veto bot's log into the thread, in one message or a few back-to-back ones, plain or in a code block:

  ```
  25. Oct.2026 23:06:23 UTC: Team 1 (SEN) bans Map "Sunset"!
  25. Oct.2026 23:07:02 UTC: Team 1 (SEN) picks Map "Ascent"!
  25. Oct.2026 23:07:30 UTC: Team 2 (C9) picked "Attacker" as Side to start on Map "Ascent"!
  25. Oct.2026 23:08:10 UTC: Map "Lotus" will be decider!
  ```

  Or type the veto by hand, in one message or one line per message:

  ```
  VP Bans Lotus
  NVG Bans Fracture
  VP Picks Pearl (NVG Def)
  NVG Pick Haven (VP Atk)
  VP Ban Split
  Nvg ban ascent
  Breeze remains (VP Atk)
  ```

  The rules for a hand-typed veto:
  - **Bans and picks** are `<team> ban <map>` or `<team> pick <map>`, with ban/bans/banned and pick/picks/picked all accepted.
  - **Teams** are the match's two teams, by tag or name.
  - **Maps** come from the season's map pool (**Admin → Seasons → Map Pool**). Without a pool, any seven distinct competitive maps count.
  - **Matching** ignores case, spaces and punctuation in team and map names.
  - **Sides:** a note in brackets, `(VP Atk)` or `(NVG Def)`, gives the side that team starts on for that map. Atk/Att/Attack/Attacker and Def/Defense/Defender all work. A line on its own such as `VP Atk breeze` says the same thing.
  - **The decider** is `Breeze remains`, `Breeze decider`, `decider Breeze` or `Breeze is the decider`, with an optional side note.
  - **It only counts when complete:** every map in the pool exactly once, one decider, at least one pick, both teams taking part, and no side on a banned map or sides that contradict each other. Anything less is treated as chat, so talk such as "we pick haven?" never sets a veto.

  Within a minute, the match page shows it and the bot replies "✅ Veto saved" with the veto it read. Chat around the veto is ignored. If both forms are in a thread, the newest one wins.

- **Asks before replacing a saved veto.** If a different log shows up later (a new message, or an edit to the first one), the veto isn't changed. The bot posts the new veto with **Update veto** and **Keep current** buttons and pings whoever posted it. Only that person or staff (Manage Threads, Manage Messages or Administrator) can press them, so nothing changes from someone typing "yes" in the chat. After **Keep current**, the same log isn't offered again; a different one is. If the new log is removed or put back as it was, the prompt says it no longer applies. A veto an admin typed on the site is never replaced from Discord.

The code is in `src/lib/server/discord-bot/`. The link is a `discord_posts` row (`kind = 'match_thread'`) that the webhooks read too. `discord_thread_vetoes` remembers what the bot last read.

### Setup

1. **Message Content Intent.** Turn it on under **Bot** (see step 1 above). Without it the bot sees empty messages and imports nothing.
2. **Let the bot read the forum.** Open the **r5-match-scheduling** forum's settings, go to **Permissions**, add the bot's role, and allow **View Channel**, **Read Message History**, **Send Messages in Threads** and **Manage Threads** (to lock and archive them). For the team role pings to notify anyone, the bot also needs **Mention @everyone, @here, and All Roles**, or else turn on **Allow anyone to @mention this role** on each team role. (Or re-invite it with `scope=bot%20applications.commands&permissions=17892833954816`, which adds all of these server-wide.)
3. **Get the forum's id.** With Developer Mode on, right-click the forum and choose **Copy Channel ID**.
4. **Add two more Vercel variables** (Production), then redeploy:

   | Variable                      | Value                                                                       |
   | ----------------------------- | --------------------------------------------------------------------------- |
   | `DISCORD_PUBLIC_KEY`          | **General Information → Public Key** in the Developer Portal                |
   | `DISCORD_SCHEDULING_FORUM_ID` | The forum's channel id from step 3. Leave it unset to turn thread sync off. |

5. **Apply the migrations.** Run `supabase/migrations/20261124_001_discord_thread_vetoes.sql`, then `20261124_002_discord_thread_veto_prompts.sql`, then `20261125_002_bot_scheduling_threads.sql`, then `20261129_002_thread_match_review.sql` (needed before deploying the thread-first commands: the admin match list reads its column), then `20261204_002_discord_match_dm_optins.sql` (before deploying `/match-dms`). The `discord_posts` table comes from the announcements work (`20261123_001_discord_posts.sql`); apply that first, because thread linking writes to it.
6. **Set the Interactions Endpoint URL.** After the redeploy, go to **General Information** and set **Interactions Endpoint URL** to `https://YOUR_SITE/api/discord/interactions`, then save. Discord sends a signed test request; if it says the URL couldn't be verified, `DISCORD_PUBLIC_KEY` is missing or wrong. This doesn't affect Auth0 login.
7. **Register the commands** (`/create-match`, `/set-time`, `/postpone`, `/stream`, `/cancel-match`, `/link-match` and `/match-dms`). In your local `.env`, add `DISCORD_APP_ID` (the Application ID), `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID`, then run:

   ```powershell
   npm run discord:register -- --prod
   ```

   It prints `Registered /create-match, /set-time, /postpone, /stream, /cancel-match, /link-match, /match-dms on server …`. Run it after the deploy that adds a command, so the command works as soon as it appears. With `DISCORD_GUILD_ID` set the command appears at once; without it, it's registered globally and can take up to an hour. Run it again whenever the commands change.

The minute sync's report gains a `threads` part, for example `"threads":{"configured":true,"linked":1,"closed":0,"vetoes":0,"prompts":0,"errors":[]}`. `linked` counts threads linked by title, `closed` counts threads it locked, and `prompts` counts "Update veto?" prompts posted or refreshed.

Players can run `/link-match` for a match their own team is in, but can't take a thread that belongs to another pair's open match; staff can link any thread to any match. The bot's reply is public, so a wrong link is easy to spot and fix by running it again. To limit it to staff, go to **Server Settings → Integrations → the bot → /link-match** and pick the roles that can use it.

## Scrim threads

The bot runs the scrim finder (`/scrims`) in a `#scrims` text channel:

- **New request:** the bot posts it in `#scrims` with a **Send an offer** link to the board. It deletes the post once the request is booked, withdrawn or past its window.
- **New offer:** the bot opens a private thread in `#scrims` and adds and pings only who speaks for each side: a team's captains and managers, or the player who posted or offered. They also get a notification on the site, even without Discord linked. The sides chat there. The first message has **Accept** and **Decline** for the side that posted the request, **Withdraw offer** for the side that offered, and, once booked, **Cancel scrim** for either side.
- **Booked:** once the offer is accepted, the bot adds both whole teams to the thread and pings them in the booking note. Everyone on both rosters with a site account gets a notification on the site.
- **Status changes:** the thread follows the offer, whether it changes on the site or in Discord. The bot posts a note, updates the buttons, then locks and archives the thread when the offer is declined, withdrawn or cancelled, when its time passes unanswered, or 6 hours after a booked scrim starts.
- **Reminder:** an hour before a booked scrim starts, the bot pings both sides in its thread, once. A scrim booked less than an hour ahead gets only the booking note.

A side shows as its league team as soon as the team is approved, even before the season is active; a player on no team is a pickup side named "Name Team". Until the offer is accepted, the bot pings only the captains and managers when one of them posted or offered, or only that player when another player did. It never pings the team's [role](#team-roles) then, because that would add everyone who has it to the thread. The booking note pings each side's whole team, whoever posted or offered: its role, or, until the team has one, every rostered player with a linked Discord account. (If both players are on the same team, only the two of them are.) The cancellation note and the reminder ping the role, or the captains and managers without one, when a captain or manager posted or offered; only that player when another player did. A captain or manager can also use the buttons on a teammate's scrim. The buttons work out who clicked from the Discord account linked on the site, so **players must sign in to the site with Discord once** before they can use them. Anyone else gets a private reply telling them to sign in.

### Setup

1. Create a `#scrims` text channel that players can view. Right-click it and choose **Copy Channel ID**.
2. In the channel's **Permissions**, give the bot's role **View Channel**, **Send Messages**, **Create Private Threads**, **Send Messages in Threads**, **Manage Threads**, **Pin Messages** (to pin each thread's first message; without it the message just isn't pinned) and **Read Message History**.
3. Set `DISCORD_SCRIMS_CHANNEL_ID` to the channel id and redeploy. Leave it unset to turn scrim posts and threads off.
4. Optional: set `DISCORD_SCRIMS_MOD_ROLE_IDS` to your moderator role ids, comma-separated (right-click a role in **Server Settings → Roles** and choose **Copy Role ID**). Each live scrim thread then shows a **Call a mod** button that pings those roles into the thread, at most once every 10 minutes per thread. Give the roles **Manage Threads** and **View Channel** on `#scrims` so they can open private threads. In **Server Settings → Roles**, either turn on **Allow anyone to @mention this role** or make sure the bot's role has **Mention @everyone, @here, and All Roles**, or the ping won't notify anyone.

The buttons use the same Interactions Endpoint URL as the scheduling threads, and there is no new command to register. The minute sync's report gains a `scrims` part, for example `"scrims":{"configured":true,"announced":1,"unannounced":0,"opened":1,"updated":2,"reminded":1,"errors":[]}`.

### Website chat on Vercel

Apply the scrim migrations through `20261217_001_scrim_atomic_moves.sql` and set `PUBLIC_SCRIMS_ENABLED=true` alongside the channel ID, `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID`. Enable Message Content Intent for the bot. Captains and managers can chat for any of their team's scrims; other players only for the ones they made.

The production website reads the private thread two seconds after each successful refresh while the dialog is visible. It pauses after one minute without interaction. Typing or clicking Resume immediately restarts updates. Requests back off on errors. Sending posts directly to Discord. No always-on worker or additional cron is required for chat. Local development uses the Discord Gateway for instant updates.
