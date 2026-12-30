-- A match deleted or cancelled and then posted again within 24 hours keeps its predictions.
--
-- Predictions on a free schedule match, and picks on a Swiss or LCQ match, are saved under that
-- match's id. When a match goes, what identifies it is kept here. The next match between the same
-- two teams takes the row and records the old id in metadata.carried_from, which
-- src/lib/rolling-pickems.ts reads. Triggers, because matches are created and removed from the
-- admin pages, Discord threads and Discord events alike.

-- No foreign keys: a match can go because its team or season is being deleted.
create table if not exists public.removed_matches (
  match_id uuid primary key,
  -- The id its predictions are saved under: an earlier match's, if this one was a repost itself.
  slot_match_id uuid not null,
  season_id uuid,
  team_a_id uuid not null,
  team_b_id uuid not null,
  stage text,
  designation text,
  out_of_group boolean not null,
  -- When the match was first posted, which the 24-hour notice rule goes by.
  first_created_at timestamptz not null,
  removed_at timestamptz not null default now()
);

-- Server-only.
alter table public.removed_matches enable row level security;
revoke all on table public.removed_matches from anon, authenticated;
grant select, insert, update, delete on public.removed_matches to service_role;

create or replace function public.remember_removed_match() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_carried jsonb := old.metadata -> 'carried_from';
begin
  -- Brought back: it has its own predictions again.
  if tg_op = 'UPDATE' and new.status <> 'cancelled' then
    delete from public.removed_matches where match_id = new.id;
    return null;
  end if;
  -- A cancelled match was remembered when it was cancelled, and may have been replaced since.
  if old.status = 'cancelled' then
    return null;
  end if;

  delete from public.removed_matches where removed_at < now() - interval '24 hours';
  insert into public.removed_matches (
    match_id, slot_match_id, season_id, team_a_id, team_b_id, stage, designation, out_of_group,
    first_created_at
  )
  values (
    old.id,
    coalesce((v_carried ->> 'match_id')::uuid, old.id),
    old.season_id, old.team_a_id, old.team_b_id, old.stage,
    coalesce(old.metadata ->> 'designation', v_carried ->> 'designation'),
    coalesce(old.metadata ->> 'out_of_group', '') = 'true',
    coalesce((v_carried ->> 'created_at')::timestamptz, old.created_at)
  )
  on conflict (match_id) do nothing;
  return null;
end;
$$;

create or replace function public.carry_over_removed_match() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed public.removed_matches;
begin
  delete from public.removed_matches
  where match_id = (
    select r.match_id
    from public.removed_matches r
    where r.removed_at >= now() - interval '24 hours'
      and r.season_id is not distinct from new.season_id
      and least(r.team_a_id, r.team_b_id) = least(new.team_a_id, new.team_b_id)
      and greatest(r.team_a_id, r.team_b_id) = greatest(new.team_a_id, new.team_b_id)
    -- Usually there is one. With more, the one most like the new match, then the latest.
    order by
      (r.out_of_group = (coalesce(new.metadata ->> 'out_of_group', '') = 'true')) desc,
      (r.stage is not distinct from new.stage) desc,
      r.removed_at desc
    limit 1
    for update skip locked
  )
  returning * into v_removed;

  if v_removed.match_id is not null then
    new.metadata := coalesce(new.metadata, '{}'::jsonb) || jsonb_build_object(
      'carried_from', jsonb_build_object(
        'match_id', v_removed.slot_match_id,
        'created_at', v_removed.first_created_at,
        'designation', v_removed.designation
      )
    );
  end if;
  return new;
end;
$$;

revoke all on function public.remember_removed_match() from public, anon, authenticated;
revoke all on function public.carry_over_removed_match() from public, anon, authenticated;

create or replace trigger remember_deleted_match
  after delete on public.matches
  for each row execute function public.remember_removed_match();

create or replace trigger remember_cancelled_match
  after update of status on public.matches
  for each row
  when ((old.status = 'cancelled') is distinct from (new.status = 'cancelled'))
  execute function public.remember_removed_match();

create or replace trigger carry_over_removed_match
  before insert on public.matches
  for each row execute function public.carry_over_removed_match();
