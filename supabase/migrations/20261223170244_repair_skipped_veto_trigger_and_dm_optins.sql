-- Production's ledger lists 20261203_001 and 20261204_002 as applied, but the baseline only
-- recorded them. Production still ran the 20261129_001 version of this trigger function and had no
-- discord_match_dm_optins table. Both statements do nothing new where the originals did run.

-- Same as 20261203_001: pool edits bump open matches, a reschedule keeps the veto.
create or replace function public.update_match_veto_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  pool_changed boolean := new.veto_revision is distinct from old.veto_revision;
  log_lines constant jsonpath := 'strict $[*] ? (@.type() == "string")';
  old_log jsonb := coalesce(jsonb_path_query_array(old.metadata->'map_vetoes', log_lines, '{}'::jsonb, true), '[]'::jsonb);
  new_log jsonb := coalesce(jsonb_path_query_array(new.metadata->'map_vetoes', log_lines, '{}'::jsonb, true), '[]'::jsonb);
  match_changed boolean := row(new.team_a_id, new.team_b_id, new.best_of, new.season_id)
    is distinct from row(old.team_a_id, old.team_b_id, old.best_of, old.season_id);
  schedule_changed boolean := new.scheduled_at is distinct from old.scheduled_at;
begin
  if match_changed then
    new.veto_run := null;
  end if;

  if new.veto_run is not null and new_log <> '[]'::jsonb
     and (new_log is distinct from old_log or old.veto_run is null) then
    raise exception using errcode = 'RV001', message = 'This match already has a site veto';
  end if;

  if match_changed or (new.veto_run is null and (
    pool_changed or new_log is distinct from old_log or old.veto_run is not null
  )) then
    new.veto_prep := new.veto_prep - 'ready' - 'coinWinnerId';
  end if;

  if match_changed or schedule_changed or pool_changed
    or new.veto_run is distinct from old.veto_run
    or new.veto_prep is distinct from old.veto_prep
    or row(new.status, new.approval_status) is distinct from row(old.status, old.approval_status)
    or new_log is distinct from old_log then
    new.veto_revision := old.veto_revision + 1;
  else
    new.veto_revision := old.veto_revision;
  end if;
  return new;
end;
$$;

-- Same as 20261204_002: players who turned on `/match-dms`.
create table if not exists public.discord_match_dm_optins (
  discord_user_id text primary key,
  opted_in_at timestamptz not null default now()
);

-- Server-only: read and written through the service role.
alter table public.discord_match_dm_optins enable row level security;
revoke all on table public.discord_match_dm_optins from anon, authenticated;
grant select, insert, update, delete on public.discord_match_dm_optins to service_role;
