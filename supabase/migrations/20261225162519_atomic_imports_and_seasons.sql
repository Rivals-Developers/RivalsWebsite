-- Saves that used to be several requests in a row, where a failure part-way left the match,
-- stat batch or season half written. Each function below is one transaction: all of it lands, or
-- none of it does.

-- A match's per-player series totals, replaced as a set.
create or replace function public.replace_player_match_stats(p_match_id uuid, p_rows jsonb)
returns void
language plpgsql
set search_path = public
as $$
begin
  -- Two rebuilds of one match take turns, so the second can't collide with the first's rows.
  perform 1 from public.matches where id = p_match_id for update;
  delete from public.player_match_stats where match_id = p_match_id;
  insert into public.player_match_stats (
    match_id, profile_id, team_id, status, reviewed_at, agents, games, games_won, games_lost,
    rounds, rounds_won, rounds_lost, acs, kd, kast_pct, adr, kills, deaths, assists, fk, fd,
    hs_pct, econ_rating, kpg, kpr, dpg, dpr, apg, apr, fkpg, fdpg, plants, plants_per_game,
    defuses, defuses_per_game, metadata
  )
  select
    r.match_id, r.profile_id, r.team_id, r.status, r.reviewed_at, r.agents, r.games,
    r.games_won, r.games_lost, r.rounds, r.rounds_won, r.rounds_lost, r.acs, r.kd, r.kast_pct,
    r.adr, r.kills, r.deaths, r.assists, r.fk, r.fd, r.hs_pct, r.econ_rating, r.kpg, r.kpr,
    r.dpg, r.dpr, r.apg, r.apr, r.fkpg, r.fdpg, r.plants, r.plants_per_game, r.defuses,
    r.defuses_per_game, r.metadata
  from jsonb_populate_recordset(null::public.player_match_stats, coalesce(p_rows, '[]'::jsonb)) as r;
end;
$$;

-- An import's record in stat_import_batches. Used by the two functions below.
create or replace function public.insert_stat_batch(p_batch jsonb)
returns void
language sql
set search_path = public
as $$
  insert into public.stat_import_batches (
    id, uploaded_by_profile_id, season_id, source_filename, display_name, import_kind, section,
    sort_order, status, dry_run, row_count, accepted_count, rejected_count,
    approved_by_profile_id, approved_at, metadata
  )
  select
    r.id, r.uploaded_by_profile_id, r.season_id, r.source_filename, r.display_name,
    r.import_kind, r.section, r.sort_order, r.status, r.dry_run, r.row_count, r.accepted_count,
    r.rejected_count, r.approved_by_profile_id, r.approved_at, r.metadata
  from jsonb_populate_record(null::public.stat_import_batches, p_batch) as r;
$$;

-- Fill a stat batch with new rows, replacing any it had. p_new_batch creates the batch first.
-- p_metadata is merged into the batch's metadata, so a setting changed meanwhile is kept.
-- Without p_approved_by and p_approved_at, the batch keeps its approver.
create or replace function public.replace_batch_stats(
  p_batch_id uuid,
  p_rows jsonb,
  p_metadata jsonb default '{}'::jsonb,
  p_approved_by uuid default null,
  p_approved_at timestamptz default null,
  p_new_batch jsonb default null
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_new_batch is not null then
    perform public.insert_stat_batch(p_new_batch);
  end if;
  perform 1 from public.stat_import_batches where id = p_batch_id for update;
  if not found then
    raise exception 'stat batch % not found', p_batch_id using errcode = 'P0002';
  end if;

  delete from public.rivals_group_stats where import_batch_id = p_batch_id;
  insert into public.rivals_group_stats (
    import_batch_id, imported_by_profile_id, imported_at, profile_id, player_name, agents,
    games, games_won, games_lost, rounds, rounds_won, rounds_lost, acs, kd, kast_pct, adr,
    kills, deaths, assists, fk, fd, hs_pct, econ_rating, kpg, kpr, dpg, dpr, apg, apr, fkpg,
    fdpg, plants, plants_per_game, defuses, defuses_per_game, mk_2k, mk_3k, mk_4k, mk_5k, mk_6k,
    mk_7k, clutches_won, clutches_attempted, league_rank
  )
  select
    r.import_batch_id, r.imported_by_profile_id, r.imported_at, r.profile_id, r.player_name,
    r.agents, r.games, r.games_won, r.games_lost, r.rounds, r.rounds_won, r.rounds_lost, r.acs,
    r.kd, r.kast_pct, r.adr, r.kills, r.deaths, r.assists, r.fk, r.fd, r.hs_pct, r.econ_rating,
    r.kpg, r.kpr, r.dpg, r.dpr, r.apg, r.apr, r.fkpg, r.fdpg, r.plants, r.plants_per_game,
    r.defuses, r.defuses_per_game, r.mk_2k, r.mk_3k, r.mk_4k, r.mk_5k, r.mk_6k, r.mk_7k,
    r.clutches_won, r.clutches_attempted, r.league_rank
  from jsonb_populate_recordset(null::public.rivals_group_stats, coalesce(p_rows, '[]'::jsonb)) as r;
  get diagnostics v_count = row_count;

  update public.stat_import_batches
    set row_count = v_count,
        accepted_count = v_count,
        rejected_count = 0,
        approved_by_profile_id = coalesce(p_approved_by, approved_by_profile_id),
        approved_at = coalesce(p_approved_at, approved_at),
        metadata = coalesce(metadata, '{}'::jsonb) || p_metadata
    where id = p_batch_id;
end;
$$;

-- Write an imported result: the match (created when p_new_match is given), its maps, map stats,
-- series totals and score. The maps and stats it held before are replaced. p_metadata is merged
-- into the match as it is now, so a veto saved while the import was being prepared is kept.
create or replace function public.apply_match_import(
  p_match_id uuid,
  p_result jsonb,
  p_metadata jsonb,
  p_maps jsonb default '[]'::jsonb,
  p_map_stats jsonb default '[]'::jsonb,
  p_totals jsonb default '[]'::jsonb,
  p_batch jsonb default null,
  p_new_match jsonb default null
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_result public.matches%rowtype := jsonb_populate_record(null::public.matches, p_result);
begin
  if p_new_match is not null then
    insert into public.matches (
      id, status, approval_status, best_of, scheduled_at, ended_at, team_a_id, team_b_id,
      team_a_score, team_b_score, winner_team_id, submitted_by_profile_id, approved_by_profile_id,
      approved_at, season_id, stage, metadata
    )
    select
      r.id, r.status, r.approval_status, r.best_of, r.scheduled_at, r.ended_at, r.team_a_id,
      r.team_b_id, r.team_a_score, r.team_b_score, r.winner_team_id, r.submitted_by_profile_id,
      r.approved_by_profile_id, r.approved_at, r.season_id, r.stage, r.metadata
    from jsonb_populate_record(null::public.matches, p_new_match) as r;
  end if;
  perform 1 from public.matches where id = p_match_id for update;
  if not found then
    raise exception 'match % not found', p_match_id using errcode = 'P0002';
  end if;

  if p_batch is not null then
    perform public.insert_stat_batch(p_batch);
  end if;

  -- The map stats go with their maps (on delete cascade).
  delete from public.match_maps where match_id = p_match_id;
  insert into public.match_maps (
    id, match_id, map_order, map_name, team_a_rounds, team_b_rounds, imported_by_profile_id,
    source_filename, metadata
  )
  select
    r.id, r.match_id, r.map_order, r.map_name, r.team_a_rounds, r.team_b_rounds,
    r.imported_by_profile_id, r.source_filename, r.metadata
  from jsonb_populate_recordset(null::public.match_maps, coalesce(p_maps, '[]'::jsonb)) as r;
  insert into public.player_match_map_stats (
    match_map_id, match_id, profile_id, team_id, player_name, puuid, agents, games, games_won,
    games_lost, rounds, rounds_won, rounds_lost, acs, kd, kast_pct, adr, kills, deaths, assists,
    fk, fd, hs_pct, econ_rating, kpg, kpr, dpg, dpr, apg, apr, fkpg, fdpg, plants,
    plants_per_game, defuses, defuses_per_game, mk_2k, mk_3k, mk_4k, mk_5k, mk_6k, mk_7k,
    clutches_won, clutches_attempted, metadata
  )
  select
    r.match_map_id, r.match_id, r.profile_id, r.team_id, r.player_name, r.puuid, r.agents,
    r.games, r.games_won, r.games_lost, r.rounds, r.rounds_won, r.rounds_lost, r.acs, r.kd,
    r.kast_pct, r.adr, r.kills, r.deaths, r.assists, r.fk, r.fd, r.hs_pct, r.econ_rating, r.kpg,
    r.kpr, r.dpg, r.dpr, r.apg, r.apr, r.fkpg, r.fdpg, r.plants, r.plants_per_game, r.defuses,
    r.defuses_per_game, r.mk_2k, r.mk_3k, r.mk_4k, r.mk_5k, r.mk_6k, r.mk_7k, r.clutches_won,
    r.clutches_attempted, r.metadata
  from jsonb_populate_recordset(null::public.player_match_map_stats, coalesce(p_map_stats, '[]'::jsonb)) as r;
  perform public.replace_player_match_stats(p_match_id, p_totals);

  update public.matches
    set team_a_score = v_result.team_a_score,
        team_b_score = v_result.team_b_score,
        winner_team_id = v_result.winner_team_id,
        stage = v_result.stage,
        status = 'completed',
        ended_at = now(),
        metadata = (coalesce(metadata, '{}'::jsonb) - 'forfeit') || p_metadata
    where id = p_match_id;
end;
$$;

-- Create a season (p_id null) or update one. Only one season can be active and only one can take
-- signups, so turning either on turns it off everywhere else in the same transaction. Columns
-- missing from p_values keep their value.
create or replace function public.save_season(p_id uuid, p_values jsonb)
returns setof public.seasons
language plpgsql
set search_path = public
as $$
declare
  v public.seasons%rowtype;
begin
  -- Two saves take turns, so they can't both end up active.
  perform 1 from public.seasons order by id for update;
  if p_id is null then
    v.id := gen_random_uuid();
    v.kind := 'rivals';
    v.is_active := false;
    v.signups_open := false;
    v.metadata := '{}'::jsonb;
  else
    select * into v from public.seasons where id = p_id;
    if not found then
      raise exception 'season % not found', p_id using errcode = 'P0002';
    end if;
  end if;
  v := jsonb_populate_record(v, p_values - 'id');

  if v.is_active then
    update public.seasons set is_active = false where is_active and id <> v.id;
  end if;
  if v.signups_open then
    update public.seasons set signups_open = false where signups_open and id <> v.id;
  end if;

  if p_id is null then
    return query
      insert into public.seasons (
        id, code, name, kind, starts_on, ends_on, is_active, signups_open, calculator_opens_at,
        metadata, summary, winner_team_id, runner_up_team_id, third_place_team_id,
        mvp_profile_id, final_leaderboard_batch_id, champion_clip_url
      )
      values (
        v.id, v.code, v.name, v.kind, v.starts_on, v.ends_on, v.is_active, v.signups_open,
        v.calculator_opens_at, v.metadata, v.summary, v.winner_team_id, v.runner_up_team_id,
        v.third_place_team_id, v.mvp_profile_id, v.final_leaderboard_batch_id,
        v.champion_clip_url
      )
      returning *;
  else
    return query
      update public.seasons
        set code = v.code,
            name = v.name,
            kind = v.kind,
            starts_on = v.starts_on,
            ends_on = v.ends_on,
            is_active = v.is_active,
            signups_open = v.signups_open,
            calculator_opens_at = v.calculator_opens_at,
            metadata = v.metadata,
            summary = v.summary,
            winner_team_id = v.winner_team_id,
            runner_up_team_id = v.runner_up_team_id,
            third_place_team_id = v.third_place_team_id,
            mvp_profile_id = v.mvp_profile_id,
            final_leaderboard_batch_id = v.final_leaderboard_batch_id,
            champion_clip_url = v.champion_clip_url
        where id = v.id
        returning *;
  end if;
end;
$$;

-- The site's server is the only caller.
revoke all on function public.replace_player_match_stats(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.replace_player_match_stats(uuid, jsonb)
  to service_role;
revoke all on function public.insert_stat_batch(jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_stat_batch(jsonb)
  to service_role;
revoke all on function public.replace_batch_stats(uuid, jsonb, jsonb, uuid, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.replace_batch_stats(uuid, jsonb, jsonb, uuid, timestamptz, jsonb)
  to service_role;
revoke all on function public.apply_match_import(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_match_import(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)
  to service_role;
revoke all on function public.save_season(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_season(uuid, jsonb)
  to service_role;
