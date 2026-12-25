-- Players who said they can stand in for a team in a league match (/subs).
-- One row per player; it stops showing once available_until passes, so a
-- forgotten entry goes away by itself. Turning it off deletes the row.

create table if not exists public.sub_availability (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  -- Weekdays they can play, Central time: 0 is Sunday, 6 is Saturday.
  days smallint[] not null
    check (cardinality(days) between 1 and 7 and days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  note text check (char_length(note) <= 200),
  available_until timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists sub_availability_until_idx on public.sub_availability (available_until);

-- Server-only: read and written through the service role.
alter table public.sub_availability enable row level security;
revoke all on table public.sub_availability from anon, authenticated;
grant select, insert, update, delete on public.sub_availability to service_role;
