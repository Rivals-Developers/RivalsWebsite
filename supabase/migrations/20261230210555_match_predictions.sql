-- Predictions: members put points on the winner of a regular season match, and a win pays out by
-- how everyone else's points were spread. The rules are in src/lib/predictions.ts.

create table if not exists public.match_predictions (
  id uuid primary key default gen_random_uuid(),
  -- The season's 'matchups' event, which also says whether predictions are open.
  event_id uuid not null references public.pickem_events (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  -- A matchup of the event. Not a foreign key: saving the event replaces its pickem_matches rows,
  -- and a free schedule match never has one.
  slot_key text not null,
  team_id uuid not null references public.teams (id) on delete cascade,
  points integer not null check (points > 0),
  -- Decides whether it beat the match's real start.
  placed_at timestamptz not null default now(),
  unique (event_id, profile_id, slot_key)
);

create index if not exists match_predictions_profile_idx on public.match_predictions (profile_id);
create index if not exists match_predictions_team_idx on public.match_predictions (team_id);

-- Server-only: predictions stay hidden until their match starts.
alter table public.match_predictions enable row level security;
revoke all on table public.match_predictions from anon, authenticated;
grant select, insert, update, delete on public.match_predictions to service_role;

-- Save, change or clear (null team) one prediction. False when the points aren't there.
--
-- p_budget is everything the member has had to spend: their allowance plus what settled matches won
-- or lost them. Points on any match not in p_settled are still tied up. They are added up here,
-- under a lock, so two saves at once can't spend the same points.
create or replace function public.save_match_prediction(
  p_event_id uuid,
  p_profile_id uuid,
  p_slot_key text,
  p_team_id uuid,
  p_points integer,
  p_budget integer,
  p_settled text[]
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_tied_up bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_event_id::text || p_profile_id::text, 0));

  if p_team_id is null then
    delete from public.match_predictions
    where event_id = p_event_id and profile_id = p_profile_id and slot_key = p_slot_key;
    return true;
  end if;

  select coalesce(sum(points), 0) into v_tied_up
  from public.match_predictions
  where event_id = p_event_id and profile_id = p_profile_id
    and slot_key <> p_slot_key and slot_key <> all (p_settled);

  if v_tied_up + p_points > p_budget then
    return false;
  end if;

  insert into public.match_predictions (event_id, profile_id, slot_key, team_id, points)
  values (p_event_id, p_profile_id, p_slot_key, p_team_id, p_points)
  on conflict (event_id, profile_id, slot_key) do update
    set team_id = excluded.team_id, points = excluded.points, placed_at = now();
  return true;
end;
$$;

revoke all on function public.save_match_prediction(uuid, uuid, text, uuid, integer, integer, text[])
  from public, anon, authenticated;
grant execute on function public.save_match_prediction(uuid, uuid, text, uuid, integer, integer, text[])
  to service_role;
