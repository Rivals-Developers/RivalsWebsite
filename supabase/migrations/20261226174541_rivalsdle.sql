-- Rivalsdle, the daily guess-the-player game (/rivalsdle). One mystery player a day, Central time.

create table if not exists public.rivalsdle_puzzles (
  day date primary key,
  -- "Rivalsdle #12". Counts puzzles, so a day without one leaves no gap.
  number integer not null unique check (number > 0),
  -- Not a foreign key: a deleted or merged profile must not take the day's games with it.
  answer_id uuid not null,
  -- Everyone who can be guessed with their clue values, fixed for the day so that a stat
  -- import can't change a running game. See CluePlayer in src/lib/rivalsdle.ts.
  players jsonb not null check (jsonb_typeof(players) = 'array'),
  created_at timestamptz not null default now()
);

create table if not exists public.rivalsdle_games (
  day date not null references public.rivalsdle_puzzles (day) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  guesses uuid[] not null check (cardinality(guesses) between 1 and 6),
  solved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (day, profile_id)
);

create index if not exists rivalsdle_games_profile_idx on public.rivalsdle_games (profile_id, day desc);

-- Server-only: the answer is in here.
alter table public.rivalsdle_puzzles enable row level security;
alter table public.rivalsdle_games enable row level security;
revoke all on table public.rivalsdle_puzzles, public.rivalsdle_games from anon, authenticated;
grant select, insert, update, delete on public.rivalsdle_puzzles, public.rivalsdle_games
  to service_role;

-- Add one guess. A finished game or a repeated guess is left as it is, so two tabs
-- or a resent request can't spend a guess twice.
create or replace function public.rivalsdle_guess(
  p_day date, p_profile_id uuid, p_guess uuid, p_solved boolean
) returns void
language sql
set search_path = ''
as $$
  insert into public.rivalsdle_games as g (day, profile_id, guesses, solved)
  values (p_day, p_profile_id, array[p_guess], p_solved)
  on conflict (day, profile_id) do update
    set guesses = g.guesses || p_guess, solved = p_solved, updated_at = now()
    where not g.solved and cardinality(g.guesses) < 6 and not p_guess = any (g.guesses);
$$;

-- Everyone whose run of solved days is still alive: it reaches today or yesterday.
create or replace function public.rivalsdle_streaks(p_today date)
returns table (profile_id uuid, streak integer)
language sql
stable
set search_path = ''
as $$
  select run.profile_id, count(*)::integer
  from (
    select g.profile_id, g.day,
      g.day - (row_number() over (partition by g.profile_id order by g.day))::integer as run_start
    from public.rivalsdle_games g
    where g.solved and g.day <= p_today
  ) run
  group by run.profile_id, run.run_start
  having max(run.day) >= p_today - 1;
$$;

revoke all on function public.rivalsdle_guess(date, uuid, uuid, boolean)
  from public, anon, authenticated;
revoke all on function public.rivalsdle_streaks(date) from public, anon, authenticated;
grant execute on function public.rivalsdle_guess(date, uuid, uuid, boolean) to service_role;
grant execute on function public.rivalsdle_streaks(date) to service_role;
