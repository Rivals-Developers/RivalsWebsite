-- Add indexes for hot read paths, player_directory lateral joins, rate-limit pruning,
-- and foreign-key cascade/trigger lookups.
--
-- Purely additive (`create index if not exists`); no tables or policies changed.

-- Team-scoped stat scans (loadTeamGraph, match previews).
create index if not exists player_match_map_stats_team_idx
  on public.player_match_map_stats (team_id)
  where team_id is not null;

-- Scrim board offer lookups by request and status.
create index if not exists scrim_offers_request_status_idx
  on public.scrim_offers (request_id, status);

-- Upcoming booked scrims and reminder scans.
create index if not exists scrim_requests_booked_scheduled_idx
  on public.scrim_requests (scheduled_at)
  where status = 'booked';

-- FK ON DELETE SET NULL and scrim_release_booking trigger lookups on offer delete.
create index if not exists scrim_requests_accepted_offer_idx
  on public.scrim_requests (accepted_offer_id)
  where accepted_offer_id is not null;

-- FK ON DELETE CASCADE lookups when re-importing match maps or per-map stat rows.
create index if not exists stat_records_player_match_map_stat_idx
  on public.stat_records (player_match_map_stat_id)
  where player_match_map_stat_id is not null;

create index if not exists stat_records_match_map_idx
  on public.stat_records (match_map_id)
  where match_map_id is not null;

-- In-request stale bucket pruning inside consume_rate_limit.
create index if not exists rate_limit_buckets_window_start_idx
  on public.rate_limit_buckets (window_start);

-- Team page standings and rank-history lookups.
create index if not exists leaderboard_entries_team_idx
  on public.leaderboard_entries (team_id);

-- player_directory latest-signup lateral join (`where profile_id = p.id order by updated_at desc limit 1`).
create index if not exists player_signups_profile_updated_idx
  on public.player_signups (profile_id, updated_at desc);

-- Pending alternate Riot account review queue counts.
create index if not exists riot_accounts_pending_alt_profile_idx
  on public.riot_accounts (profile_id)
  where status = 'pending' and is_primary = false;

-- Season-scoped approved match feeds ordered by schedule time.
create index if not exists matches_season_approved_scheduled_idx
  on public.matches (season_id, scheduled_at desc)
  where approval_status = 'approved';
