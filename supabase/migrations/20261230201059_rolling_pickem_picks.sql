-- Rolling pick'ems: each match locks at its own start, so picks are saved one at a time.
-- They stay in pickem_submissions: payload.picks maps slot to team, and payload.picked_at maps
-- slot to when that pick was made, which decides whether it beat the match's real start.

-- Save or clear one pick without touching the others, so two quick saves can't undo each other.
create or replace function public.save_pickem_pick(
  p_event_id uuid,
  p_season_id uuid,
  p_profile_id uuid,
  p_kind text,
  p_slot_key text,
  p_team_id uuid -- null clears the pick
) returns jsonb
language sql
set search_path = ''
as $$
  insert into public.pickem_submissions as s (event_id, season_id, profile_id, kind, payload)
  values (
    p_event_id, p_season_id, p_profile_id, p_kind,
    case when p_team_id is null then jsonb_build_object('picks', '{}'::jsonb, 'picked_at', '{}'::jsonb)
    else jsonb_build_object(
      'picks', jsonb_build_object(p_slot_key, p_team_id),
      'picked_at', jsonb_build_object(p_slot_key, now())
    ) end
  )
  on conflict (season_id, profile_id, kind) do update
    set event_id = excluded.event_id,
      payload = jsonb_build_object(
        'picks',
        (coalesce(s.payload -> 'picks', '{}'::jsonb) - p_slot_key) || (excluded.payload -> 'picks'),
        'picked_at',
        (coalesce(s.payload -> 'picked_at', '{}'::jsonb) - p_slot_key)
          || (excluded.payload -> 'picked_at')
      )
  returning payload;
$$;

revoke all on function public.save_pickem_pick(uuid, uuid, uuid, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.save_pickem_pick(uuid, uuid, uuid, text, text, uuid)
  to service_role;

-- The site saves picks through the server only. Without this, a signed-in member could write
-- their own row directly and backdate a pick.
revoke insert, update, delete on table public.pickem_submissions from anon, authenticated;
