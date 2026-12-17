-- Scrim moves and posts run under the request's row lock, so concurrent moves queue up and
-- each move's writes land together or not at all (docs/scrim-finder-design.md, Discord notes).
--
-- Lock order: a request row first, then its offers. Every function below follows it, so two
-- moves on one request can't wait on each other's offers and deadlock.

-- A booked scrim whose accepted offer goes away (its team or profile is deleted) is released:
-- it reopens while its window runs, else closes. Same rule as cancelling.
create or replace function public.scrim_release_booking()
returns trigger
language plpgsql
as $$
begin
  update public.scrim_requests
    set status = case when window_end > now() then 'open' else 'closed' end,
        accepted_offer_id = null,
        scheduled_at = null
    where accepted_offer_id = old.id;
  return old;
end;
$$;

drop trigger if exists scrim_offers_release_booking on public.scrim_offers;
create trigger scrim_offers_release_booking
  before delete on public.scrim_offers
  for each row execute function public.scrim_release_booking();

-- Accept an offer. Same checks as accept() in src/lib/scrims/lifecycle.ts; the request is
-- locked first so it can't be booked, withdrawn or cancelled alongside this.
create or replace function public.accept_scrim_offer(p_offer_id uuid)
returns boolean
language plpgsql
as $$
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

-- Apply one lifecycle move's effects, all or nothing. The caller decided the move from a
-- snapshot; p_expect_status and p_expect_offer are the request as the snapshot saw it. If it
-- has moved on since, or any row isn't in the `from` state it was decided from, this raises
-- 'scrim_conflict' and nothing is written. p_cancel_by is set only for cancelling a booking.
create or replace function public.scrim_apply_move(
  p_request_id uuid,
  p_expect_status text,
  p_expect_offer uuid,
  p_effects jsonb,
  p_cancel_by uuid default null
)
returns boolean
language plpgsql
as $$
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
  return true;
end;
$$;

-- Post a request. The open-request cap is counted and the row inserted under one lock per side,
-- so two posts at once can't both squeeze past the cap.
create or replace function public.scrim_add_request(
  p_team_id uuid,
  p_profile_id uuid,
  p_created_by uuid,
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_map_count smallint,
  p_maps text[],
  p_note text,
  p_time_crunch text,
  p_cap integer
)
returns uuid
language plpgsql
as $$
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

-- Send an offer. The request is locked and must still be open, so an offer can't land on a
-- request that booked or closed a moment earlier.
create or replace function public.scrim_add_offer(
  p_request_id uuid,
  p_team_id uuid,
  p_profile_id uuid,
  p_created_by uuid,
  p_proposed_at timestamptz,
  p_block_count smallint,
  p_note text,
  p_id uuid default null
)
returns uuid
language plpgsql
as $$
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

revoke execute on function public.accept_scrim_offer(uuid) from public, anon, authenticated;
grant execute on function public.accept_scrim_offer(uuid) to service_role;
revoke execute on function public.scrim_apply_move(uuid, text, uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.scrim_apply_move(uuid, text, uuid, jsonb, uuid) to service_role;
revoke execute on function public.scrim_add_request(uuid, uuid, uuid, timestamptz, timestamptz, smallint, text[], text, text, integer) from public, anon, authenticated;
grant execute on function public.scrim_add_request(uuid, uuid, uuid, timestamptz, timestamptz, smallint, text[], text, text, integer) to service_role;
revoke execute on function public.scrim_add_offer(uuid, uuid, uuid, uuid, timestamptz, smallint, text, uuid) from public, anon, authenticated;
grant execute on function public.scrim_add_offer(uuid, uuid, uuid, uuid, timestamptz, smallint, text, uuid) to service_role;
