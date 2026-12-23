-- Scrim offers can start every 15 minutes (was 30). Same function as 20261217_003 with that one
-- change; without it, editing a request declines pending offers at :15 or :45.
--
-- Edit an open scrim request. Runs under the request's row lock (same lock order as
-- 20261217_001: request, then its offers), so an edit can't race an accept or a new offer.
--
-- Pending offers that no longer fit the edited request are declined, the same fit rules as
-- checkOffer() in src/lib/scrims/lifecycle.ts: the start must be a 15-minute slot inside the
-- window, and an offer's hours must fit both the map count and the time left in the window.
-- Returns how many offers were declined. Raises 'scrim_conflict' if the request isn't the
-- side's, isn't open, or its window is already over.
create or replace function public.scrim_edit_request(
  p_request_id uuid,
  p_side uuid,
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_map_count smallint,
  p_maps text[],
  p_note text,
  p_time_crunch text
)
returns integer
language plpgsql
as $$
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
        or mod(extract(epoch from o.proposed_at - p_window_start)::bigint, 900) <> 0
        or coalesce(o.block_count, 1) > least(
          p_map_count::numeric,
          floor(extract(epoch from p_window_end - o.proposed_at) / 3600)
        )
      );
  get diagnostics v_declined = row_count;
  return v_declined;
end;
$$;

revoke execute on function public.scrim_edit_request(uuid, uuid, timestamptz, timestamptz, smallint, text[], text, text) from public, anon, authenticated;
grant execute on function public.scrim_edit_request(uuid, uuid, timestamptz, timestamptz, smallint, text[], text, text) to service_role;
