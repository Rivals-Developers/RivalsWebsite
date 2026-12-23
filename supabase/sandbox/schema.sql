-- Structure of the production database on 2026-12-23, with every migration in
-- scripts/legacy-migrations.txt recorded as applied. No data. Local sandboxes start from this
-- (scripts/sandbox.mjs), because the first migrations assume tables that were made by hand and
-- can't build a database from empty. Newer migrations are applied on top, so this file only changes
-- if production was changed outside a migration.
-- Left out on purpose: pg_cron and pg_net, whose jobs call the live site.

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- A new Supabase grants anon and authenticated everything on each new object, and the grants below
-- only add. Start from none so functions the migrations locked down stay locked down. The defaults
-- are put back at the end of this file.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;

CREATE FUNCTION public.accept_scrim_offer(p_offer_id uuid) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
declare
  v_request_id uuid;
  v_req public.scrim_requests%rowtype;
  v_offer public.scrim_offers%rowtype;
begin
  select request_id into v_request_id from public.scrim_offers where id = p_offer_id;
  if not found then
    return false;
  end if;

  select * into v_req from public.scrim_requests where id = v_request_id for update;
  select * into v_offer from public.scrim_offers
    where id = p_offer_id and status = 'pending'
    for update;
  if not found or v_req.status <> 'open' then
    return false;
  end if;
  if v_req.window_end <= now()
    or v_offer.proposed_at <= now()
    or v_offer.proposed_at < v_req.window_start
    or v_offer.proposed_at >= v_req.window_end then
    return false;
  end if;

  update public.scrim_requests
    set status = 'booked',
        accepted_offer_id = v_offer.id,
        scheduled_at = v_offer.proposed_at
    where id = v_req.id;
  update public.scrim_offers set status = 'accepted' where id = v_offer.id;
  update public.scrim_offers set status = 'declined'
    where request_id = v_req.id and status = 'pending';
  return true;
end;
$$;

CREATE FUNCTION public.broadcast_match_veto_revision() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if new.veto_revision <> old.veto_revision and new.approval_status = 'approved' then
    perform realtime.send('{}'::jsonb, 'change', 'veto:' || new.id, false);
  end if;
  return null;
end;
$$;

CREATE FUNCTION public.bump_match_veto_pool_revision() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  update public.matches
  set veto_revision = veto_revision + 1
  where season_id = new.id
    and approval_status = 'approved'
    and status not in ('completed', 'cancelled');
  return null;
end;
$$;

CREATE FUNCTION public.cascade_team_season_to_memberships() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if new.season_id is distinct from old.season_id then
    update public.team_memberships
    set season_id = new.season_id
    where team_id = new.id;
  end if;
  return new;
end;
$$;

CREATE FUNCTION public.consume_rate_limit(p_key text, p_limit integer, p_window_ms integer) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare
  v_now timestamptz := clock_timestamp();
  v_window interval := make_interval(secs => p_window_ms / 1000.0);
  v_start timestamptz;
  v_hits integer;
begin
  insert into public.rate_limit_buckets as b (key, window_start, hits)
  values (p_key, v_now, 1)
  on conflict (key) do update
    set window_start = case when b.window_start + v_window <= v_now then v_now else b.window_start end,
        hits = case when b.window_start + v_window <= v_now then 1 else b.hits + 1 end
  returning b.window_start, b.hits into v_start, v_hits;

  -- Now and then, drop buckets nobody has touched for a day.
  if random() < 0.01 then
    delete from public.rate_limit_buckets where window_start < v_now - interval '1 day';
  end if;

  if v_hits > p_limit then
    return greatest(1, ceil(extract(epoch from (v_start + v_window - v_now)) * 1000))::integer;
  end if;
  return 0;
end;
$$;

CREATE FUNCTION public.create_weekly_leaderboard_snapshot(p_season_id uuid, p_split text DEFAULT 'main'::text, p_as_of_date date DEFAULT CURRENT_DATE) RETURNS integer
    LANGUAGE plpgsql
    AS $$
declare
  v_inserted_count integer;
begin
  with ranked_rows as (
    select
      l.season_id,
      p_split as split,
      p_as_of_date as as_of_date,
      l.team_id,
      l.matches_played,
      l.wins,
      l.losses,
      l.map_wins,
      l.map_losses,
      l.round_wins,
      l.round_losses,
      l.points,
      l.tiebreaker_score,
      row_number() over (
        order by l.points desc, l.tiebreaker_score desc, l.round_wins desc, l.team_id
      ) as rank
    from public.leaderboard_live l
    where l.season_id = p_season_id
  ),
  upserted as (
    insert into public.leaderboard_entries (
      season_id,
      split,
      as_of_date,
      team_id,
      matches_played,
      wins,
      losses,
      map_wins,
      map_losses,
      round_wins,
      round_losses,
      points,
      tiebreaker_score,
      rank,
      metadata
    )
    select
      rr.season_id,
      rr.split,
      rr.as_of_date,
      rr.team_id,
      rr.matches_played,
      rr.wins,
      rr.losses,
      rr.map_wins,
      rr.map_losses,
      rr.round_wins,
      rr.round_losses,
      rr.points,
      rr.tiebreaker_score,
      rr.rank,
      jsonb_build_object('generated_from', 'leaderboard_live')
    from ranked_rows rr
    on conflict (season_id, split, as_of_date, team_id)
    do update set
      matches_played = excluded.matches_played,
      wins = excluded.wins,
      losses = excluded.losses,
      map_wins = excluded.map_wins,
      map_losses = excluded.map_losses,
      round_wins = excluded.round_wins,
      round_losses = excluded.round_losses,
      points = excluded.points,
      tiebreaker_score = excluded.tiebreaker_score,
      rank = excluded.rank,
      metadata = excluded.metadata,
      updated_at = now()
    returning 1
  )
  select count(*) into v_inserted_count from upserted;

  return coalesce(v_inserted_count, 0);
end;
$$;

CREATE FUNCTION public.current_profile_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select p.id
  from public.profiles p
  where p.auth0_sub = coalesce(auth.jwt() ->> 'sub', '')
  limit 1;
$$;

CREATE FUNCTION public.is_current_user_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.profiles p
    where p.id = public.current_profile_id()
      and p.role = 'admin'
  );
$$;

CREATE FUNCTION public.rematch_rivals_group_stats(batch_id uuid DEFAULT NULL::uuid) RETURNS TABLE(updated_count integer, remaining_unmatched integer)
    LANGUAGE plpgsql
    AS $$
declare
  v_updated integer := 0;
  v_remaining integer := 0;
begin
  update public.rivals_group_stats r
  set profile_id = a.profile_id
  from public.riot_accounts a
  where r.profile_id is null
    and a.profile_id is not null
    and a.status = 'approved'
    and lower(trim(split_part(r.player_name, '#', 1))) = lower(trim(a.riot_name))
    and (batch_id is null or r.import_batch_id = batch_id);

  get diagnostics v_updated = row_count;

  select count(*)
  into v_remaining
  from public.rivals_group_stats r
  where r.profile_id is null
    and (batch_id is null or r.import_batch_id = batch_id);

  updated_count := v_updated;
  remaining_unmatched := v_remaining;
  return next;
end;
$$;

CREATE FUNCTION public.replace_stat_records(p_track text, p_rows jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  inserted integer;
begin
  lock table public.stat_records in exclusive mode;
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

CREATE FUNCTION public.scrim_add_offer(p_request_id uuid, p_team_id uuid, p_profile_id uuid, p_created_by uuid, p_proposed_at timestamp with time zone, p_block_count smallint, p_note text, p_id uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql
    AS $$
declare
  v_id uuid := coalesce(p_id, gen_random_uuid());
begin
  perform 1 from public.scrim_requests
    where id = p_request_id and status = 'open' and window_end > now()
    for update;
  if not found then
    raise exception 'scrim_conflict';
  end if;

  insert into public.scrim_offers
    (id, request_id, team_id, profile_id, created_by, proposed_at, block_count, note)
  values
    (v_id, p_request_id, p_team_id, p_profile_id, p_created_by, p_proposed_at, p_block_count, p_note);
  return v_id;
end;
$$;

CREATE FUNCTION public.scrim_add_request(p_team_id uuid, p_profile_id uuid, p_created_by uuid, p_window_start timestamp with time zone, p_window_end timestamp with time zone, p_map_count smallint, p_maps text[], p_note text, p_time_crunch text, p_cap integer) RETURNS uuid
    LANGUAGE plpgsql
    AS $$
declare
  v_side uuid := coalesce(p_team_id, p_profile_id);
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_side::text, 0));
  if (select count(*) from public.scrim_requests
      where coalesce(team_id, profile_id) = v_side
        and status = 'open'
        and window_end > now()) >= p_cap then
    raise exception 'scrim_cap';
  end if;

  insert into public.scrim_requests
    (team_id, profile_id, created_by, window_start, window_end, map_count, maps, note, time_crunch)
  values
    (p_team_id, p_profile_id, p_created_by, p_window_start, p_window_end, p_map_count, p_maps, p_note, p_time_crunch)
  returning id into v_id;
  return v_id;
end;
$$;

CREATE FUNCTION public.scrim_apply_move(p_request_id uuid, p_expect_status text, p_expect_offer uuid, p_effects jsonb, p_cancel_by uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
declare
  e jsonb;
begin
  perform 1 from public.scrim_requests where id = p_request_id for update;
  if not exists (
    select 1 from public.scrim_requests
    where id = p_request_id
      and status = p_expect_status
      and accepted_offer_id is not distinct from p_expect_offer
  ) then
    raise exception 'scrim_conflict';
  end if;

  for e in select value from jsonb_array_elements(p_effects) loop
    if e->>'kind' = 'request' then
      update public.scrim_requests
        set status = e->>'to',
            accepted_offer_id = case when p_cancel_by is null then accepted_offer_id else null end,
            scheduled_at = case when p_cancel_by is null then scheduled_at else null end,
            cancelled_at = case when p_cancel_by is null then cancelled_at else now() end,
            cancelled_by = case when p_cancel_by is null then cancelled_by else p_cancel_by end
        where id = p_request_id and status = e->>'from';
    else
      update public.scrim_offers
        set status = e->>'to'
        where id = (e->>'id')::uuid
          and request_id = p_request_id
          and status = e->>'from';
    end if;
    if not found then
      raise exception 'scrim_conflict';
    end if;
  end loop;

  update public.scrim_offers o
    set status = 'declined'
    from public.scrim_requests r
    where r.id = p_request_id
      and r.status in ('withdrawn', 'closed')
      and o.request_id = r.id
      and o.status = 'pending';
  return true;
end;
$$;

CREATE FUNCTION public.scrim_edit_request(p_request_id uuid, p_side uuid, p_window_start timestamp with time zone, p_window_end timestamp with time zone, p_map_count smallint, p_maps text[], p_note text, p_time_crunch text) RETURNS integer
    LANGUAGE plpgsql
    AS $$
declare
  v_req public.scrim_requests%rowtype;
  v_declined integer;
begin
  select * into v_req from public.scrim_requests where id = p_request_id for update;
  if not found
    or coalesce(v_req.team_id, v_req.profile_id) <> p_side
    or v_req.status <> 'open'
    or v_req.window_end <= now() then
    raise exception 'scrim_conflict';
  end if;

  update public.scrim_requests
    set window_start = p_window_start,
        window_end = p_window_end,
        map_count = p_map_count,
        maps = p_maps,
        note = p_note,
        time_crunch = p_time_crunch
    where id = p_request_id;

  update public.scrim_offers o
    set status = 'declined'
    where o.request_id = p_request_id
      and o.status = 'pending'
      and (
        o.proposed_at < p_window_start
        or o.proposed_at >= p_window_end
        or mod(extract(epoch from o.proposed_at - p_window_start)::bigint, 1800) <> 0
        or coalesce(o.block_count, 1) > least(
          p_map_count::numeric,
          floor(extract(epoch from p_window_end - o.proposed_at) / 3600)
        )
      );
  get diagnostics v_declined = row_count;
  return v_declined;
end;
$$;

CREATE FUNCTION public.scrim_release_booking() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  update public.scrim_requests
    set status = case when window_end > now() then 'open' else 'closed' end,
        accepted_offer_id = null,
        scheduled_at = null
    where accepted_offer_id = old.id;
  return old;
end;
$$;

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;

CREATE FUNCTION public.sync_team_membership_season() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  select t.season_id into new.season_id
  from public.teams t
  where t.id = new.team_id;
  return new;
end;
$$;

CREATE FUNCTION public.update_match_veto_revision() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if row(new.team_a_id, new.team_b_id, new.best_of, new.season_id)
       is distinct from row(old.team_a_id, old.team_b_id, old.best_of, old.season_id) then
    new.veto_run := null;
  end if;

  if new.veto_run is distinct from old.veto_run
    or row(new.team_a_id, new.team_b_id, new.best_of, new.season_id,
           new.status, new.approval_status, new.scheduled_at)
       is distinct from row(old.team_a_id, old.team_b_id, old.best_of, old.season_id,
                            old.status, old.approval_status, old.scheduled_at)
    or new.metadata->'map_vetoes' is distinct from old.metadata->'map_vetoes' then
    new.veto_revision := old.veto_revision + 1;
  else
    new.veto_revision := old.veto_revision;
  end if;
  return new;
end;
$$;

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE TABLE public.accolade_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    accolade_id uuid NOT NULL,
    profile_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    context text,
    season_id uuid,
    source text DEFAULT 'manual'::text NOT NULL,
    CONSTRAINT accolade_assignments_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'auto'::text])))
);

CREATE TABLE public.accolade_auto_dismissals (
    accolade_id uuid NOT NULL,
    profile_id uuid NOT NULL,
    season_id uuid NOT NULL,
    dismissed_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.accolades (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    logo_path text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    icon_key text
);

CREATE TABLE public.admin_actions (
    id bigint NOT NULL,
    admin_profile_id uuid,
    action_type text NOT NULL,
    target_table text,
    target_id text,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.admin_actions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.admin_actions_id_seq OWNED BY public.admin_actions.id;

CREATE TABLE public.articles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    cover_image_path text,
    status text DEFAULT 'draft'::text NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    author_profile_id uuid,
    published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT articles_body_check CHECK ((length(body) <= 60000)),
    CONSTRAINT articles_slug_check CHECK (((slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text) AND (length(slug) <= 80))),
    CONSTRAINT articles_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text]))),
    CONSTRAINT articles_summary_check CHECK ((length(summary) <= 400)),
    CONSTRAINT articles_title_check CHECK (((length(title) >= 1) AND (length(title) <= 200)))
);

CREATE TABLE public.bug_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    reporter_profile_id uuid NOT NULL,
    page_path text,
    description text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    reviewed_by_profile_id uuid,
    reviewed_at timestamp with time zone,
    review_notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bug_reports_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'resolved'::text, 'dismissed'::text])))
);

CREATE TABLE public.rivals_group_stats (
    id bigint NOT NULL,
    player_name text NOT NULL,
    profile_id uuid,
    agents text,
    games integer,
    games_won integer,
    games_lost integer,
    rounds integer,
    rounds_won integer,
    rounds_lost integer,
    acs double precision,
    kd double precision,
    kast_pct double precision,
    adr double precision,
    kills integer,
    kpg double precision,
    kpr double precision,
    deaths integer,
    dpg double precision,
    dpr double precision,
    assists integer,
    apg double precision,
    apr double precision,
    fk integer,
    fkpg double precision,
    fd integer,
    fdpg double precision,
    hs_pct double precision,
    plants integer,
    plants_per_game double precision,
    defuses integer,
    defuses_per_game double precision,
    econ_rating double precision,
    import_batch_id uuid DEFAULT gen_random_uuid() NOT NULL,
    imported_by_profile_id uuid,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    league_rank text,
    mk_2k integer,
    mk_3k integer,
    mk_4k integer,
    mk_5k integer,
    clutches_won integer,
    clutches_attempted integer,
    mk_6k integer,
    mk_7k integer
);

COMMENT ON COLUMN public.rivals_group_stats.mk_5k IS 'Rounds with exactly five kills — an ace. NULL on CSV-imported batches.';

COMMENT ON COLUMN public.rivals_group_stats.clutches_attempted IS 'Rounds entered as the last player alive against at least one opponent.';

COMMENT ON COLUMN public.rivals_group_stats.mk_6k IS 'Rounds with exactly six kills. NULL on CSV-imported batches.';

COMMENT ON COLUMN public.rivals_group_stats.mk_7k IS 'Rounds with seven or more kills. NULL on CSV-imported batches.';

CREATE SEQUENCE public.clash_group_stats_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.clash_group_stats_id_seq OWNED BY public.rivals_group_stats.id;

CREATE TABLE public.comment_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    comment_id uuid NOT NULL,
    reporter_profile_id uuid NOT NULL,
    reason text,
    status text DEFAULT 'pending'::text NOT NULL,
    reviewed_by_profile_id uuid,
    reviewed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT comment_reports_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'resolved'::text, 'dismissed'::text])))
);

CREATE TABLE public.comment_votes (
    comment_id uuid NOT NULL,
    profile_id uuid NOT NULL,
    value smallint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT comment_votes_value_check CHECK ((value = ANY (ARRAY['-1'::integer, 1])))
);

CREATE TABLE public.comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    profile_id uuid NOT NULL,
    parent_id uuid,
    body text NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    deleted_by_profile_id uuid,
    deleted_at timestamp with time zone,
    edited_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT comments_body_check CHECK (((char_length(body) >= 1) AND (char_length(body) <= 2000))),
    CONSTRAINT comments_entity_type_check CHECK ((entity_type = ANY (ARRAY['match'::text, 'player'::text, 'season'::text, 'article'::text])))
);

CREATE TABLE public.discord_match_events (
    guild_event_id text NOT NULL,
    guild_id text NOT NULL,
    match_id uuid,
    origin text DEFAULT 'site'::text NOT NULL,
    site_start timestamp with time zone,
    site_twitch_url text,
    site_teams_key text,
    event_start timestamp with time zone,
    event_location text,
    closed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT discord_match_events_origin_check CHECK ((origin = ANY (ARRAY['site'::text, 'discord'::text])))
);

CREATE TABLE public.discord_posts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    subject_id text NOT NULL,
    channel text NOT NULL,
    message_id text,
    thread_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.discord_thread_vetoes (
    thread_id text NOT NULL,
    match_id uuid,
    last_message_id text,
    imported_lines jsonb,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    pending_lines jsonb,
    pending_hash text,
    pending_message_id text,
    pending_author_id text,
    dismissed_lines jsonb,
    team_ids jsonb,
    since_message_id text,
    created_by_bot boolean DEFAULT false NOT NULL,
    orphaned_at timestamp with time zone,
    closed_at timestamp with time zone
);

CREATE TABLE public.hall_of_fame_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entry_type text DEFAULT 'record'::text NOT NULL,
    title text NOT NULL,
    description text,
    stat_value text,
    stat_label text,
    media_url text,
    image_path text,
    profile_id uuid,
    team_id uuid,
    season_id uuid,
    player_name text,
    is_published boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_by_profile_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    match_id uuid,
    CONSTRAINT hall_of_fame_entries_entry_type_check CHECK ((entry_type = ANY (ARRAY['record'::text, 'moment'::text, 'award'::text])))
);

CREATE TABLE public.leaderboard_adjustments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    season_id uuid NOT NULL,
    team_id uuid NOT NULL,
    wins integer DEFAULT 0 NOT NULL,
    losses integer DEFAULT 0 NOT NULL,
    map_wins integer DEFAULT 0 NOT NULL,
    map_losses integer DEFAULT 0 NOT NULL,
    round_diff integer DEFAULT 0 NOT NULL,
    points integer DEFAULT 0 NOT NULL,
    rank_override integer,
    note text,
    updated_by_profile_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT leaderboard_adjustments_rank_override_check CHECK (((rank_override IS NULL) OR (rank_override > 0)))
);

CREATE TABLE public.leaderboard_announced_order (
    season_id uuid NOT NULL,
    ranks jsonb NOT NULL,
    announced_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.leaderboard_entries (
    id bigint NOT NULL,
    season_id uuid,
    split text DEFAULT 'main'::text NOT NULL,
    as_of_date date DEFAULT CURRENT_DATE NOT NULL,
    team_id uuid NOT NULL,
    matches_played integer DEFAULT 0 NOT NULL,
    wins integer DEFAULT 0 NOT NULL,
    losses integer DEFAULT 0 NOT NULL,
    map_wins integer DEFAULT 0 NOT NULL,
    map_losses integer DEFAULT 0 NOT NULL,
    round_wins integer DEFAULT 0 NOT NULL,
    round_losses integer DEFAULT 0 NOT NULL,
    points integer DEFAULT 0 NOT NULL,
    tiebreaker_score numeric(10,4) DEFAULT 0 NOT NULL,
    rank integer,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    import_batch_id uuid,
    round_diff integer DEFAULT 0 NOT NULL
);

CREATE SEQUENCE public.leaderboard_entries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.leaderboard_entries_id_seq OWNED BY public.leaderboard_entries.id;

CREATE TABLE public.matches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    season_id uuid,
    proposal_id uuid,
    stage text,
    status text DEFAULT 'scheduled'::text NOT NULL,
    approval_status text DEFAULT 'pending'::text NOT NULL,
    approval_notes text,
    best_of smallint DEFAULT 3 NOT NULL,
    scheduled_at timestamp with time zone,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    team_a_id uuid NOT NULL,
    team_b_id uuid NOT NULL,
    winner_team_id uuid,
    team_a_score smallint DEFAULT 0 NOT NULL,
    team_b_score smallint DEFAULT 0 NOT NULL,
    submitted_by_profile_id uuid,
    approved_by_profile_id uuid,
    approved_at timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    discord_review jsonb,
    veto_prep jsonb DEFAULT '{}'::jsonb NOT NULL,
    veto_run jsonb,
    veto_revision integer DEFAULT 0 NOT NULL,
    CONSTRAINT matches_approval_status_check CHECK ((approval_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text]))),
    CONSTRAINT matches_best_of_check CHECK ((best_of = ANY (ARRAY[1, 3, 5, 7]))),
    CONSTRAINT matches_check CHECK ((team_a_id <> team_b_id)),
    CONSTRAINT matches_check1 CHECK (((winner_team_id IS NULL) OR (winner_team_id = team_a_id) OR (winner_team_id = team_b_id))),
    CONSTRAINT matches_status_check CHECK ((status = ANY (ARRAY['scheduled'::text, 'live'::text, 'completed'::text, 'cancelled'::text])))
);

CREATE VIEW public.leaderboard_live AS
 WITH match_rows AS (
         SELECT m.id,
            m.season_id,
            m.team_a_id AS team_id,
            m.team_b_id AS opponent_id,
            m.team_a_score AS team_score,
            m.team_b_score AS opponent_score,
            m.winner_team_id
           FROM public.matches m
          WHERE ((m.status = 'completed'::text) AND (m.approval_status = 'approved'::text))
        UNION ALL
         SELECT m.id,
            m.season_id,
            m.team_b_id AS team_id,
            m.team_a_id AS opponent_id,
            m.team_b_score AS team_score,
            m.team_a_score AS opponent_score,
            m.winner_team_id
           FROM public.matches m
          WHERE ((m.status = 'completed'::text) AND (m.approval_status = 'approved'::text))
        )
 SELECT season_id,
    team_id,
    (count(*))::integer AS matches_played,
    (count(*) FILTER (WHERE (winner_team_id = team_id)))::integer AS wins,
    (count(*) FILTER (WHERE ((winner_team_id IS NOT NULL) AND (winner_team_id <> team_id))))::integer AS losses,
    (COALESCE(sum(team_score), (0)::bigint))::integer AS map_wins,
    (COALESCE(sum(opponent_score), (0)::bigint))::integer AS map_losses,
    (COALESCE(sum(team_score), (0)::bigint))::integer AS round_wins,
    (COALESCE(sum(opponent_score), (0)::bigint))::integer AS round_losses,
    (((count(*) FILTER (WHERE (winner_team_id = team_id)) * 3) + count(*) FILTER (WHERE (winner_team_id IS NULL))))::integer AS points,
        CASE
            WHEN (COALESCE(sum(opponent_score), (0)::bigint) = 0) THEN (COALESCE(sum(team_score), (0)::bigint))::numeric(10,4)
            ELSE round(((COALESCE(sum(team_score), (0)::bigint))::numeric / (NULLIF(sum(opponent_score), 0))::numeric), 4)
        END AS tiebreaker_score
   FROM match_rows mr
  GROUP BY season_id, team_id;

CREATE TABLE public.match_maps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    match_id uuid NOT NULL,
    map_order smallint NOT NULL,
    map_name text,
    team_a_rounds smallint,
    team_b_rounds smallint,
    imported_by_profile_id uuid,
    source_filename text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_voided boolean DEFAULT false NOT NULL
);

CREATE TABLE public.match_player_subs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    match_id uuid NOT NULL,
    puuid text,
    player_name text,
    is_sub boolean NOT NULL,
    note text,
    created_by_profile_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT match_player_subs_key_present CHECK (((puuid IS NOT NULL) OR (player_name IS NOT NULL)))
);

CREATE TABLE public.match_proposals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    season_id uuid,
    proposed_by_team_id uuid NOT NULL,
    opponent_team_id uuid NOT NULL,
    proposed_by_profile_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    best_of smallint DEFAULT 3 NOT NULL,
    proposed_start_at timestamp with time zone,
    notes text,
    approval_notes text,
    approved_by_profile_id uuid,
    approved_at timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT match_proposals_best_of_check CHECK ((best_of = ANY (ARRAY[1, 3, 5, 7]))),
    CONSTRAINT match_proposals_check CHECK ((proposed_by_team_id <> opponent_team_id)),
    CONSTRAINT match_proposals_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'withdrawn'::text, 'admin_review'::text, 'approved'::text, 'rejected'::text])))
);

CREATE TABLE public.match_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    match_id uuid NOT NULL,
    team_id uuid,
    submitted_by_profile_id uuid,
    status text NOT NULL,
    tracker_input text DEFAULT ''::text NOT NULL,
    region text DEFAULT 'na'::text NOT NULL,
    veto_lines text[] DEFAULT '{}'::text[] NOT NULL,
    forfeit_map jsonb,
    note text,
    review_reasons text[] DEFAULT '{}'::text[] NOT NULL,
    preview jsonb,
    reviewed_by_profile_id uuid,
    reviewed_at timestamp with time zone,
    review_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    series_forfeit jsonb,
    CONSTRAINT match_reports_status_check CHECK ((status = ANY (ARRAY['applied'::text, 'pending'::text, 'rejected'::text])))
);

CREATE TABLE public.match_stat_reassignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    match_id uuid NOT NULL,
    puuid text,
    player_name text,
    profile_id uuid NOT NULL,
    note text,
    created_by_profile_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    previous_profile_id uuid,
    CONSTRAINT match_stat_reassignments_key_present CHECK (((puuid IS NOT NULL) OR (player_name IS NOT NULL)))
);

CREATE TABLE public.match_streams (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    match_id uuid NOT NULL,
    platform text DEFAULT 'twitch'::text NOT NULL,
    stream_url text NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    status text DEFAULT 'scheduled'::text NOT NULL,
    added_by_profile_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT match_streams_platform_check CHECK ((platform = ANY (ARRAY['twitch'::text, 'youtube'::text, 'kick'::text, 'other'::text]))),
    CONSTRAINT match_streams_status_check CHECK ((status = ANY (ARRAY['scheduled'::text, 'live'::text, 'ended'::text])))
);

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    recipient_profile_id uuid NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    body text,
    link text,
    actor_profile_id uuid,
    entity_type text,
    entity_id uuid,
    dedupe_key text,
    actor_count integer DEFAULT 1 NOT NULL,
    is_read boolean DEFAULT false NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notifications_type_check CHECK ((type = ANY (ARRAY['signup_approved'::text, 'signup_rejected'::text, 'comment_reply'::text, 'comment_deleted'::text, 'comment_upvote'::text, 'result_report_resolved'::text, 'review_flag_resolved'::text, 'bug_report_resolved'::text, 'riot_account_reviewed'::text, 'accolade_awarded'::text, 'team_roster_added'::text, 'match_scheduled'::text, 'match_result'::text, 'match_cancelled'::text, 'pickem_opened'::text, 'pickem_scored'::text])))
);

CREATE TABLE public.pickem_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    season_id uuid NOT NULL,
    format text DEFAULT 'bracket'::text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    lock_at timestamp with time zone,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pickem_events_format_check CHECK ((format = ANY (ARRAY['bracket'::text, 'matchups'::text]))),
    CONSTRAINT pickem_events_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'open'::text, 'locked'::text, 'scored'::text])))
);

CREATE TABLE public.pickem_matches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    slot_key text NOT NULL,
    group_key text DEFAULT ''::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    label text DEFAULT ''::text NOT NULL,
    points integer DEFAULT 1 NOT NULL,
    team_a_id uuid,
    team_b_id uuid,
    feed_a jsonb,
    feed_b jsonb,
    linked_match_id uuid,
    actual_winner_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.pickem_submissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    season_id uuid NOT NULL,
    profile_id uuid NOT NULL,
    kind text DEFAULT 'final_buckets'::text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    score integer DEFAULT 0 NOT NULL,
    scored_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    event_id uuid,
    CONSTRAINT pickem_submissions_kind_check CHECK ((kind = ANY (ARRAY['final_buckets'::text, 'bracket'::text, 'matchups'::text])))
);

CREATE TABLE public.player_signups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    profile_id uuid NOT NULL,
    season_id uuid,
    discord_handle text,
    tracker_links jsonb DEFAULT '[]'::jsonb NOT NULL,
    current_rank text,
    peak_rank text,
    tracker_current_score numeric,
    tracker_peak_score numeric,
    computed_value numeric,
    manual_value_override numeric,
    status text DEFAULT 'pending'::text NOT NULL,
    admin_notes text,
    reviewed_by_profile_id uuid,
    reviewed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    manual_adjustment numeric DEFAULT 0 NOT NULL,
    alt_check jsonb,
    v26_comp_games integer,
    v26_comp_games_account text,
    v26_comp_games_checked_at timestamp with time zone,
    CONSTRAINT player_signups_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))
);

CREATE TABLE public.profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    auth0_sub text NOT NULL,
    display_name text,
    avatar_url text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    role text DEFAULT 'user'::text NOT NULL,
    comments_banned_until timestamp with time zone,
    comments_ban_reason text,
    display_name_is_custom boolean DEFAULT false NOT NULL,
    discord_id text,
    discord_username text
);

CREATE TABLE public.riot_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    profile_id uuid,
    riot_name text NOT NULL,
    riot_tag text,
    puuid text,
    is_primary boolean DEFAULT false NOT NULL,
    status text DEFAULT 'approved'::text NOT NULL,
    label text,
    display_name text,
    verified_at timestamp with time zone,
    first_seen_at timestamp with time zone,
    last_seen_at timestamp with time zone,
    linked_by uuid,
    linked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    rank text,
    rank_updated_at timestamp with time zone,
    CONSTRAINT riot_accounts_check CHECK (((NOT is_primary) OR (profile_id IS NOT NULL))),
    CONSTRAINT riot_accounts_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))
);

COMMENT ON COLUMN public.riot_accounts.rank_updated_at IS 'When the match the current rank came from was played.';

CREATE VIEW public.player_directory WITH (security_invoker='true') AS
 SELECT p.id AS profile_id,
    p.display_name,
    p.display_name_is_custom,
    p.avatar_url,
    p.role,
    p.discord_id,
    p.discord_username,
    primary_account.riot_name,
    primary_account.riot_tag,
    primary_account.puuid,
    COALESCE(accounts.puuids, '{}'::text[]) AS puuids,
    COALESCE(accounts.riot_ids, '{}'::text[]) AS riot_ids,
    latest_signup.season_id AS latest_signup_season_id,
    latest_signup.status AS latest_signup_status,
    latest_signup.discord_handle AS latest_signup_discord_handle
   FROM (((public.profiles p
     LEFT JOIN LATERAL ( SELECT a.riot_name,
            a.riot_tag,
            a.puuid
           FROM public.riot_accounts a
          WHERE ((a.profile_id = p.id) AND a.is_primary)) primary_account ON (true))
     LEFT JOIN LATERAL ( SELECT array_agg(a.puuid ORDER BY a.is_primary DESC, a.created_at) FILTER (WHERE (a.puuid IS NOT NULL)) AS puuids,
            array_agg(
                CASE
                    WHEN (a.riot_tag IS NULL) THEN a.riot_name
                    ELSE ((a.riot_name || '#'::text) || a.riot_tag)
                END ORDER BY a.is_primary DESC, a.created_at) AS riot_ids
           FROM public.riot_accounts a
          WHERE ((a.profile_id = p.id) AND (a.status = 'approved'::text))) accounts ON (true))
     LEFT JOIN LATERAL ( SELECT s.season_id,
            s.status,
            s.discord_handle
           FROM public.player_signups s
          WHERE (s.profile_id = p.id)
          ORDER BY s.updated_at DESC
         LIMIT 1) latest_signup ON (true));

CREATE TABLE public.player_match_map_stats (
    id bigint NOT NULL,
    match_map_id uuid NOT NULL,
    match_id uuid NOT NULL,
    profile_id uuid,
    team_id uuid,
    player_name text,
    agents text,
    games integer,
    games_won integer,
    games_lost integer,
    rounds integer,
    rounds_won integer,
    rounds_lost integer,
    acs double precision,
    kd double precision,
    kast_pct double precision,
    adr double precision,
    kills integer,
    deaths integer,
    assists integer,
    fk integer,
    fd integer,
    hs_pct double precision,
    econ_rating double precision,
    kpg double precision,
    kpr double precision,
    dpg double precision,
    dpr double precision,
    apg double precision,
    apr double precision,
    fkpg double precision,
    fdpg double precision,
    plants integer,
    plants_per_game double precision,
    defuses integer,
    defuses_per_game double precision,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    mk_2k integer,
    mk_3k integer,
    mk_4k integer,
    mk_5k integer,
    clutches_won integer,
    clutches_attempted integer,
    puuid text,
    mk_6k integer,
    mk_7k integer
);

COMMENT ON COLUMN public.player_match_map_stats.metadata IS 'Riot puuid and the full clutch/multikill breakdown for API-imported maps.';

COMMENT ON COLUMN public.player_match_map_stats.mk_5k IS 'Rounds with exactly five kills — an ace.';

COMMENT ON COLUMN public.player_match_map_stats.clutches_attempted IS 'Rounds entered as the last player alive against at least one opponent.';

COMMENT ON COLUMN public.player_match_map_stats.mk_6k IS 'Rounds with exactly six kills — only possible after a revive.';

COMMENT ON COLUMN public.player_match_map_stats.mk_7k IS 'Rounds with seven or more kills.';

CREATE SEQUENCE public.player_match_map_stats_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.player_match_map_stats_id_seq OWNED BY public.player_match_map_stats.id;

CREATE TABLE public.player_match_stats (
    id bigint NOT NULL,
    match_id uuid NOT NULL,
    profile_id uuid NOT NULL,
    team_id uuid NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    reviewed_by_profile_id uuid,
    reviewed_at timestamp with time zone,
    review_notes text,
    agents text,
    games integer,
    games_won integer,
    games_lost integer,
    rounds integer,
    rounds_won integer,
    rounds_lost integer,
    acs double precision,
    kd double precision,
    kast_pct double precision,
    adr double precision,
    kills integer,
    deaths integer,
    assists integer,
    fk integer,
    fd integer,
    hs_pct double precision,
    econ_rating double precision,
    kpg double precision,
    kpr double precision,
    dpg double precision,
    dpr double precision,
    apg double precision,
    apr double precision,
    fkpg double precision,
    fdpg double precision,
    plants integer,
    plants_per_game double precision,
    defuses integer,
    defuses_per_game double precision,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT player_match_stats_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'rejected'::text])))
);

CREATE SEQUENCE public.player_match_stats_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.player_match_stats_id_seq OWNED BY public.player_match_stats.id;

CREATE TABLE public.player_registration (
    id integer NOT NULL,
    profile_id uuid NOT NULL,
    riot_id character varying(255) NOT NULL,
    pronouns character varying(50) NOT NULL,
    tracker_links jsonb DEFAULT '[]'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    rank_label text,
    rank_value numeric(6,2),
    rank_updated_at timestamp with time zone,
    rank_updated_by_profile_id uuid
);

CREATE SEQUENCE public.player_registration_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.player_registration_id_seq OWNED BY public.player_registration.id;

CREATE TABLE public.rate_limit_buckets (
    key text NOT NULL,
    window_start timestamp with time zone NOT NULL,
    hits integer NOT NULL
);

CREATE TABLE public.review_flags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    reporter_profile_id uuid NOT NULL,
    reason text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    reviewed_by_profile_id uuid,
    reviewed_at timestamp with time zone,
    review_notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT review_flags_entity_type_check CHECK ((entity_type = ANY (ARRAY['match'::text, 'player'::text]))),
    CONSTRAINT review_flags_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'resolved'::text, 'dismissed'::text])))
);

CREATE TABLE public.riot_rank_history (
    id bigint NOT NULL,
    puuid text NOT NULL,
    rank text NOT NULL,
    observed_at timestamp with time zone NOT NULL,
    match_id uuid,
    season_id uuid,
    source text DEFAULT 'match'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT riot_rank_history_source_check CHECK ((source = ANY (ARRAY['match'::text, 'lookup'::text])))
);

CREATE SEQUENCE public.riot_rank_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.riot_rank_history_id_seq OWNED BY public.riot_rank_history.id;

CREATE TABLE public.riot_season_ranks (
    puuid text NOT NULL,
    season_id uuid NOT NULL,
    rank text NOT NULL,
    window_start timestamp with time zone NOT NULL,
    window_end timestamp with time zone NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.scrim_listings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    profile_id uuid NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    availability_text text NOT NULL,
    headline text,
    details text,
    contact_value text NOT NULL,
    preferred_region text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT scrim_listings_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'archived'::text])))
);

CREATE TABLE public.scrim_offers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    team_id uuid,
    profile_id uuid,
    created_by uuid,
    proposed_at timestamp with time zone NOT NULL,
    note text,
    status text DEFAULT 'pending'::text NOT NULL,
    thread_claimed_at timestamp with time zone,
    discord_thread_id text,
    discord_message_id text,
    discord_status text,
    thread_closed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    block_count smallint,
    discord_prompt_version integer DEFAULT 0 NOT NULL,
    CONSTRAINT scrim_offers_block_count_check CHECK (((block_count >= 1) AND (block_count <= 10))),
    CONSTRAINT scrim_offers_note_check CHECK (((note IS NULL) OR (char_length(note) <= 500))),
    CONSTRAINT scrim_offers_side_check CHECK ((num_nonnulls(team_id, profile_id) = 1)),
    CONSTRAINT scrim_offers_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'withdrawn'::text, 'cancelled'::text])))
);

CREATE TABLE public.scrim_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid,
    profile_id uuid,
    created_by uuid,
    window_start timestamp with time zone NOT NULL,
    window_end timestamp with time zone NOT NULL,
    map_count smallint NOT NULL,
    maps text[] DEFAULT '{}'::text[] NOT NULL,
    note text,
    status text DEFAULT 'open'::text NOT NULL,
    accepted_offer_id uuid,
    scheduled_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    cancelled_by uuid,
    announced_at timestamp with time zone,
    discord_message_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    time_crunch text,
    CONSTRAINT scrim_requests_booking_check CHECK (((status <> 'booked'::text) OR ((accepted_offer_id IS NOT NULL) AND (scheduled_at IS NOT NULL)))),
    CONSTRAINT scrim_requests_map_count_check CHECK (((map_count >= 1) AND (map_count <= 10))),
    CONSTRAINT scrim_requests_note_check CHECK (((note IS NULL) OR (char_length(note) <= 500))),
    CONSTRAINT scrim_requests_side_check CHECK ((num_nonnulls(team_id, profile_id) = 1)),
    CONSTRAINT scrim_requests_status_check CHECK ((status = ANY (ARRAY['open'::text, 'booked'::text, 'withdrawn'::text, 'closed'::text]))),
    CONSTRAINT scrim_requests_time_crunch_check CHECK (((time_crunch IS NULL) OR (char_length(time_crunch) <= 200))),
    CONSTRAINT scrim_requests_window_check CHECK ((window_end > window_start))
);

CREATE TABLE public.scrim_slot_claims (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slot_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    team_name text NOT NULL,
    rep_name text NOT NULL,
    discord_handle text NOT NULL,
    message text,
    manage_token_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT scrim_slot_claims_discord_handle_check CHECK (((char_length(TRIM(BOTH FROM discord_handle)) >= 2) AND (char_length(TRIM(BOTH FROM discord_handle)) <= 64))),
    CONSTRAINT scrim_slot_claims_rep_name_check CHECK (((char_length(TRIM(BOTH FROM rep_name)) >= 2) AND (char_length(TRIM(BOTH FROM rep_name)) <= 80))),
    CONSTRAINT scrim_slot_claims_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'rejected'::text, 'withdrawn'::text]))),
    CONSTRAINT scrim_slot_claims_team_name_check CHECK (((char_length(TRIM(BOTH FROM team_name)) >= 2) AND (char_length(TRIM(BOTH FROM team_name)) <= 80)))
);

CREATE TABLE public.scrim_slots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slot_type text DEFAULT 'open'::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    team_name text NOT NULL,
    rep_name text NOT NULL,
    discord_handle text NOT NULL,
    target_team_name text,
    scheduled_at timestamp with time zone NOT NULL,
    notes text,
    accepted_claim_id uuid,
    manage_token_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT scrim_slots_check CHECK (((slot_type = 'open'::text) OR (char_length(TRIM(BOTH FROM COALESCE(target_team_name, ''::text))) >= 2))),
    CONSTRAINT scrim_slots_discord_handle_check CHECK (((char_length(TRIM(BOTH FROM discord_handle)) >= 2) AND (char_length(TRIM(BOTH FROM discord_handle)) <= 64))),
    CONSTRAINT scrim_slots_rep_name_check CHECK (((char_length(TRIM(BOTH FROM rep_name)) >= 2) AND (char_length(TRIM(BOTH FROM rep_name)) <= 80))),
    CONSTRAINT scrim_slots_slot_type_check CHECK ((slot_type = ANY (ARRAY['open'::text, 'targeted'::text]))),
    CONSTRAINT scrim_slots_status_check CHECK ((status = ANY (ARRAY['open'::text, 'pending_selection'::text, 'filled'::text, 'cancelled'::text, 'expired'::text]))),
    CONSTRAINT scrim_slots_team_name_check CHECK (((char_length(TRIM(BOTH FROM team_name)) >= 2) AND (char_length(TRIM(BOTH FROM team_name)) <= 80)))
);

CREATE TABLE public.seasons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    starts_on date,
    ends_on date,
    is_active boolean DEFAULT true NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    winner_team_id uuid,
    runner_up_team_id uuid,
    mvp_profile_id uuid,
    final_leaderboard_batch_id uuid,
    summary text,
    logo_path text,
    kind text DEFAULT 'rivals'::text NOT NULL,
    signups_open boolean DEFAULT false NOT NULL,
    third_place_team_id uuid,
    champion_clip_url text,
    calculator_opens_at timestamp with time zone,
    performance_scale jsonb,
    CONSTRAINT seasons_check CHECK (((ends_on IS NULL) OR (starts_on IS NULL) OR (ends_on >= starts_on))),
    CONSTRAINT seasons_kind_check CHECK ((kind = ANY (ARRAY['rivals'::text, 'external'::text])))
);

CREATE TABLE public.site_content (
    key text NOT NULL,
    document jsonb NOT NULL,
    updated_by_profile_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT site_content_key_check CHECK ((key ~ '^[a-z0-9-]+$'::text))
);

CREATE TABLE public.stat_import_batches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    uploaded_by_profile_id uuid NOT NULL,
    season_id uuid,
    source_filename text NOT NULL,
    source_storage_path text,
    source_hash text,
    status text DEFAULT 'uploaded'::text NOT NULL,
    dry_run boolean DEFAULT true NOT NULL,
    row_count integer DEFAULT 0 NOT NULL,
    accepted_count integer DEFAULT 0 NOT NULL,
    rejected_count integer DEFAULT 0 NOT NULL,
    approval_notes text,
    approved_by_profile_id uuid,
    approved_at timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    display_name text,
    import_kind text DEFAULT 'weekly'::text NOT NULL,
    week_label text,
    sort_order integer,
    section text,
    CONSTRAINT stat_import_batches_import_kind_check CHECK ((import_kind = ANY (ARRAY['weekly'::text, 'aggregate'::text]))),
    CONSTRAINT stat_import_batches_status_check CHECK ((status = ANY (ARRAY['uploaded'::text, 'validated'::text, 'approved'::text, 'rejected'::text, 'applied'::text])))
);

CREATE TABLE public.stat_import_errors (
    id bigint NOT NULL,
    batch_id uuid NOT NULL,
    row_number integer NOT NULL,
    field_name text,
    error_code text,
    error_message text NOT NULL,
    row_payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.stat_import_errors_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.stat_import_errors_id_seq OWNED BY public.stat_import_errors.id;

CREATE TABLE public.stat_record_overrides (
    track text NOT NULL,
    category text NOT NULL,
    is_hidden boolean DEFAULT false NOT NULL,
    title text,
    description text,
    value_text text,
    unit text,
    profile_id uuid,
    player_name text,
    team_id uuid,
    updated_by_profile_id uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    entry_key text DEFAULT ''::text NOT NULL,
    label text
);

CREATE TABLE public.stat_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    category text NOT NULL,
    value double precision NOT NULL,
    holder_kind text NOT NULL,
    profile_id uuid,
    player_name text,
    puuid text,
    team_id uuid,
    opponent_team_id uuid,
    season_id uuid,
    match_id uuid NOT NULL,
    match_map_id uuid,
    player_match_map_stat_id bigint,
    map_name text,
    map_order smallint,
    agents text,
    stage text,
    achieved_at timestamp with time zone,
    superseded_at timestamp with time zone,
    superseded_by_value double precision,
    tie_count integer DEFAULT 0 NOT NULL,
    context jsonb DEFAULT '{}'::jsonb NOT NULL,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    track text DEFAULT 'rivals'::text NOT NULL,
    rank smallint,
    CONSTRAINT stat_records_holder_kind_check CHECK ((holder_kind = ANY (ARRAY['player'::text, 'team'::text])))
);

CREATE TABLE public.team_invites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    invited_profile_id uuid,
    invited_email text,
    invited_by_profile_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    role text DEFAULT 'player'::text NOT NULL,
    message text,
    expires_at timestamp with time zone,
    responded_at timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT team_invites_check CHECK (((invited_profile_id IS NOT NULL) OR (invited_email IS NOT NULL))),
    CONSTRAINT team_invites_role_check CHECK ((role = ANY (ARRAY['player'::text, 'captain'::text, 'substitute'::text, 'coach'::text, 'manager'::text]))),
    CONSTRAINT team_invites_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'cancelled'::text, 'expired'::text])))
);

CREATE TABLE public.team_memberships (
    id bigint NOT NULL,
    team_id uuid NOT NULL,
    profile_id uuid,
    role text DEFAULT 'player'::text NOT NULL,
    joined_at date DEFAULT CURRENT_DATE NOT NULL,
    left_at date,
    is_active boolean DEFAULT true NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    player_name text,
    season_id uuid,
    puuid text,
    CONSTRAINT team_memberships_check CHECK (((left_at IS NULL) OR (left_at >= joined_at))),
    CONSTRAINT team_memberships_profile_or_name_required CHECK (((profile_id IS NOT NULL) OR (player_name IS NOT NULL))),
    CONSTRAINT team_memberships_role_check CHECK ((role = ANY (ARRAY['player'::text, 'captain'::text, 'substitute'::text, 'coach'::text, 'manager'::text])))
);

CREATE SEQUENCE public.team_memberships_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.team_memberships_id_seq OWNED BY public.team_memberships.id;

CREATE TABLE public.team_roster_announcements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    previous_id uuid,
    kind text NOT NULL,
    roster jsonb DEFAULT '[]'::jsonb NOT NULL,
    changes jsonb DEFAULT '[]'::jsonb NOT NULL,
    published_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT team_roster_announcements_kind_check CHECK ((kind = ANY (ARRAY['initial'::text, 'update'::text])))
);

CREATE TABLE public.teams (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    tag text,
    org text,
    logo_path text,
    status text DEFAULT 'active'::text NOT NULL,
    approval_status text DEFAULT 'pending'::text NOT NULL,
    approval_notes text,
    submitted_by_profile_id uuid,
    approved_by_profile_id uuid,
    approved_at timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    season_id uuid,
    discord_role_id text,
    CONSTRAINT teams_approval_status_check CHECK ((approval_status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'disabled'::text]))),
    CONSTRAINT teams_discord_role_id_check CHECK (((discord_role_id IS NULL) OR (discord_role_id ~ '^\d{5,25}$'::text))),
    CONSTRAINT teams_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'disbanded'::text])))
);

ALTER TABLE ONLY public.admin_actions ALTER COLUMN id SET DEFAULT nextval('public.admin_actions_id_seq'::regclass);

ALTER TABLE ONLY public.leaderboard_entries ALTER COLUMN id SET DEFAULT nextval('public.leaderboard_entries_id_seq'::regclass);

ALTER TABLE ONLY public.player_match_map_stats ALTER COLUMN id SET DEFAULT nextval('public.player_match_map_stats_id_seq'::regclass);

ALTER TABLE ONLY public.player_match_stats ALTER COLUMN id SET DEFAULT nextval('public.player_match_stats_id_seq'::regclass);

ALTER TABLE ONLY public.player_registration ALTER COLUMN id SET DEFAULT nextval('public.player_registration_id_seq'::regclass);

ALTER TABLE ONLY public.riot_rank_history ALTER COLUMN id SET DEFAULT nextval('public.riot_rank_history_id_seq'::regclass);

ALTER TABLE ONLY public.rivals_group_stats ALTER COLUMN id SET DEFAULT nextval('public.clash_group_stats_id_seq'::regclass);

ALTER TABLE ONLY public.stat_import_errors ALTER COLUMN id SET DEFAULT nextval('public.stat_import_errors_id_seq'::regclass);

ALTER TABLE ONLY public.team_memberships ALTER COLUMN id SET DEFAULT nextval('public.team_memberships_id_seq'::regclass);

ALTER TABLE ONLY public.accolade_assignments
    ADD CONSTRAINT accolade_assignments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.accolade_auto_dismissals
    ADD CONSTRAINT accolade_auto_dismissals_pkey PRIMARY KEY (accolade_id, profile_id, season_id);

ALTER TABLE ONLY public.accolades
    ADD CONSTRAINT accolades_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.admin_actions
    ADD CONSTRAINT admin_actions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_slug_key UNIQUE (slug);

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.rivals_group_stats
    ADD CONSTRAINT clash_group_stats_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.comment_reports
    ADD CONSTRAINT comment_reports_comment_id_reporter_profile_id_key UNIQUE (comment_id, reporter_profile_id);

ALTER TABLE ONLY public.comment_reports
    ADD CONSTRAINT comment_reports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.comment_votes
    ADD CONSTRAINT comment_votes_pkey PRIMARY KEY (comment_id, profile_id);

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.discord_match_events
    ADD CONSTRAINT discord_match_events_pkey PRIMARY KEY (guild_event_id);

ALTER TABLE ONLY public.discord_posts
    ADD CONSTRAINT discord_posts_kind_subject_channel_key UNIQUE (kind, subject_id, channel);

ALTER TABLE ONLY public.discord_posts
    ADD CONSTRAINT discord_posts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.discord_thread_vetoes
    ADD CONSTRAINT discord_thread_vetoes_pkey PRIMARY KEY (thread_id);

ALTER TABLE ONLY public.hall_of_fame_entries
    ADD CONSTRAINT hall_of_fame_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.leaderboard_adjustments
    ADD CONSTRAINT leaderboard_adjustments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.leaderboard_adjustments
    ADD CONSTRAINT leaderboard_adjustments_season_id_team_id_key UNIQUE (season_id, team_id);

ALTER TABLE ONLY public.leaderboard_announced_order
    ADD CONSTRAINT leaderboard_announced_order_pkey PRIMARY KEY (season_id);

ALTER TABLE ONLY public.leaderboard_entries
    ADD CONSTRAINT leaderboard_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.leaderboard_entries
    ADD CONSTRAINT leaderboard_entries_season_id_split_as_of_date_team_id_key UNIQUE (season_id, split, as_of_date, team_id);

ALTER TABLE ONLY public.match_maps
    ADD CONSTRAINT match_maps_match_id_map_order_key UNIQUE (match_id, map_order);

ALTER TABLE ONLY public.match_maps
    ADD CONSTRAINT match_maps_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.match_player_subs
    ADD CONSTRAINT match_player_subs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.match_proposals
    ADD CONSTRAINT match_proposals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.match_reports
    ADD CONSTRAINT match_reports_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.match_stat_reassignments
    ADD CONSTRAINT match_stat_reassignments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.match_streams
    ADD CONSTRAINT match_streams_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_proposal_id_key UNIQUE (proposal_id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pickem_events
    ADD CONSTRAINT pickem_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pickem_events
    ADD CONSTRAINT pickem_events_season_format_key UNIQUE (season_id, format);

ALTER TABLE ONLY public.pickem_matches
    ADD CONSTRAINT pickem_matches_event_id_slot_key_key UNIQUE (event_id, slot_key);

ALTER TABLE ONLY public.pickem_matches
    ADD CONSTRAINT pickem_matches_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pickem_submissions
    ADD CONSTRAINT pickem_submissions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pickem_submissions
    ADD CONSTRAINT pickem_submissions_season_id_profile_id_kind_key UNIQUE (season_id, profile_id, kind);

ALTER TABLE ONLY public.player_match_map_stats
    ADD CONSTRAINT player_match_map_stats_match_map_id_profile_id_key UNIQUE (match_map_id, profile_id);

ALTER TABLE ONLY public.player_match_map_stats
    ADD CONSTRAINT player_match_map_stats_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.player_match_stats
    ADD CONSTRAINT player_match_stats_match_id_profile_id_key UNIQUE (match_id, profile_id);

ALTER TABLE ONLY public.player_match_stats
    ADD CONSTRAINT player_match_stats_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.player_registration
    ADD CONSTRAINT player_registration_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.player_registration
    ADD CONSTRAINT player_registration_profile_id_key UNIQUE (profile_id);

ALTER TABLE ONLY public.player_signups
    ADD CONSTRAINT player_signups_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.player_signups
    ADD CONSTRAINT player_signups_profile_id_season_id_key UNIQUE (profile_id, season_id);

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_auth0_sub_key UNIQUE (auth0_sub);

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.rate_limit_buckets
    ADD CONSTRAINT rate_limit_buckets_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.review_flags
    ADD CONSTRAINT review_flags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.riot_accounts
    ADD CONSTRAINT riot_accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.riot_rank_history
    ADD CONSTRAINT riot_rank_history_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.riot_rank_history
    ADD CONSTRAINT riot_rank_history_puuid_match_id_key UNIQUE (puuid, match_id);

ALTER TABLE ONLY public.riot_season_ranks
    ADD CONSTRAINT riot_season_ranks_pkey PRIMARY KEY (puuid, season_id);

ALTER TABLE ONLY public.scrim_listings
    ADD CONSTRAINT scrim_listings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.scrim_listings
    ADD CONSTRAINT scrim_listings_profile_id_key UNIQUE (profile_id);

ALTER TABLE ONLY public.scrim_offers
    ADD CONSTRAINT scrim_offers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.scrim_requests
    ADD CONSTRAINT scrim_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.scrim_slot_claims
    ADD CONSTRAINT scrim_slot_claims_manage_token_hash_key UNIQUE (manage_token_hash);

ALTER TABLE ONLY public.scrim_slot_claims
    ADD CONSTRAINT scrim_slot_claims_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.scrim_slots
    ADD CONSTRAINT scrim_slots_manage_token_hash_key UNIQUE (manage_token_hash);

ALTER TABLE ONLY public.scrim_slots
    ADD CONSTRAINT scrim_slots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_code_key UNIQUE (code);

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.site_content
    ADD CONSTRAINT site_content_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.stat_import_batches
    ADD CONSTRAINT stat_import_batches_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.stat_import_errors
    ADD CONSTRAINT stat_import_errors_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.stat_record_overrides
    ADD CONSTRAINT stat_record_overrides_pkey PRIMARY KEY (track, category, entry_key);

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.team_roster_announcements
    ADD CONSTRAINT team_roster_announcements_chain_key UNIQUE NULLS NOT DISTINCT (team_id, previous_id);

ALTER TABLE ONLY public.team_roster_announcements
    ADD CONSTRAINT team_roster_announcements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_pkey PRIMARY KEY (id);

ALTER TABLE public.teams
    ADD CONSTRAINT teams_tag_letters_len_check CHECK (((tag IS NOT NULL) AND (tag ~ '^[A-Za-z0-9]{2,4}$'::text))) NOT VALID;

CREATE INDEX accolade_assignments_accolade_idx ON public.accolade_assignments USING btree (accolade_id);

CREATE UNIQUE INDEX accolade_assignments_auto_unique ON public.accolade_assignments USING btree (accolade_id, profile_id, season_id) WHERE (source = 'auto'::text);

CREATE INDEX accolade_assignments_profile_idx ON public.accolade_assignments USING btree (profile_id);

CREATE INDEX accolade_assignments_season_idx ON public.accolade_assignments USING btree (season_id) WHERE (season_id IS NOT NULL);

CREATE INDEX admin_actions_action_type_idx ON public.admin_actions USING btree (action_type);

CREATE INDEX admin_actions_admin_idx ON public.admin_actions USING btree (admin_profile_id);

CREATE INDEX admin_actions_created_at_idx ON public.admin_actions USING btree (created_at DESC);

CREATE INDEX admin_actions_target_idx ON public.admin_actions USING btree (target_table, target_id);

CREATE INDEX articles_author_idx ON public.articles USING btree (author_profile_id);

CREATE INDEX articles_published_idx ON public.articles USING btree (pinned DESC, published_at DESC) WHERE (status = 'published'::text);

CREATE INDEX bug_reports_created_at_idx ON public.bug_reports USING btree (created_at DESC);

CREATE INDEX bug_reports_status_idx ON public.bug_reports USING btree (status);

CREATE INDEX comment_reports_comment_idx ON public.comment_reports USING btree (comment_id);

CREATE INDEX comment_reports_status_idx ON public.comment_reports USING btree (status);

CREATE INDEX comment_votes_comment_idx ON public.comment_votes USING btree (comment_id);

CREATE INDEX comment_votes_profile_idx ON public.comment_votes USING btree (profile_id);

CREATE INDEX comments_created_idx ON public.comments USING btree (created_at);

CREATE INDEX comments_entity_idx ON public.comments USING btree (entity_type, entity_id);

CREATE INDEX comments_parent_idx ON public.comments USING btree (parent_id);

CREATE INDEX comments_profile_idx ON public.comments USING btree (profile_id);

CREATE INDEX discord_match_events_match_idx ON public.discord_match_events USING btree (match_id);

CREATE UNIQUE INDEX discord_match_events_one_open_per_match ON public.discord_match_events USING btree (match_id) WHERE ((closed_at IS NULL) AND (match_id IS NOT NULL));

CREATE INDEX discord_posts_subject_idx ON public.discord_posts USING btree (subject_id);

CREATE INDEX discord_thread_vetoes_orphaned_idx ON public.discord_thread_vetoes USING btree (orphaned_at) WHERE (orphaned_at IS NOT NULL);

CREATE INDEX hall_of_fame_match_idx ON public.hall_of_fame_entries USING btree (match_id);

CREATE INDEX hall_of_fame_profile_idx ON public.hall_of_fame_entries USING btree (profile_id);

CREATE INDEX hall_of_fame_season_idx ON public.hall_of_fame_entries USING btree (season_id);

CREATE INDEX hall_of_fame_sort_idx ON public.hall_of_fame_entries USING btree (sort_order);

CREATE INDEX hall_of_fame_type_idx ON public.hall_of_fame_entries USING btree (entry_type);

CREATE INDEX idx_profiles_role ON public.profiles USING btree (role);

CREATE INDEX leaderboard_adjustments_season_idx ON public.leaderboard_adjustments USING btree (season_id);

CREATE INDEX leaderboard_entries_import_batch_idx ON public.leaderboard_entries USING btree (import_batch_id);

CREATE INDEX leaderboard_entries_lookup_idx ON public.leaderboard_entries USING btree (season_id, split, as_of_date, rank);

CREATE INDEX match_maps_match_idx ON public.match_maps USING btree (match_id);

CREATE INDEX match_player_subs_match_idx ON public.match_player_subs USING btree (match_id);

CREATE UNIQUE INDEX match_player_subs_match_key_unique ON public.match_player_subs USING btree (match_id, COALESCE(puuid, player_name));

CREATE INDEX match_proposals_status_idx ON public.match_proposals USING btree (status);

CREATE INDEX match_proposals_team_a_idx ON public.match_proposals USING btree (proposed_by_team_id);

CREATE INDEX match_proposals_team_b_idx ON public.match_proposals USING btree (opponent_team_id);

CREATE INDEX match_reports_match_idx ON public.match_reports USING btree (match_id, created_at DESC);

CREATE INDEX match_reports_pending_idx ON public.match_reports USING btree (created_at DESC) WHERE (status = 'pending'::text);

CREATE INDEX match_stat_reassignments_match_idx ON public.match_stat_reassignments USING btree (match_id);

CREATE UNIQUE INDEX match_stat_reassignments_match_key_unique ON public.match_stat_reassignments USING btree (match_id, COALESCE(puuid, player_name));

CREATE INDEX match_stat_reassignments_profile_idx ON public.match_stat_reassignments USING btree (profile_id);

CREATE INDEX match_streams_match_idx ON public.match_streams USING btree (match_id);

CREATE UNIQUE INDEX match_streams_primary_unique ON public.match_streams USING btree (match_id) WHERE (is_primary = true);

CREATE INDEX matches_approval_status_idx ON public.matches USING btree (approval_status);

CREATE INDEX matches_discord_review_idx ON public.matches USING btree (((discord_review IS NOT NULL))) WHERE (discord_review IS NOT NULL);

CREATE INDEX matches_scheduled_at_idx ON public.matches USING btree (scheduled_at);

CREATE INDEX matches_season_idx ON public.matches USING btree (season_id);

CREATE INDEX matches_stage_idx ON public.matches USING btree (stage);

CREATE INDEX matches_status_idx ON public.matches USING btree (status);

CREATE INDEX matches_team_a_idx ON public.matches USING btree (team_a_id);

CREATE INDEX matches_team_b_idx ON public.matches USING btree (team_b_id);

CREATE INDEX notifications_dedupe_idx ON public.notifications USING btree (recipient_profile_id, dedupe_key) WHERE ((is_read = false) AND (dedupe_key IS NOT NULL));

CREATE INDEX notifications_recipient_idx ON public.notifications USING btree (recipient_profile_id, is_read, created_at DESC);

CREATE INDEX pickem_events_season_idx ON public.pickem_events USING btree (season_id);

CREATE INDEX pickem_matches_event_idx ON public.pickem_matches USING btree (event_id);

CREATE INDEX pickem_submissions_event_idx ON public.pickem_submissions USING btree (event_id);

CREATE INDEX pickem_submissions_profile_idx ON public.pickem_submissions USING btree (profile_id);

CREATE INDEX pickem_submissions_season_idx ON public.pickem_submissions USING btree (season_id);

CREATE INDEX player_match_map_stats_map_idx ON public.player_match_map_stats USING btree (match_map_id);

CREATE INDEX player_match_map_stats_match_idx ON public.player_match_map_stats USING btree (match_id);

CREATE INDEX player_match_map_stats_metadata_puuid_idx ON public.player_match_map_stats USING btree (((metadata ->> 'puuid'::text))) WHERE (metadata ? 'puuid'::text);

CREATE INDEX player_match_map_stats_player_name_trgm_idx ON public.player_match_map_stats USING gin (player_name extensions.gin_trgm_ops);

CREATE INDEX player_match_map_stats_profile_idx ON public.player_match_map_stats USING btree (profile_id);

CREATE INDEX player_match_map_stats_puuid_idx ON public.player_match_map_stats USING btree (puuid) WHERE (puuid IS NOT NULL);

CREATE INDEX player_match_map_stats_unlinked_idx ON public.player_match_map_stats USING btree (player_name) WHERE (profile_id IS NULL);

CREATE INDEX player_match_stats_match_idx ON public.player_match_stats USING btree (match_id);

CREATE INDEX player_match_stats_profile_idx ON public.player_match_stats USING btree (profile_id);

CREATE INDEX player_match_stats_status_idx ON public.player_match_stats USING btree (status);

CREATE INDEX player_match_stats_team_idx ON public.player_match_stats USING btree (team_id);

CREATE INDEX player_registration_rank_label_idx ON public.player_registration USING btree (rank_label);

CREATE INDEX player_signups_profile_idx ON public.player_signups USING btree (profile_id);

CREATE INDEX player_signups_season_idx ON public.player_signups USING btree (season_id);

CREATE INDEX player_signups_status_idx ON public.player_signups USING btree (status);

CREATE UNIQUE INDEX profiles_discord_id_unique ON public.profiles USING btree (discord_id) WHERE (discord_id IS NOT NULL);

CREATE INDEX profiles_display_name_trgm_idx ON public.profiles USING gin (display_name extensions.gin_trgm_ops);

CREATE INDEX review_flags_entity_idx ON public.review_flags USING btree (entity_type, entity_id);

CREATE UNIQUE INDEX review_flags_pending_unique ON public.review_flags USING btree (entity_type, entity_id, reporter_profile_id) WHERE (status = 'pending'::text);

CREATE INDEX review_flags_status_idx ON public.review_flags USING btree (status);

CREATE INDEX riot_accounts_name_idx ON public.riot_accounts USING btree (lower(riot_name));

CREATE UNIQUE INDEX riot_accounts_one_primary ON public.riot_accounts USING btree (profile_id) WHERE is_primary;

CREATE UNIQUE INDEX riot_accounts_owned_name_tag_unique ON public.riot_accounts USING btree (lower(riot_name), lower(COALESCE(riot_tag, ''::text))) WHERE (profile_id IS NOT NULL);

CREATE INDEX riot_accounts_profile_idx ON public.riot_accounts USING btree (profile_id) WHERE (profile_id IS NOT NULL);

CREATE UNIQUE INDEX riot_accounts_puuid_unique ON public.riot_accounts USING btree (puuid) WHERE (puuid IS NOT NULL);

CREATE INDEX riot_accounts_riot_name_trgm_idx ON public.riot_accounts USING gin (riot_name extensions.gin_trgm_ops);

CREATE INDEX riot_accounts_unowned_idx ON public.riot_accounts USING btree (last_seen_at DESC) WHERE (profile_id IS NULL);

CREATE INDEX riot_rank_history_puuid_observed_idx ON public.riot_rank_history USING btree (puuid, observed_at DESC);

CREATE INDEX riot_rank_history_season_idx ON public.riot_rank_history USING btree (season_id);

CREATE INDEX riot_season_ranks_season_idx ON public.riot_season_ranks USING btree (season_id);

CREATE INDEX rivals_group_stats_batch_idx ON public.rivals_group_stats USING btree (import_batch_id);

CREATE INDEX rivals_group_stats_player_idx ON public.rivals_group_stats USING btree (player_name);

CREATE INDEX rivals_group_stats_player_name_trgm_idx ON public.rivals_group_stats USING gin (player_name extensions.gin_trgm_ops);

CREATE INDEX rivals_group_stats_profile_idx ON public.rivals_group_stats USING btree (profile_id);

CREATE INDEX scrim_listings_profile_id_idx ON public.scrim_listings USING btree (profile_id);

CREATE INDEX scrim_listings_status_idx ON public.scrim_listings USING btree (status);

CREATE UNIQUE INDEX scrim_offers_one_pending_idx ON public.scrim_offers USING btree (request_id, COALESCE(team_id, profile_id)) WHERE (status = 'pending'::text);

CREATE INDEX scrim_offers_side_idx ON public.scrim_offers USING btree (COALESCE(team_id, profile_id), created_at DESC);

CREATE INDEX scrim_offers_thread_todo_idx ON public.scrim_offers USING btree (proposed_at) WHERE (((status = ANY (ARRAY['pending'::text, 'accepted'::text])) AND (discord_thread_id IS NULL)) OR ((discord_thread_id IS NOT NULL) AND (thread_closed_at IS NULL)));

CREATE INDEX scrim_requests_announce_idx ON public.scrim_requests USING btree (created_at) WHERE ((announced_at IS NULL) OR (discord_message_id IS NOT NULL));

CREATE INDEX scrim_requests_open_idx ON public.scrim_requests USING btree (window_end) WHERE (status = 'open'::text);

CREATE INDEX scrim_requests_side_idx ON public.scrim_requests USING btree (COALESCE(team_id, profile_id), created_at DESC);

CREATE INDEX scrim_slot_claims_slot_idx ON public.scrim_slot_claims USING btree (slot_id, status, created_at);

CREATE UNIQUE INDEX scrim_slot_claims_unique_accepted ON public.scrim_slot_claims USING btree (slot_id) WHERE (status = 'accepted'::text);

CREATE UNIQUE INDEX scrim_slot_claims_unique_pending_team ON public.scrim_slot_claims USING btree (slot_id, lower(team_name)) WHERE (status = 'pending'::text);

CREATE INDEX scrim_slots_scheduled_idx ON public.scrim_slots USING btree (scheduled_at);

CREATE INDEX scrim_slots_status_scheduled_idx ON public.scrim_slots USING btree (status, scheduled_at);

CREATE INDEX scrim_slots_target_team_idx ON public.scrim_slots USING btree (lower(target_team_name));

CREATE INDEX seasons_mvp_profile_idx ON public.seasons USING btree (mvp_profile_id);

CREATE UNIQUE INDEX seasons_single_signups_open_idx ON public.seasons USING btree (signups_open) WHERE signups_open;

CREATE INDEX seasons_winner_team_idx ON public.seasons USING btree (winner_team_id);

CREATE INDEX stat_import_batches_season_idx ON public.stat_import_batches USING btree (season_id);

CREATE INDEX stat_import_batches_section_idx ON public.stat_import_batches USING btree (section);

CREATE INDEX stat_import_batches_sort_order_idx ON public.stat_import_batches USING btree (sort_order);

CREATE INDEX stat_import_batches_status_idx ON public.stat_import_batches USING btree (status);

CREATE INDEX stat_import_errors_batch_idx ON public.stat_import_errors USING btree (batch_id);

CREATE INDEX stat_records_current_idx ON public.stat_records USING btree (track, category, rank) WHERE (rank IS NOT NULL);

CREATE INDEX stat_records_match_idx ON public.stat_records USING btree (match_id);

CREATE INDEX stat_records_profile_idx ON public.stat_records USING btree (profile_id);

CREATE INDEX stat_records_team_idx ON public.stat_records USING btree (team_id);

CREATE INDEX team_invites_profile_idx ON public.team_invites USING btree (invited_profile_id);

CREATE INDEX team_invites_status_idx ON public.team_invites USING btree (status);

CREATE INDEX team_invites_team_idx ON public.team_invites USING btree (team_id);

CREATE UNIQUE INDEX team_memberships_active_player_name_season_unique ON public.team_memberships USING btree (lower(player_name), COALESCE(season_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE ((is_active = true) AND (left_at IS NULL) AND (player_name IS NOT NULL));

CREATE UNIQUE INDEX team_memberships_active_profile_season_unique ON public.team_memberships USING btree (profile_id, COALESCE(season_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE ((is_active = true) AND (left_at IS NULL) AND (profile_id IS NOT NULL));

CREATE INDEX team_memberships_profile_idx ON public.team_memberships USING btree (profile_id);

CREATE INDEX team_memberships_puuid_idx ON public.team_memberships USING btree (puuid) WHERE (puuid IS NOT NULL);

CREATE INDEX team_memberships_season_idx ON public.team_memberships USING btree (season_id);

CREATE INDEX team_memberships_team_idx ON public.team_memberships USING btree (team_id);

CREATE INDEX team_roster_announcements_team_idx ON public.team_roster_announcements USING btree (team_id, created_at);

CREATE INDEX teams_approval_status_idx ON public.teams USING btree (approval_status);

CREATE UNIQUE INDEX teams_name_approved_season_unique ON public.teams USING btree (lower(name), COALESCE(season_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE (approval_status = 'approved'::text);

CREATE INDEX teams_season_id_idx ON public.teams USING btree (season_id);

CREATE INDEX teams_submitted_by_idx ON public.teams USING btree (submitted_by_profile_id);

CREATE UNIQUE INDEX teams_tag_approved_season_unique ON public.teams USING btree (lower(tag), COALESCE(season_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE ((approval_status = 'approved'::text) AND (tag IS NOT NULL));

CREATE TRIGGER broadcast_match_veto_revision AFTER UPDATE ON public.matches FOR EACH ROW EXECUTE FUNCTION public.broadcast_match_veto_revision();

CREATE TRIGGER bug_reports_set_updated_at BEFORE UPDATE ON public.bug_reports FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER bump_match_veto_pool_revision AFTER UPDATE OF metadata ON public.seasons FOR EACH ROW WHEN ((((old.metadata -> 'map_pool'::text) IS DISTINCT FROM (new.metadata -> 'map_pool'::text)) OR ((old.metadata -> 'map_pool_retired'::text) IS DISTINCT FROM (new.metadata -> 'map_pool_retired'::text)))) EXECUTE FUNCTION public.bump_match_veto_pool_revision();

CREATE TRIGGER comment_votes_set_updated_at BEFORE UPDATE ON public.comment_votes FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER comments_set_updated_at BEFORE UPDATE ON public.comments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER hall_of_fame_entries_set_updated_at BEFORE UPDATE ON public.hall_of_fame_entries FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER leaderboard_adjustments_set_updated_at BEFORE UPDATE ON public.leaderboard_adjustments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER match_player_subs_set_updated_at BEFORE UPDATE ON public.match_player_subs FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER match_stat_reassignments_set_updated_at BEFORE UPDATE ON public.match_stat_reassignments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER notifications_set_updated_at BEFORE UPDATE ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER player_signups_set_updated_at BEFORE UPDATE ON public.player_signups FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER review_flags_set_updated_at BEFORE UPDATE ON public.review_flags FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER riot_accounts_set_updated_at BEFORE UPDATE ON public.riot_accounts FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER scrim_offers_release_booking BEFORE DELETE ON public.scrim_offers FOR EACH ROW EXECUTE FUNCTION public.scrim_release_booking();

CREATE TRIGGER scrim_requests_set_updated_at BEFORE UPDATE ON public.scrim_requests FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER set_articles_updated_at BEFORE UPDATE ON public.articles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER set_updated_at_match_maps BEFORE UPDATE ON public.match_maps FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER set_updated_at_match_streams BEFORE UPDATE ON public.match_streams FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER set_updated_at_pickem_events BEFORE UPDATE ON public.pickem_events FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER set_updated_at_pickem_matches BEFORE UPDATE ON public.pickem_matches FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER set_updated_at_pickem_submissions BEFORE UPDATE ON public.pickem_submissions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER set_updated_at_player_match_map_stats BEFORE UPDATE ON public.player_match_map_stats FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER site_content_set_updated_at BEFORE UPDATE ON public.site_content FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER team_memberships_season_sync BEFORE INSERT OR UPDATE OF team_id, season_id ON public.team_memberships FOR EACH ROW EXECUTE FUNCTION public.sync_team_membership_season();

CREATE TRIGGER teams_season_cascade AFTER UPDATE OF season_id ON public.teams FOR EACH ROW EXECUTE FUNCTION public.cascade_team_season_to_memberships();

CREATE TRIGGER trg_leaderboard_entries_updated_at BEFORE UPDATE ON public.leaderboard_entries FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_match_proposals_updated_at BEFORE UPDATE ON public.match_proposals FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_matches_updated_at BEFORE UPDATE ON public.matches FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_player_match_stats_updated_at BEFORE UPDATE ON public.player_match_stats FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_player_registration_updated_at BEFORE UPDATE ON public.player_registration FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_scrim_listings_updated_at BEFORE UPDATE ON public.scrim_listings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_scrim_slot_claims_updated_at BEFORE UPDATE ON public.scrim_slot_claims FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_scrim_slots_updated_at BEFORE UPDATE ON public.scrim_slots FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_seasons_updated_at BEFORE UPDATE ON public.seasons FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_stat_import_batches_updated_at BEFORE UPDATE ON public.stat_import_batches FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_team_invites_updated_at BEFORE UPDATE ON public.team_invites FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_team_memberships_updated_at BEFORE UPDATE ON public.team_memberships FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_teams_updated_at BEFORE UPDATE ON public.teams FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER update_match_veto_revision BEFORE UPDATE ON public.matches FOR EACH ROW EXECUTE FUNCTION public.update_match_veto_revision();

ALTER TABLE ONLY public.accolade_assignments
    ADD CONSTRAINT accolade_assignments_accolade_id_fkey FOREIGN KEY (accolade_id) REFERENCES public.accolades(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.accolade_assignments
    ADD CONSTRAINT accolade_assignments_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.accolade_assignments
    ADD CONSTRAINT accolade_assignments_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.accolade_auto_dismissals
    ADD CONSTRAINT accolade_auto_dismissals_accolade_id_fkey FOREIGN KEY (accolade_id) REFERENCES public.accolades(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.accolade_auto_dismissals
    ADD CONSTRAINT accolade_auto_dismissals_dismissed_by_fkey FOREIGN KEY (dismissed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.accolade_auto_dismissals
    ADD CONSTRAINT accolade_auto_dismissals_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.accolade_auto_dismissals
    ADD CONSTRAINT accolade_auto_dismissals_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.admin_actions
    ADD CONSTRAINT admin_actions_admin_profile_id_fkey FOREIGN KEY (admin_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_author_profile_id_fkey FOREIGN KEY (author_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_reporter_profile_id_fkey FOREIGN KEY (reporter_profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bug_reports
    ADD CONSTRAINT bug_reports_reviewed_by_profile_id_fkey FOREIGN KEY (reviewed_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.rivals_group_stats
    ADD CONSTRAINT clash_group_stats_imported_by_profile_id_fkey FOREIGN KEY (imported_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.rivals_group_stats
    ADD CONSTRAINT clash_group_stats_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.comment_reports
    ADD CONSTRAINT comment_reports_comment_id_fkey FOREIGN KEY (comment_id) REFERENCES public.comments(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comment_reports
    ADD CONSTRAINT comment_reports_reporter_profile_id_fkey FOREIGN KEY (reporter_profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comment_reports
    ADD CONSTRAINT comment_reports_reviewed_by_profile_id_fkey FOREIGN KEY (reviewed_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.comment_votes
    ADD CONSTRAINT comment_votes_comment_id_fkey FOREIGN KEY (comment_id) REFERENCES public.comments(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comment_votes
    ADD CONSTRAINT comment_votes_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_deleted_by_profile_id_fkey FOREIGN KEY (deleted_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.comments(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.discord_match_events
    ADD CONSTRAINT discord_match_events_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.discord_thread_vetoes
    ADD CONSTRAINT discord_thread_vetoes_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.hall_of_fame_entries
    ADD CONSTRAINT hall_of_fame_entries_created_by_profile_id_fkey FOREIGN KEY (created_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.hall_of_fame_entries
    ADD CONSTRAINT hall_of_fame_entries_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.hall_of_fame_entries
    ADD CONSTRAINT hall_of_fame_entries_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.hall_of_fame_entries
    ADD CONSTRAINT hall_of_fame_entries_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.hall_of_fame_entries
    ADD CONSTRAINT hall_of_fame_entries_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.leaderboard_adjustments
    ADD CONSTRAINT leaderboard_adjustments_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.leaderboard_adjustments
    ADD CONSTRAINT leaderboard_adjustments_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.leaderboard_adjustments
    ADD CONSTRAINT leaderboard_adjustments_updated_by_profile_id_fkey FOREIGN KEY (updated_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.leaderboard_announced_order
    ADD CONSTRAINT leaderboard_announced_order_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.leaderboard_entries
    ADD CONSTRAINT leaderboard_entries_import_batch_id_fkey FOREIGN KEY (import_batch_id) REFERENCES public.stat_import_batches(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.leaderboard_entries
    ADD CONSTRAINT leaderboard_entries_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.leaderboard_entries
    ADD CONSTRAINT leaderboard_entries_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.match_maps
    ADD CONSTRAINT match_maps_imported_by_profile_id_fkey FOREIGN KEY (imported_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_maps
    ADD CONSTRAINT match_maps_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.match_player_subs
    ADD CONSTRAINT match_player_subs_created_by_profile_id_fkey FOREIGN KEY (created_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_player_subs
    ADD CONSTRAINT match_player_subs_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.match_proposals
    ADD CONSTRAINT match_proposals_approved_by_profile_id_fkey FOREIGN KEY (approved_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_proposals
    ADD CONSTRAINT match_proposals_opponent_team_id_fkey FOREIGN KEY (opponent_team_id) REFERENCES public.teams(id);

ALTER TABLE ONLY public.match_proposals
    ADD CONSTRAINT match_proposals_proposed_by_profile_id_fkey FOREIGN KEY (proposed_by_profile_id) REFERENCES public.profiles(id);

ALTER TABLE ONLY public.match_proposals
    ADD CONSTRAINT match_proposals_proposed_by_team_id_fkey FOREIGN KEY (proposed_by_team_id) REFERENCES public.teams(id);

ALTER TABLE ONLY public.match_proposals
    ADD CONSTRAINT match_proposals_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_reports
    ADD CONSTRAINT match_reports_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.match_reports
    ADD CONSTRAINT match_reports_reviewed_by_profile_id_fkey FOREIGN KEY (reviewed_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_reports
    ADD CONSTRAINT match_reports_submitted_by_profile_id_fkey FOREIGN KEY (submitted_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_reports
    ADD CONSTRAINT match_reports_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_stat_reassignments
    ADD CONSTRAINT match_stat_reassignments_created_by_profile_id_fkey FOREIGN KEY (created_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_stat_reassignments
    ADD CONSTRAINT match_stat_reassignments_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.match_stat_reassignments
    ADD CONSTRAINT match_stat_reassignments_previous_profile_id_fkey FOREIGN KEY (previous_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_stat_reassignments
    ADD CONSTRAINT match_stat_reassignments_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.match_streams
    ADD CONSTRAINT match_streams_added_by_profile_id_fkey FOREIGN KEY (added_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.match_streams
    ADD CONSTRAINT match_streams_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_approved_by_profile_id_fkey FOREIGN KEY (approved_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_proposal_id_fkey FOREIGN KEY (proposal_id) REFERENCES public.match_proposals(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_submitted_by_profile_id_fkey FOREIGN KEY (submitted_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_team_a_id_fkey FOREIGN KEY (team_a_id) REFERENCES public.teams(id);

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_team_b_id_fkey FOREIGN KEY (team_b_id) REFERENCES public.teams(id);

ALTER TABLE ONLY public.matches
    ADD CONSTRAINT matches_winner_team_id_fkey FOREIGN KEY (winner_team_id) REFERENCES public.teams(id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_actor_profile_id_fkey FOREIGN KEY (actor_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_recipient_profile_id_fkey FOREIGN KEY (recipient_profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.pickem_events
    ADD CONSTRAINT pickem_events_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.pickem_matches
    ADD CONSTRAINT pickem_matches_actual_winner_id_fkey FOREIGN KEY (actual_winner_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.pickem_matches
    ADD CONSTRAINT pickem_matches_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.pickem_events(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.pickem_matches
    ADD CONSTRAINT pickem_matches_linked_match_id_fkey FOREIGN KEY (linked_match_id) REFERENCES public.matches(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.pickem_matches
    ADD CONSTRAINT pickem_matches_team_a_id_fkey FOREIGN KEY (team_a_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.pickem_matches
    ADD CONSTRAINT pickem_matches_team_b_id_fkey FOREIGN KEY (team_b_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.pickem_submissions
    ADD CONSTRAINT pickem_submissions_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.pickem_events(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.pickem_submissions
    ADD CONSTRAINT pickem_submissions_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.pickem_submissions
    ADD CONSTRAINT pickem_submissions_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_match_map_stats
    ADD CONSTRAINT player_match_map_stats_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_match_map_stats
    ADD CONSTRAINT player_match_map_stats_match_map_id_fkey FOREIGN KEY (match_map_id) REFERENCES public.match_maps(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_match_map_stats
    ADD CONSTRAINT player_match_map_stats_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.player_match_map_stats
    ADD CONSTRAINT player_match_map_stats_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.player_match_stats
    ADD CONSTRAINT player_match_stats_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_match_stats
    ADD CONSTRAINT player_match_stats_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_match_stats
    ADD CONSTRAINT player_match_stats_reviewed_by_profile_id_fkey FOREIGN KEY (reviewed_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.player_match_stats
    ADD CONSTRAINT player_match_stats_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id);

ALTER TABLE ONLY public.player_registration
    ADD CONSTRAINT player_registration_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_registration
    ADD CONSTRAINT player_registration_rank_updated_by_profile_id_fkey FOREIGN KEY (rank_updated_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.player_signups
    ADD CONSTRAINT player_signups_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.player_signups
    ADD CONSTRAINT player_signups_reviewed_by_profile_id_fkey FOREIGN KEY (reviewed_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.player_signups
    ADD CONSTRAINT player_signups_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.review_flags
    ADD CONSTRAINT review_flags_reporter_profile_id_fkey FOREIGN KEY (reporter_profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.review_flags
    ADD CONSTRAINT review_flags_reviewed_by_profile_id_fkey FOREIGN KEY (reviewed_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.riot_accounts
    ADD CONSTRAINT riot_accounts_linked_by_fkey FOREIGN KEY (linked_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.riot_accounts
    ADD CONSTRAINT riot_accounts_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.riot_rank_history
    ADD CONSTRAINT riot_rank_history_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.riot_rank_history
    ADD CONSTRAINT riot_rank_history_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.riot_season_ranks
    ADD CONSTRAINT riot_season_ranks_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_listings
    ADD CONSTRAINT scrim_listings_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_offers
    ADD CONSTRAINT scrim_offers_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.scrim_offers
    ADD CONSTRAINT scrim_offers_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_offers
    ADD CONSTRAINT scrim_offers_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.scrim_requests(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_offers
    ADD CONSTRAINT scrim_offers_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_requests
    ADD CONSTRAINT scrim_requests_accepted_offer_fkey FOREIGN KEY (accepted_offer_id) REFERENCES public.scrim_offers(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.scrim_requests
    ADD CONSTRAINT scrim_requests_cancelled_by_fkey FOREIGN KEY (cancelled_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.scrim_requests
    ADD CONSTRAINT scrim_requests_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.scrim_requests
    ADD CONSTRAINT scrim_requests_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_requests
    ADD CONSTRAINT scrim_requests_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_slot_claims
    ADD CONSTRAINT scrim_slot_claims_slot_id_fkey FOREIGN KEY (slot_id) REFERENCES public.scrim_slots(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.scrim_slots
    ADD CONSTRAINT scrim_slots_accepted_claim_id_fkey FOREIGN KEY (accepted_claim_id) REFERENCES public.scrim_slot_claims(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_mvp_profile_id_fkey FOREIGN KEY (mvp_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_runner_up_team_id_fkey FOREIGN KEY (runner_up_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_third_place_team_id_fkey FOREIGN KEY (third_place_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_winner_team_id_fkey FOREIGN KEY (winner_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.site_content
    ADD CONSTRAINT site_content_updated_by_profile_id_fkey FOREIGN KEY (updated_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_import_batches
    ADD CONSTRAINT stat_import_batches_approved_by_profile_id_fkey FOREIGN KEY (approved_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_import_batches
    ADD CONSTRAINT stat_import_batches_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_import_batches
    ADD CONSTRAINT stat_import_batches_uploaded_by_profile_id_fkey FOREIGN KEY (uploaded_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_import_errors
    ADD CONSTRAINT stat_import_errors_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES public.stat_import_batches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.stat_record_overrides
    ADD CONSTRAINT stat_record_overrides_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_record_overrides
    ADD CONSTRAINT stat_record_overrides_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_record_overrides
    ADD CONSTRAINT stat_record_overrides_updated_by_profile_id_fkey FOREIGN KEY (updated_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.matches(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_match_map_id_fkey FOREIGN KEY (match_map_id) REFERENCES public.match_maps(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_opponent_team_id_fkey FOREIGN KEY (opponent_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_player_match_map_stat_id_fkey FOREIGN KEY (player_match_map_stat_id) REFERENCES public.player_match_map_stats(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.stat_records
    ADD CONSTRAINT stat_records_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_invited_by_profile_id_fkey FOREIGN KEY (invited_by_profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_invited_profile_id_fkey FOREIGN KEY (invited_profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.team_roster_announcements
    ADD CONSTRAINT team_roster_announcements_previous_id_fkey FOREIGN KEY (previous_id) REFERENCES public.team_roster_announcements(id);

ALTER TABLE ONLY public.team_roster_announcements
    ADD CONSTRAINT team_roster_announcements_published_by_fkey FOREIGN KEY (published_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.team_roster_announcements
    ADD CONSTRAINT team_roster_announcements_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_approved_by_profile_id_fkey FOREIGN KEY (approved_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_season_id_fkey FOREIGN KEY (season_id) REFERENCES public.seasons(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_submitted_by_profile_id_fkey FOREIGN KEY (submitted_by_profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE POLICY "Users can insert own registration" ON public.player_registration FOR INSERT WITH CHECK ((profile_id IN ( SELECT profiles.id
   FROM public.profiles
  WHERE (profiles.auth0_sub = (auth.jwt() ->> 'sub'::text)))));

CREATE POLICY "Users can update own registration" ON public.player_registration FOR UPDATE USING ((profile_id IN ( SELECT profiles.id
   FROM public.profiles
  WHERE (profiles.auth0_sub = (auth.jwt() ->> 'sub'::text)))));

CREATE POLICY "Users can view own registration" ON public.player_registration FOR SELECT USING ((profile_id IN ( SELECT profiles.id
   FROM public.profiles
  WHERE (profiles.auth0_sub = (auth.jwt() ->> 'sub'::text)))));

ALTER TABLE public.accolade_assignments ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.accolade_auto_dismissals ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.accolades ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.admin_actions ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_actions_read_admin ON public.admin_actions FOR SELECT TO authenticated USING (public.is_current_user_admin());

CREATE POLICY admin_actions_write_admin ON public.admin_actions FOR INSERT TO authenticated WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.articles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.bug_reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY bug_reports_select ON public.bug_reports FOR SELECT USING (false);

CREATE POLICY clash_group_stats_delete ON public.rivals_group_stats FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = rivals_group_stats.imported_by_profile_id) AND (profiles.role = 'admin'::text)))));

CREATE POLICY clash_group_stats_insert ON public.rivals_group_stats FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = rivals_group_stats.imported_by_profile_id) AND (profiles.role = 'admin'::text)))));

CREATE POLICY clash_group_stats_select ON public.rivals_group_stats FOR SELECT USING (true);

CREATE POLICY clash_group_stats_update ON public.rivals_group_stats FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = rivals_group_stats.imported_by_profile_id) AND (profiles.role = 'admin'::text)))));

ALTER TABLE public.comment_reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY comment_reports_select ON public.comment_reports FOR SELECT USING (false);

ALTER TABLE public.comment_votes ENABLE ROW LEVEL SECURITY;

CREATE POLICY comment_votes_select ON public.comment_votes FOR SELECT USING (true);

ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

CREATE POLICY comments_select ON public.comments FOR SELECT USING (true);

ALTER TABLE public.discord_match_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.discord_posts ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.discord_thread_vetoes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.hall_of_fame_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY hall_of_fame_select ON public.hall_of_fame_entries FOR SELECT USING ((is_published = true));

CREATE POLICY "insert own profile" ON public.profiles FOR INSERT WITH CHECK (((auth.jwt() ->> 'sub'::text) = auth0_sub));

ALTER TABLE public.leaderboard_adjustments ENABLE ROW LEVEL SECURITY;

CREATE POLICY leaderboard_adjustments_select ON public.leaderboard_adjustments FOR SELECT USING (false);

ALTER TABLE public.leaderboard_announced_order ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.leaderboard_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY leaderboard_entries_read ON public.leaderboard_entries FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY leaderboard_entries_write_admin ON public.leaderboard_entries TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.match_player_subs ENABLE ROW LEVEL SECURITY;

CREATE POLICY match_player_subs_select ON public.match_player_subs FOR SELECT USING (false);

ALTER TABLE public.match_proposals ENABLE ROW LEVEL SECURITY;

CREATE POLICY match_proposals_read ON public.match_proposals FOR SELECT TO authenticated USING ((public.is_current_user_admin() OR (EXISTS ( SELECT 1
   FROM public.team_memberships tm
  WHERE ((tm.team_id = ANY (ARRAY[match_proposals.proposed_by_team_id, match_proposals.opponent_team_id])) AND (tm.profile_id = public.current_profile_id()) AND (tm.is_active = true) AND (tm.left_at IS NULL))))));

CREATE POLICY match_proposals_write_admin ON public.match_proposals TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.match_reports ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.match_stat_reassignments ENABLE ROW LEVEL SECURITY;

CREATE POLICY match_stat_reassignments_select ON public.match_stat_reassignments FOR SELECT USING (false);

ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;

CREATE POLICY matches_read_approved ON public.matches FOR SELECT TO authenticated, anon USING (((approval_status = 'approved'::text) OR public.is_current_user_admin()));

CREATE POLICY matches_write_admin ON public.matches TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY notifications_select ON public.notifications FOR SELECT USING (false);

ALTER TABLE public.pickem_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY pickem_events_read_all ON public.pickem_events FOR SELECT USING (true);

CREATE POLICY pickem_events_write_admin ON public.pickem_events TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.pickem_matches ENABLE ROW LEVEL SECURITY;

CREATE POLICY pickem_matches_read_all ON public.pickem_matches FOR SELECT USING (true);

CREATE POLICY pickem_matches_write_admin ON public.pickem_matches TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.pickem_submissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY pickem_submissions_delete_admin ON public.pickem_submissions FOR DELETE TO authenticated USING (public.is_current_user_admin());

CREATE POLICY pickem_submissions_read_own ON public.pickem_submissions FOR SELECT TO authenticated USING (((profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

CREATE POLICY pickem_submissions_update_own ON public.pickem_submissions FOR UPDATE TO authenticated USING (((profile_id = public.current_profile_id()) OR public.is_current_user_admin())) WITH CHECK (((profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

CREATE POLICY pickem_submissions_write_own ON public.pickem_submissions FOR INSERT TO authenticated WITH CHECK (((profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

ALTER TABLE public.player_match_stats ENABLE ROW LEVEL SECURITY;

CREATE POLICY player_match_stats_read ON public.player_match_stats FOR SELECT TO authenticated, anon USING ((public.is_current_user_admin() OR (status = 'approved'::text) OR (profile_id = public.current_profile_id())));

CREATE POLICY player_match_stats_write_admin ON public.player_match_stats TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.player_registration ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.player_signups ENABLE ROW LEVEL SECURITY;

CREATE POLICY player_signups_select ON public.player_signups FOR SELECT USING (false);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;

CREATE POLICY "read own profile" ON public.profiles FOR SELECT USING (((auth.jwt() ->> 'sub'::text) = auth0_sub));

ALTER TABLE public.review_flags ENABLE ROW LEVEL SECURITY;

CREATE POLICY review_flags_select ON public.review_flags FOR SELECT USING (false);

ALTER TABLE public.riot_accounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY riot_accounts_select ON public.riot_accounts FOR SELECT USING (false);

ALTER TABLE public.riot_rank_history ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.riot_season_ranks ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.rivals_group_stats ENABLE ROW LEVEL SECURITY;

CREATE POLICY rivals_group_stats_update ON public.rivals_group_stats FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = rivals_group_stats.imported_by_profile_id) AND (profiles.role = 'admin'::text)))));

ALTER TABLE public.scrim_listings ENABLE ROW LEVEL SECURITY;

CREATE POLICY scrim_listings_read_active ON public.scrim_listings FOR SELECT TO authenticated, anon USING (((status = 'active'::text) OR (profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

CREATE POLICY scrim_listings_write_owner ON public.scrim_listings TO authenticated USING (((profile_id = public.current_profile_id()) OR public.is_current_user_admin())) WITH CHECK (((profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

ALTER TABLE public.scrim_offers ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.scrim_requests ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.seasons ENABLE ROW LEVEL SECURITY;

CREATE POLICY seasons_read ON public.seasons FOR SELECT TO authenticated, anon USING (true);

ALTER TABLE public.site_content ENABLE ROW LEVEL SECURITY;

CREATE POLICY site_content_select ON public.site_content FOR SELECT USING (false);

ALTER TABLE public.stat_import_batches ENABLE ROW LEVEL SECURITY;

CREATE POLICY stat_import_batches_admin_only ON public.stat_import_batches TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.stat_import_errors ENABLE ROW LEVEL SECURITY;

CREATE POLICY stat_import_errors_admin_only ON public.stat_import_errors TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.stat_record_overrides ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.stat_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY stat_records_select ON public.stat_records FOR SELECT USING (true);

ALTER TABLE public.team_invites ENABLE ROW LEVEL SECURITY;

CREATE POLICY team_invites_read ON public.team_invites FOR SELECT TO authenticated USING (((invited_profile_id = public.current_profile_id()) OR (invited_by_profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

CREATE POLICY team_invites_write_admin ON public.team_invites TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.team_memberships ENABLE ROW LEVEL SECURITY;

CREATE POLICY team_memberships_read ON public.team_memberships FOR SELECT TO authenticated, anon USING (((EXISTS ( SELECT 1
   FROM public.teams t
  WHERE ((t.id = team_memberships.team_id) AND (t.approval_status = 'approved'::text)))) OR (profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

CREATE POLICY team_memberships_write_admin ON public.team_memberships TO authenticated USING (public.is_current_user_admin()) WITH CHECK (public.is_current_user_admin());

ALTER TABLE public.team_roster_announcements ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;

CREATE POLICY teams_insert_own_draft ON public.teams FOR INSERT TO authenticated WITH CHECK (((submitted_by_profile_id = public.current_profile_id()) AND (approval_status = 'pending'::text)));

CREATE POLICY teams_read_approved ON public.teams FOR SELECT TO authenticated, anon USING (((approval_status = 'approved'::text) OR (submitted_by_profile_id = public.current_profile_id()) OR public.is_current_user_admin()));

CREATE POLICY teams_update_admin_or_owner_draft ON public.teams FOR UPDATE TO authenticated USING ((public.is_current_user_admin() OR ((submitted_by_profile_id = public.current_profile_id()) AND (approval_status = ANY (ARRAY['pending'::text, 'rejected'::text]))))) WITH CHECK ((public.is_current_user_admin() OR ((submitted_by_profile_id = public.current_profile_id()) AND (approval_status = ANY (ARRAY['pending'::text, 'rejected'::text])))));

CREATE POLICY "update own profile" ON public.profiles FOR UPDATE USING (((auth.jwt() ->> 'sub'::text) = auth0_sub)) WITH CHECK (((auth.jwt() ->> 'sub'::text) = auth0_sub));

GRANT USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;

REVOKE ALL ON FUNCTION public.accept_scrim_offer(p_offer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.accept_scrim_offer(p_offer_id uuid) TO service_role;

GRANT ALL ON FUNCTION public.broadcast_match_veto_revision() TO anon;
GRANT ALL ON FUNCTION public.broadcast_match_veto_revision() TO authenticated;
GRANT ALL ON FUNCTION public.broadcast_match_veto_revision() TO service_role;

REVOKE ALL ON FUNCTION public.bump_match_veto_pool_revision() FROM PUBLIC;
GRANT ALL ON FUNCTION public.bump_match_veto_pool_revision() TO service_role;

GRANT ALL ON FUNCTION public.cascade_team_season_to_memberships() TO anon;
GRANT ALL ON FUNCTION public.cascade_team_season_to_memberships() TO authenticated;
GRANT ALL ON FUNCTION public.cascade_team_season_to_memberships() TO service_role;

REVOKE ALL ON FUNCTION public.consume_rate_limit(p_key text, p_limit integer, p_window_ms integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.consume_rate_limit(p_key text, p_limit integer, p_window_ms integer) TO service_role;

GRANT ALL ON FUNCTION public.create_weekly_leaderboard_snapshot(p_season_id uuid, p_split text, p_as_of_date date) TO anon;
GRANT ALL ON FUNCTION public.create_weekly_leaderboard_snapshot(p_season_id uuid, p_split text, p_as_of_date date) TO authenticated;
GRANT ALL ON FUNCTION public.create_weekly_leaderboard_snapshot(p_season_id uuid, p_split text, p_as_of_date date) TO service_role;

GRANT ALL ON FUNCTION public.current_profile_id() TO anon;
GRANT ALL ON FUNCTION public.current_profile_id() TO authenticated;
GRANT ALL ON FUNCTION public.current_profile_id() TO service_role;

GRANT ALL ON FUNCTION public.is_current_user_admin() TO anon;
GRANT ALL ON FUNCTION public.is_current_user_admin() TO authenticated;
GRANT ALL ON FUNCTION public.is_current_user_admin() TO service_role;

GRANT ALL ON FUNCTION public.rematch_rivals_group_stats(batch_id uuid) TO anon;
GRANT ALL ON FUNCTION public.rematch_rivals_group_stats(batch_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.rematch_rivals_group_stats(batch_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.replace_stat_records(p_track text, p_rows jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.replace_stat_records(p_track text, p_rows jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.scrim_add_offer(p_request_id uuid, p_team_id uuid, p_profile_id uuid, p_created_by uuid, p_proposed_at timestamp with time zone, p_block_count smallint, p_note text, p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scrim_add_offer(p_request_id uuid, p_team_id uuid, p_profile_id uuid, p_created_by uuid, p_proposed_at timestamp with time zone, p_block_count smallint, p_note text, p_id uuid) TO service_role;

REVOKE ALL ON FUNCTION public.scrim_add_request(p_team_id uuid, p_profile_id uuid, p_created_by uuid, p_window_start timestamp with time zone, p_window_end timestamp with time zone, p_map_count smallint, p_maps text[], p_note text, p_time_crunch text, p_cap integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scrim_add_request(p_team_id uuid, p_profile_id uuid, p_created_by uuid, p_window_start timestamp with time zone, p_window_end timestamp with time zone, p_map_count smallint, p_maps text[], p_note text, p_time_crunch text, p_cap integer) TO service_role;

REVOKE ALL ON FUNCTION public.scrim_apply_move(p_request_id uuid, p_expect_status text, p_expect_offer uuid, p_effects jsonb, p_cancel_by uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scrim_apply_move(p_request_id uuid, p_expect_status text, p_expect_offer uuid, p_effects jsonb, p_cancel_by uuid) TO service_role;

REVOKE ALL ON FUNCTION public.scrim_edit_request(p_request_id uuid, p_side uuid, p_window_start timestamp with time zone, p_window_end timestamp with time zone, p_map_count smallint, p_maps text[], p_note text, p_time_crunch text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.scrim_edit_request(p_request_id uuid, p_side uuid, p_window_start timestamp with time zone, p_window_end timestamp with time zone, p_map_count smallint, p_maps text[], p_note text, p_time_crunch text) TO service_role;

GRANT ALL ON FUNCTION public.scrim_release_booking() TO anon;
GRANT ALL ON FUNCTION public.scrim_release_booking() TO authenticated;
GRANT ALL ON FUNCTION public.scrim_release_booking() TO service_role;

GRANT ALL ON FUNCTION public.set_updated_at() TO anon;
GRANT ALL ON FUNCTION public.set_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.set_updated_at() TO service_role;

GRANT ALL ON FUNCTION public.sync_team_membership_season() TO anon;
GRANT ALL ON FUNCTION public.sync_team_membership_season() TO authenticated;
GRANT ALL ON FUNCTION public.sync_team_membership_season() TO service_role;

GRANT ALL ON FUNCTION public.update_match_veto_revision() TO anon;
GRANT ALL ON FUNCTION public.update_match_veto_revision() TO authenticated;
GRANT ALL ON FUNCTION public.update_match_veto_revision() TO service_role;

GRANT ALL ON TABLE public.accolade_assignments TO anon;
GRANT ALL ON TABLE public.accolade_assignments TO authenticated;
GRANT ALL ON TABLE public.accolade_assignments TO service_role;

GRANT ALL ON TABLE public.accolade_auto_dismissals TO anon;
GRANT ALL ON TABLE public.accolade_auto_dismissals TO authenticated;
GRANT ALL ON TABLE public.accolade_auto_dismissals TO service_role;

GRANT ALL ON TABLE public.accolades TO anon;
GRANT ALL ON TABLE public.accolades TO authenticated;
GRANT ALL ON TABLE public.accolades TO service_role;

GRANT ALL ON TABLE public.admin_actions TO anon;
GRANT ALL ON TABLE public.admin_actions TO authenticated;
GRANT ALL ON TABLE public.admin_actions TO service_role;

GRANT ALL ON SEQUENCE public.admin_actions_id_seq TO anon;
GRANT ALL ON SEQUENCE public.admin_actions_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.admin_actions_id_seq TO service_role;

GRANT ALL ON TABLE public.articles TO anon;
GRANT ALL ON TABLE public.articles TO authenticated;
GRANT ALL ON TABLE public.articles TO service_role;

GRANT ALL ON TABLE public.bug_reports TO anon;
GRANT ALL ON TABLE public.bug_reports TO authenticated;
GRANT ALL ON TABLE public.bug_reports TO service_role;

GRANT ALL ON TABLE public.rivals_group_stats TO anon;
GRANT ALL ON TABLE public.rivals_group_stats TO authenticated;
GRANT ALL ON TABLE public.rivals_group_stats TO service_role;

GRANT ALL ON SEQUENCE public.clash_group_stats_id_seq TO anon;
GRANT ALL ON SEQUENCE public.clash_group_stats_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.clash_group_stats_id_seq TO service_role;

GRANT ALL ON TABLE public.comment_reports TO anon;
GRANT ALL ON TABLE public.comment_reports TO authenticated;
GRANT ALL ON TABLE public.comment_reports TO service_role;

GRANT ALL ON TABLE public.comment_votes TO anon;
GRANT ALL ON TABLE public.comment_votes TO authenticated;
GRANT ALL ON TABLE public.comment_votes TO service_role;

GRANT ALL ON TABLE public.comments TO anon;
GRANT ALL ON TABLE public.comments TO authenticated;
GRANT ALL ON TABLE public.comments TO service_role;

GRANT ALL ON TABLE public.discord_match_events TO anon;
GRANT ALL ON TABLE public.discord_match_events TO authenticated;
GRANT ALL ON TABLE public.discord_match_events TO service_role;

GRANT ALL ON TABLE public.discord_posts TO anon;
GRANT ALL ON TABLE public.discord_posts TO authenticated;
GRANT ALL ON TABLE public.discord_posts TO service_role;

GRANT ALL ON TABLE public.discord_thread_vetoes TO anon;
GRANT ALL ON TABLE public.discord_thread_vetoes TO authenticated;
GRANT ALL ON TABLE public.discord_thread_vetoes TO service_role;

GRANT ALL ON TABLE public.hall_of_fame_entries TO anon;
GRANT ALL ON TABLE public.hall_of_fame_entries TO authenticated;
GRANT ALL ON TABLE public.hall_of_fame_entries TO service_role;

GRANT ALL ON TABLE public.leaderboard_adjustments TO anon;
GRANT ALL ON TABLE public.leaderboard_adjustments TO authenticated;
GRANT ALL ON TABLE public.leaderboard_adjustments TO service_role;

GRANT ALL ON TABLE public.leaderboard_announced_order TO anon;
GRANT ALL ON TABLE public.leaderboard_announced_order TO authenticated;
GRANT ALL ON TABLE public.leaderboard_announced_order TO service_role;

GRANT ALL ON TABLE public.leaderboard_entries TO anon;
GRANT ALL ON TABLE public.leaderboard_entries TO authenticated;
GRANT ALL ON TABLE public.leaderboard_entries TO service_role;

GRANT ALL ON SEQUENCE public.leaderboard_entries_id_seq TO anon;
GRANT ALL ON SEQUENCE public.leaderboard_entries_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.leaderboard_entries_id_seq TO service_role;

GRANT ALL ON TABLE public.matches TO anon;
GRANT ALL ON TABLE public.matches TO authenticated;
GRANT ALL ON TABLE public.matches TO service_role;

GRANT ALL ON TABLE public.leaderboard_live TO anon;
GRANT ALL ON TABLE public.leaderboard_live TO authenticated;
GRANT ALL ON TABLE public.leaderboard_live TO service_role;

GRANT ALL ON TABLE public.match_maps TO anon;
GRANT ALL ON TABLE public.match_maps TO authenticated;
GRANT ALL ON TABLE public.match_maps TO service_role;

GRANT ALL ON TABLE public.match_player_subs TO anon;
GRANT ALL ON TABLE public.match_player_subs TO authenticated;
GRANT ALL ON TABLE public.match_player_subs TO service_role;

GRANT ALL ON TABLE public.match_proposals TO anon;
GRANT ALL ON TABLE public.match_proposals TO authenticated;
GRANT ALL ON TABLE public.match_proposals TO service_role;

GRANT ALL ON TABLE public.match_reports TO anon;
GRANT ALL ON TABLE public.match_reports TO authenticated;
GRANT ALL ON TABLE public.match_reports TO service_role;

GRANT ALL ON TABLE public.match_stat_reassignments TO anon;
GRANT ALL ON TABLE public.match_stat_reassignments TO authenticated;
GRANT ALL ON TABLE public.match_stat_reassignments TO service_role;

GRANT ALL ON TABLE public.match_streams TO anon;
GRANT ALL ON TABLE public.match_streams TO authenticated;
GRANT ALL ON TABLE public.match_streams TO service_role;

GRANT ALL ON TABLE public.notifications TO anon;
GRANT ALL ON TABLE public.notifications TO authenticated;
GRANT ALL ON TABLE public.notifications TO service_role;

GRANT ALL ON TABLE public.pickem_events TO anon;
GRANT ALL ON TABLE public.pickem_events TO authenticated;
GRANT ALL ON TABLE public.pickem_events TO service_role;

GRANT ALL ON TABLE public.pickem_matches TO anon;
GRANT ALL ON TABLE public.pickem_matches TO authenticated;
GRANT ALL ON TABLE public.pickem_matches TO service_role;

GRANT ALL ON TABLE public.pickem_submissions TO anon;
GRANT ALL ON TABLE public.pickem_submissions TO authenticated;
GRANT ALL ON TABLE public.pickem_submissions TO service_role;

GRANT ALL ON TABLE public.player_signups TO anon;
GRANT ALL ON TABLE public.player_signups TO authenticated;
GRANT ALL ON TABLE public.player_signups TO service_role;

GRANT ALL ON TABLE public.profiles TO anon;
GRANT ALL ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;

GRANT ALL ON TABLE public.riot_accounts TO anon;
GRANT ALL ON TABLE public.riot_accounts TO authenticated;
GRANT ALL ON TABLE public.riot_accounts TO service_role;

GRANT ALL ON TABLE public.player_directory TO anon;
GRANT ALL ON TABLE public.player_directory TO authenticated;
GRANT ALL ON TABLE public.player_directory TO service_role;

GRANT ALL ON TABLE public.player_match_map_stats TO anon;
GRANT ALL ON TABLE public.player_match_map_stats TO authenticated;
GRANT ALL ON TABLE public.player_match_map_stats TO service_role;

GRANT ALL ON SEQUENCE public.player_match_map_stats_id_seq TO anon;
GRANT ALL ON SEQUENCE public.player_match_map_stats_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.player_match_map_stats_id_seq TO service_role;

GRANT ALL ON TABLE public.player_match_stats TO anon;
GRANT ALL ON TABLE public.player_match_stats TO authenticated;
GRANT ALL ON TABLE public.player_match_stats TO service_role;

GRANT ALL ON SEQUENCE public.player_match_stats_id_seq TO anon;
GRANT ALL ON SEQUENCE public.player_match_stats_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.player_match_stats_id_seq TO service_role;

GRANT ALL ON TABLE public.player_registration TO anon;
GRANT ALL ON TABLE public.player_registration TO authenticated;
GRANT ALL ON TABLE public.player_registration TO service_role;

GRANT ALL ON SEQUENCE public.player_registration_id_seq TO anon;
GRANT ALL ON SEQUENCE public.player_registration_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.player_registration_id_seq TO service_role;

GRANT ALL ON TABLE public.rate_limit_buckets TO anon;
GRANT ALL ON TABLE public.rate_limit_buckets TO authenticated;
GRANT ALL ON TABLE public.rate_limit_buckets TO service_role;

GRANT ALL ON TABLE public.review_flags TO anon;
GRANT ALL ON TABLE public.review_flags TO authenticated;
GRANT ALL ON TABLE public.review_flags TO service_role;

GRANT ALL ON TABLE public.riot_rank_history TO anon;
GRANT ALL ON TABLE public.riot_rank_history TO authenticated;
GRANT ALL ON TABLE public.riot_rank_history TO service_role;

GRANT ALL ON SEQUENCE public.riot_rank_history_id_seq TO anon;
GRANT ALL ON SEQUENCE public.riot_rank_history_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.riot_rank_history_id_seq TO service_role;

GRANT ALL ON TABLE public.riot_season_ranks TO anon;
GRANT ALL ON TABLE public.riot_season_ranks TO authenticated;
GRANT ALL ON TABLE public.riot_season_ranks TO service_role;

GRANT ALL ON TABLE public.scrim_listings TO anon;
GRANT ALL ON TABLE public.scrim_listings TO authenticated;
GRANT ALL ON TABLE public.scrim_listings TO service_role;

GRANT ALL ON TABLE public.scrim_offers TO anon;
GRANT ALL ON TABLE public.scrim_offers TO authenticated;
GRANT ALL ON TABLE public.scrim_offers TO service_role;

GRANT ALL ON TABLE public.scrim_requests TO anon;
GRANT ALL ON TABLE public.scrim_requests TO authenticated;
GRANT ALL ON TABLE public.scrim_requests TO service_role;

GRANT ALL ON TABLE public.scrim_slot_claims TO anon;
GRANT ALL ON TABLE public.scrim_slot_claims TO authenticated;
GRANT ALL ON TABLE public.scrim_slot_claims TO service_role;

GRANT ALL ON TABLE public.scrim_slots TO anon;
GRANT ALL ON TABLE public.scrim_slots TO authenticated;
GRANT ALL ON TABLE public.scrim_slots TO service_role;

GRANT ALL ON TABLE public.seasons TO anon;
GRANT ALL ON TABLE public.seasons TO authenticated;
GRANT ALL ON TABLE public.seasons TO service_role;

GRANT ALL ON TABLE public.site_content TO anon;
GRANT ALL ON TABLE public.site_content TO authenticated;
GRANT ALL ON TABLE public.site_content TO service_role;

GRANT ALL ON TABLE public.stat_import_batches TO anon;
GRANT ALL ON TABLE public.stat_import_batches TO authenticated;
GRANT ALL ON TABLE public.stat_import_batches TO service_role;

GRANT ALL ON TABLE public.stat_import_errors TO anon;
GRANT ALL ON TABLE public.stat_import_errors TO authenticated;
GRANT ALL ON TABLE public.stat_import_errors TO service_role;

GRANT ALL ON SEQUENCE public.stat_import_errors_id_seq TO anon;
GRANT ALL ON SEQUENCE public.stat_import_errors_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.stat_import_errors_id_seq TO service_role;

GRANT ALL ON TABLE public.stat_record_overrides TO anon;
GRANT ALL ON TABLE public.stat_record_overrides TO authenticated;
GRANT ALL ON TABLE public.stat_record_overrides TO service_role;

GRANT ALL ON TABLE public.stat_records TO anon;
GRANT ALL ON TABLE public.stat_records TO authenticated;
GRANT ALL ON TABLE public.stat_records TO service_role;

GRANT ALL ON TABLE public.team_invites TO anon;
GRANT ALL ON TABLE public.team_invites TO authenticated;
GRANT ALL ON TABLE public.team_invites TO service_role;

GRANT ALL ON TABLE public.team_memberships TO anon;
GRANT ALL ON TABLE public.team_memberships TO authenticated;
GRANT ALL ON TABLE public.team_memberships TO service_role;

GRANT ALL ON SEQUENCE public.team_memberships_id_seq TO anon;
GRANT ALL ON SEQUENCE public.team_memberships_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.team_memberships_id_seq TO service_role;

GRANT ALL ON TABLE public.team_roster_announcements TO anon;
GRANT ALL ON TABLE public.team_roster_announcements TO authenticated;
GRANT ALL ON TABLE public.team_roster_announcements TO service_role;

GRANT ALL ON TABLE public.teams TO anon;
GRANT ALL ON TABLE public.teams TO authenticated;
GRANT ALL ON TABLE public.teams TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;

-- Storage buckets the migrations create (20260207_001, 20261208_001).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('profile-icons', 'profile-icons', true, 5242880, array['image/png','image/jpeg','image/webp','image/svg+xml']),
  ('team-logos', 'team-logos', true, 5242880, array['image/png','image/jpeg','image/webp','image/svg+xml']),
  ('stats-imports', 'stats-imports', false, 52428800, array['text/csv', 'application/vnd.ms-excel']),
  ('article-media', 'article-media', true, 5242880, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do nothing;
