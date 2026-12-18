-- A withdraw decides which offers to decline from a read taken before it locks the request, so an
-- offer that lands in between stayed pending on a withdrawn request, its Discord thread open with
-- an Accept that can't work. Under the lock, decline whatever is still pending once the request
-- has left 'open' for good (withdrawn or closed).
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
