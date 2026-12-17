-- Scrim finder (docs/scrim-finder-design.md).
--
-- scrim_requests: a side asks for a scrim inside a time window.
-- scrim_offers: another side proposes an exact time inside the window.
--
-- A side is either a league team (team_id: its captain or manager acts for it)
-- or a signed-in player's own pickup side (profile_id, shown as "<name> Team"),
-- so preseason trial lineups can scrim before rosters are set. Exactly one is set.
--
-- Accepting an offer books the request; the booking lives on the request
-- (accepted_offer_id, scheduled_at) since a request has at most one.
-- Discord (src/lib/server/scrims/discord.ts): a new request is announced in
-- #scrims, and every offer gets a private thread there for the two sides, with
-- Accept / Decline buttons. The thread follows the offer's status and closes
-- when it is declined, withdrawn or cancelled, or 6h after a booked scrim.
-- An 'open' request past window_end is filtered out at read time (no cron).

create table if not exists public.scrim_requests (
  id uuid primary key default gen_random_uuid(),
  team_id uuid references public.teams (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  window_start timestamptz not null,
  window_end timestamptz not null,
  map_count smallint not null check (map_count between 1 and 5),
  maps text[] not null default '{}',
  note text check (note is null or char_length(note) <= 500),
  status text not null default 'open'
    check (status in ('open', 'booked', 'withdrawn', 'closed')),
  -- Booking, set when an offer is accepted.
  accepted_offer_id uuid,
  scheduled_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles (id) on delete set null,
  -- The #scrims announcement: claimed once by the bot sync, deleted once the request leaves 'open'.
  announced_at timestamptz,
  discord_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint scrim_requests_side_check check (num_nonnulls(team_id, profile_id) = 1),
  constraint scrim_requests_window_check check (window_end > window_start),
  constraint scrim_requests_booking_check check (
    status <> 'booked' or (accepted_offer_id is not null and scheduled_at is not null)
  )
);

create index if not exists scrim_requests_open_idx
  on public.scrim_requests (window_end) where status = 'open';
create index if not exists scrim_requests_side_idx
  on public.scrim_requests ((coalesce(team_id, profile_id)), created_at desc);

drop trigger if exists scrim_requests_set_updated_at on public.scrim_requests;
create trigger scrim_requests_set_updated_at
  before update on public.scrim_requests
  for each row execute function public.set_updated_at();

create table if not exists public.scrim_offers (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.scrim_requests (id) on delete cascade,
  team_id uuid references public.teams (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  proposed_at timestamptz not null,
  note text check (note is null or char_length(note) <= 500),
  -- cancelled: the booking this offer made was cancelled.
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'withdrawn', 'cancelled')),
  -- The offer's private Discord thread, opened and closed by the bot sync.
  -- thread_claimed_at stops two sync runs opening one each; discord_message_id
  -- is the prompt with the buttons; discord_status is the status last posted there.
  thread_claimed_at timestamptz,
  discord_thread_id text,
  discord_message_id text,
  discord_status text,
  thread_closed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint scrim_offers_side_check check (num_nonnulls(team_id, profile_id) = 1)
);

-- One live offer per side per request.
create unique index if not exists scrim_offers_one_pending_idx
  on public.scrim_offers (request_id, (coalesce(team_id, profile_id))) where status = 'pending';
create index if not exists scrim_offers_side_idx
  on public.scrim_offers ((coalesce(team_id, profile_id)), created_at desc);
-- The bot sync: live offers still waiting for a thread, and threads still open.
create index if not exists scrim_offers_thread_todo_idx
  on public.scrim_offers (proposed_at)
  where (status in ('pending', 'accepted') and discord_thread_id is null)
    or (discord_thread_id is not null and thread_closed_at is null);
-- The bot sync: requests to announce, and announcements to take down.
create index if not exists scrim_requests_announce_idx
  on public.scrim_requests (created_at)
  where announced_at is null or discord_message_id is not null;

alter table public.scrim_requests
  drop constraint if exists scrim_requests_accepted_offer_fkey,
  add constraint scrim_requests_accepted_offer_fkey
    foreign key (accepted_offer_id) references public.scrim_offers (id) on delete set null;

-- Accept an offer atomically: only one accept on an open request can win.
-- Returns false if the request is no longer open or the offer isn't pending.
-- Authorization is checked by the server before calling.
create or replace function public.accept_scrim_offer(p_offer_id uuid)
returns boolean
language plpgsql
as $$
declare
  v_offer public.scrim_offers%rowtype;
begin
  select * into v_offer from public.scrim_offers
    where id = p_offer_id and status = 'pending'
    for update;
  if not found then
    return false;
  end if;

  update public.scrim_requests r
    set status = 'booked',
        accepted_offer_id = v_offer.id,
        scheduled_at = v_offer.proposed_at
    where r.id = v_offer.request_id
      and r.status = 'open'
      -- Same checks as accept() in src/lib/scrims/lifecycle.ts: still open, offer upcoming, slot inside the window.
      and r.window_end > now()
      and v_offer.proposed_at > now()
      and v_offer.proposed_at >= r.window_start
      and v_offer.proposed_at < r.window_end;
  if not found then
    return false;
  end if;

  update public.scrim_offers set status = 'accepted' where id = v_offer.id;
  update public.scrim_offers set status = 'declined'
    where request_id = v_offer.request_id and status = 'pending';
  return true;
end;
$$;

alter table public.scrim_requests enable row level security;
alter table public.scrim_offers enable row level security;

-- Supabase no longer auto-grants new tables (since 2026-10-30). Server only.
grant select, insert, update, delete on public.scrim_requests to service_role;
grant select, insert, update, delete on public.scrim_offers to service_role;
revoke execute on function public.accept_scrim_offer(uuid) from public, anon, authenticated;
grant execute on function public.accept_scrim_offer(uuid) to service_role;
