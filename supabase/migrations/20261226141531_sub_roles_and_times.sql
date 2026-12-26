-- Subs pick the roles they play and when a match can start, replacing the
-- free-text note on /subs. `note` stays until no live code reads it.

alter table public.sub_availability
  add column if not exists roles text[] not null default '{}'
    check (roles <@ array['Duelist', 'Initiator', 'Controller', 'Sentinel', 'Flex']::text[]),
  -- Match start times they can make, Central hours, both ends included. Null is any time.
  add column if not exists earliest_start smallint check (earliest_start between 0 and 23),
  add column if not exists latest_start smallint check (latest_start between 0 and 23),
  add constraint sub_availability_start_order check (earliest_start <= latest_start);
