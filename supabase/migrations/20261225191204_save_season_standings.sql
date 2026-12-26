-- Two results saved at the same moment recalculate the same standings twice. The slower one could
-- fail halfway, or put back a table that misses the other result. Each calculation now takes a
-- number before it reads the results, and only a higher number than the last one saved may save.
create sequence public.standings_calculation_seq;
revoke all on sequence public.standings_calculation_seq from public, anon, authenticated;
grant usage on sequence public.standings_calculation_seq to service_role;

create function public.start_standings_calculation()
returns bigint
language sql
volatile
set search_path = public
as $$
  select nextval('public.standings_calculation_seq');
$$;

-- Replace a season's calculated standings, creating their batch the first time. Returns the batch
-- id, or null when a later calculation is already saved.
create function public.save_season_standings(p_calculation bigint, p_batch jsonb, p_rows jsonb)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_new public.stat_import_batches%rowtype :=
    jsonb_populate_record(null::public.stat_import_batches, p_batch);
  v_id uuid;
  v_saved bigint;
begin
  -- One at a time per season. A row lock is not enough: the first save has no row yet.
  perform pg_advisory_xact_lock(hashtextextended('standings:' || v_new.season_id::text, 0));

  select id, (metadata->>'calculation')::bigint into v_id, v_saved
  from public.stat_import_batches
  where season_id = v_new.season_id
    and metadata->>'import_type' = v_new.metadata->>'import_type'
    and metadata->>'source' = v_new.metadata->>'source'
  order by created_at desc
  limit 1;

  if v_saved >= p_calculation then
    return null;
  end if;

  if v_id is null then
    v_id := v_new.id;
    perform public.insert_stat_batch(p_batch);
  end if;
  -- created_at is what "newest batch" means to every reader, so each save moves it forward.
  update public.stat_import_batches
    set created_at = v_new.created_at,
        approved_at = v_new.approved_at,
        row_count = v_new.row_count,
        accepted_count = v_new.accepted_count,
        metadata = v_new.metadata || jsonb_build_object('calculation', p_calculation)
    where id = v_id;

  delete from public.leaderboard_entries where import_batch_id = v_id;
  insert into public.leaderboard_entries (
    import_batch_id, season_id, split, as_of_date, team_id, matches_played, wins, losses,
    map_wins, map_losses, round_wins, round_losses, round_diff, points, tiebreaker_score, rank,
    metadata
  )
  select
    v_id, v_new.season_id, r.split, r.as_of_date, r.team_id, r.matches_played, r.wins, r.losses,
    r.map_wins, r.map_losses, r.round_wins, r.round_losses, r.round_diff, r.points,
    r.tiebreaker_score, r.rank, r.metadata
  from jsonb_populate_recordset(null::public.leaderboard_entries, p_rows) as r;

  return v_id;
end;
$$;

-- The site's server is the only caller.
revoke all on function public.start_standings_calculation() from public, anon, authenticated;
grant execute on function public.start_standings_calculation() to service_role;
revoke all on function public.save_season_standings(bigint, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_season_standings(bigint, jsonb, jsonb) to service_role;
