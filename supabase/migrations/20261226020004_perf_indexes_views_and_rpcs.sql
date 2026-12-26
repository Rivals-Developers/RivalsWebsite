-- Batch 2 performance improvements:
--   1. Composite, partial, and expression indexes for hot reads, Discord sync, and notifications.
--   2. Merge the two riot_accounts LATERAL joins in public.player_directory into one.
--   3. Replace table-wide LOCK TABLE in replace_stat_records with a per-track advisory lock.
--   4. Add read-only SQL RPCs to push aggregations and distinct scans into Postgres:
--        - season_event_counts()
--        - latest_signup_ranks()
--        - advanced_stat_match_ids(uuid[])
--        - matches_having_map_stats(uuid[])
--        - weekly_top_performers(uuid, timestamptz, timestamptz, integer)
--
-- Compatible with currently deployed code: purely additive functions/indexes,
-- in-place view replacement with identical columns, and replacement of superseded indexes.

-- ---------------------------------------------------------------------------
-- 1. Indexes
-- ---------------------------------------------------------------------------

-- Hot stat_import_batches lookups filtering by metadata->>'import_type'.
create index if not exists stat_import_batches_type_status_created_idx
  on public.stat_import_batches ((metadata->>'import_type'), status, created_at desc);

create index if not exists stat_import_batches_season_type_source_created_idx
  on public.stat_import_batches (
    season_id,
    (metadata->>'import_type'),
    (metadata->>'source'),
    created_at desc
  )
  where season_id is not null;

-- Case-insensitive Discord username lookups (lookupPlayer).
create index if not exists profiles_discord_username_trgm_idx
  on public.profiles using gin (discord_username extensions.gin_trgm_ops)
  where discord_username is not null;

-- Notification feed (newest first) and unread badge count.
create index if not exists notifications_recipient_created_idx
  on public.notifications (recipient_profile_id, created_at desc);

create index if not exists notifications_recipient_unread_idx
  on public.notifications (recipient_profile_id)
  where is_read = false;

drop index if exists public.notifications_recipient_idx;

-- Minute-by-minute Discord sync scans.
create index if not exists discord_match_events_open_guild_idx
  on public.discord_match_events (guild_id)
  where closed_at is null;

create index if not exists matches_approved_status_scheduled_idx
  on public.matches (status, scheduled_at)
  where approval_status = 'approved';

create index if not exists discord_posts_kind_channel_idx
  on public.discord_posts (kind, channel);

create index if not exists discord_posts_kind_subject_pattern_idx
  on public.discord_posts (kind, subject_id text_pattern_ops);

create index if not exists scrim_offers_reminder_due_idx
  on public.scrim_offers (proposed_at)
  where status = 'accepted'
    and reminded_at is null
    and discord_thread_id is not null
    and thread_closed_at is null;

-- Hot read composite and partial indexes.
create index if not exists rivals_group_stats_batch_acs_idx
  on public.rivals_group_stats (import_batch_id, acs desc nulls last);

create index if not exists rivals_group_stats_batch_id_idx
  on public.rivals_group_stats (import_batch_id, id);

create index if not exists rivals_group_stats_profile_imported_idx
  on public.rivals_group_stats (profile_id, imported_at desc)
  where profile_id is not null;

create index if not exists rivals_group_stats_unmatched_base_name_idx
  on public.rivals_group_stats ((lower(trim(split_part(player_name, '#', 1)))))
  where profile_id is null;

create index if not exists riot_accounts_profile_approved_order_idx
  on public.riot_accounts (profile_id, is_primary desc, created_at)
  where profile_id is not null and status = 'approved';

create index if not exists player_match_map_stats_match_advanced_idx
  on public.player_match_map_stats (match_id, id)
  where clutches_attempted is not null;

create index if not exists player_match_map_stats_profile_id_idx
  on public.player_match_map_stats (profile_id, id)
  where profile_id is not null;

create index if not exists comments_entity_created_idx
  on public.comments (entity_type, entity_id, created_at asc);

create index if not exists comments_visible_created_idx
  on public.comments (created_at desc)
  where is_deleted = false;

create index if not exists matches_team_a_approved_scheduled_idx
  on public.matches (team_a_id, scheduled_at desc)
  where approval_status = 'approved';

create index if not exists matches_team_b_approved_scheduled_idx
  on public.matches (team_b_id, scheduled_at desc)
  where approval_status = 'approved';

create index if not exists player_signups_season_status_id_idx
  on public.player_signups (season_id, status, id);

create index if not exists player_signups_profile_rank_created_idx
  on public.player_signups (profile_id, created_at desc, id desc)
  where current_rank is not null;

create index if not exists teams_season_approved_name_idx
  on public.teams (season_id, name)
  where approval_status = 'approved';

create index if not exists team_memberships_active_team_idx
  on public.team_memberships (team_id)
  where is_active = true and left_at is null;

create index if not exists team_memberships_active_season_idx
  on public.team_memberships (season_id)
  where is_active = true;

-- Redundant prefix of player_signups_profile_updated_idx (profile_id, updated_at desc).
drop index if exists public.player_signups_profile_idx;

-- ---------------------------------------------------------------------------
-- 2. Single-LATERAL player_directory view (identical columns & grants)
-- ---------------------------------------------------------------------------

create or replace view public.player_directory
with (security_invoker = true) as
select
  p.id as profile_id,
  p.display_name,
  p.display_name_is_custom,
  p.avatar_url,
  p.role,
  p.discord_id,
  p.discord_username,
  accounts.riot_name,
  accounts.riot_tag,
  accounts.puuid,
  coalesce(accounts.puuids, '{}') as puuids,
  coalesce(accounts.riot_ids, '{}') as riot_ids,
  latest_signup.season_id as latest_signup_season_id,
  latest_signup.status as latest_signup_status,
  latest_signup.discord_handle as latest_signup_discord_handle
from public.profiles p
left join lateral (
  select
    (array_agg(a.riot_name) filter (where a.is_primary))[1] as riot_name,
    (array_agg(a.riot_tag) filter (where a.is_primary))[1] as riot_tag,
    (array_agg(a.puuid) filter (where a.is_primary))[1] as puuid,
    array_agg(a.puuid order by a.is_primary desc, a.created_at)
      filter (where a.status = 'approved' and a.puuid is not null) as puuids,
    array_agg(
      case when a.riot_tag is null then a.riot_name else a.riot_name || '#' || a.riot_tag end
      order by a.is_primary desc, a.created_at
    ) filter (where a.status = 'approved') as riot_ids
  from public.riot_accounts a
  where a.profile_id = p.id
    and (a.is_primary or a.status = 'approved')
) accounts on true
left join lateral (
  select s.season_id, s.status, s.discord_handle
  from public.player_signups s
  where s.profile_id = p.id
  order by s.updated_at desc
  limit 1
) latest_signup on true;

-- ---------------------------------------------------------------------------
-- 3. Non-blocking per-track advisory lock in replace_stat_records
-- ---------------------------------------------------------------------------

create or replace function public.replace_stat_records(p_track text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted integer;
begin
  -- Serialize writers per track without blocking readers or other tracks.
  perform pg_advisory_xact_lock(hashtextextended('stat_records:' || p_track, 0));
  delete from public.stat_records where track = p_track;
  insert into public.stat_records (
    track, category, rank, value, holder_kind,
    profile_id, player_name, puuid, team_id, opponent_team_id,
    season_id, match_id, match_map_id, player_match_map_stat_id,
    map_name, map_order, agents, stage, achieved_at,
    superseded_at, superseded_by_value, tie_count, context
  )
  select
    p_track, r.category, r.rank, r.value, r.holder_kind,
    r.profile_id, r.player_name, r.puuid, r.team_id, r.opponent_team_id,
    r.season_id, r.match_id, r.match_map_id, r.player_match_map_stat_id,
    r.map_name, r.map_order, r.agents, r.stage, r.achieved_at,
    r.superseded_at, r.superseded_by_value, coalesce(r.tie_count, 0),
    coalesce(r.context, '{}'::jsonb)
  from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as r(
    category text, rank smallint, value double precision, holder_kind text,
    profile_id uuid, player_name text, puuid text, team_id uuid, opponent_team_id uuid,
    season_id uuid, match_id uuid, match_map_id uuid, player_match_map_stat_id bigint,
    map_name text, map_order smallint, agents text, stage text, achieved_at timestamptz,
    superseded_at timestamptz, superseded_by_value double precision, tie_count integer,
    context jsonb
  );
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function public.replace_stat_records(text, jsonb) from public, anon, authenticated;
grant execute on function public.replace_stat_records(text, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Read-only aggregation & distinct-lookup RPCs
-- ---------------------------------------------------------------------------

-- Per-season approved match, completed match, and team counts for /events.
create or replace function public.season_event_counts()
returns table (
  season_id uuid,
  match_count integer,
  completed_count integer,
  team_count integer
)
language sql
stable
set search_path = public
as $$
  with match_counts as (
    select
      m.season_id,
      count(*)::integer as match_count,
      count(*) filter (where m.status = 'completed')::integer as completed_count
    from public.matches m
    where m.approval_status = 'approved'
      and m.status <> 'cancelled'
      and m.season_id is not null
    group by m.season_id
  ),
  team_counts as (
    select
      t.season_id,
      count(*)::integer as team_count
    from public.teams t
    where t.approval_status = 'approved'
      and t.season_id is not null
    group by t.season_id
  )
  select
    s.id as season_id,
    coalesce(mc.match_count, 0) as match_count,
    coalesce(mc.completed_count, 0) as completed_count,
    coalesce(tc.team_count, 0) as team_count
  from public.seasons s
  left join match_counts mc on mc.season_id = s.id
  left join team_counts tc on tc.season_id = s.id;
$$;

-- Latest non-null signup rank per profile (signup performance fallback).
create or replace function public.latest_signup_ranks()
returns table (
  profile_id uuid,
  current_rank text
)
language sql
stable
set search_path = public
as $$
  select distinct on (ps.profile_id)
    ps.profile_id,
    ps.current_rank
  from public.player_signups ps
  where ps.current_rank is not null
  order by ps.profile_id, ps.created_at desc, ps.id desc;
$$;

-- Distinct match ids that carry advanced stats (clutches_attempted is not null).
create or replace function public.advanced_stat_match_ids(p_match_ids uuid[])
returns table (match_id uuid)
language sql
stable
set search_path = public
as $$
  select distinct s.match_id
  from public.player_match_map_stats s
  where s.match_id = any(p_match_ids)
    and s.clutches_attempted is not null;
$$;

-- Distinct match ids that have at least one per-map stat row (used by /compare).
create or replace function public.matches_having_map_stats(p_match_ids uuid[])
returns table (match_id uuid)
language sql
stable
set search_path = public
as $$
  select distinct s.match_id
  from public.player_match_map_stats s
  where s.match_id = any(p_match_ids);
$$;

-- Top single-map ACS performances for a league week, one best map per player.
create or replace function public.weekly_top_performers(
  p_season_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer default 5
)
returns table (
  player_key text,
  match_id uuid,
  match_map_id uuid,
  profile_id uuid,
  team_id uuid,
  player_name text,
  puuid text,
  map_name text,
  rounds integer,
  acs double precision,
  adr double precision,
  kast_pct double precision,
  kills integer,
  deaths integer,
  assists integer,
  fk integer
)
language sql
stable
set search_path = public
as $$
  with candidates as (
    select
      case
        when s.profile_id is not null then s.profile_id::text
        when s.puuid is not null and btrim(s.puuid) <> '' then 'puuid:' || s.puuid
        when s.player_name is not null and btrim(s.player_name) <> '' then
          'name:' || lower(btrim(s.player_name))
        else null
      end as player_key,
      s.id,
      s.match_id,
      s.match_map_id,
      s.profile_id,
      s.team_id,
      s.player_name,
      s.puuid,
      mm.map_name,
      s.rounds,
      s.acs,
      s.adr,
      s.kast_pct,
      s.kills,
      s.deaths,
      s.assists,
      s.fk
    from public.matches m
    join public.match_maps mm
      on mm.match_id = m.id
     and mm.is_voided = false
    join public.player_match_map_stats s
      on s.match_map_id = mm.id
    where m.season_id = p_season_id
      and m.status = 'completed'
      and m.approval_status = 'approved'
      and coalesce(m.scheduled_at, m.ended_at) >= p_from
      and coalesce(m.scheduled_at, m.ended_at) < p_to
      and s.acs is not null
      and coalesce(s.rounds, 0) >= 10
  ),
  best_per_player as (
    select distinct on (c.player_key)
      c.player_key,
      c.match_id,
      c.match_map_id,
      c.profile_id,
      c.team_id,
      c.player_name,
      c.puuid,
      c.map_name,
      c.rounds,
      c.acs,
      c.adr,
      c.kast_pct,
      c.kills,
      c.deaths,
      c.assists,
      c.fk
    from candidates c
    where c.player_key is not null
    order by c.player_key, c.acs desc, c.id asc
  )
  select
    b.player_key,
    b.match_id,
    b.match_map_id,
    b.profile_id,
    b.team_id,
    b.player_name,
    b.puuid,
    b.map_name,
    b.rounds,
    b.acs,
    b.adr,
    b.kast_pct,
    b.kills,
    b.deaths,
    b.assists,
    b.fk
  from best_per_player b
  order by b.acs desc, coalesce(b.kills, 0) desc
  limit greatest(coalesce(p_limit, 5), 0);
$$;

revoke all on function public.season_event_counts() from public, anon, authenticated;
grant execute on function public.season_event_counts() to service_role;

revoke all on function public.latest_signup_ranks() from public, anon, authenticated;
grant execute on function public.latest_signup_ranks() to service_role;

revoke all on function public.advanced_stat_match_ids(uuid[]) from public, anon, authenticated;
grant execute on function public.advanced_stat_match_ids(uuid[]) to service_role;

revoke all on function public.matches_having_map_stats(uuid[]) from public, anon, authenticated;
grant execute on function public.matches_having_map_stats(uuid[]) to service_role;

revoke all on function public.weekly_top_performers(uuid, timestamptz, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.weekly_top_performers(uuid, timestamptz, timestamptz, integer)
  to service_role;
