-- Team roles in Discord follow the rosters. The code is in src/lib/server/discord-roles/.

-- The on/off switch. No row means off.
create table if not exists public.discord_role_sync (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

-- The roles the bot gave. It only ever removes these, so roles given by hand stay.
-- No foreign keys: a role still has to come off after its team or the player's profile is deleted.
create table if not exists public.discord_team_roles (
  discord_id text not null,
  role_id text not null,
  -- False while Discord refuses, such as for a player who isn't in the server.
  granted boolean not null,
  error text,
  -- When Discord was last asked about it, which spaces out retries and re-checks.
  checked_at timestamptz not null default now(),
  -- Set when an admin approves a removal that was held for being one of many.
  removal_approved_at timestamptz,
  primary key (discord_id, role_id)
);

-- Server-only.
alter table public.discord_role_sync enable row level security;
revoke all on table public.discord_role_sync from anon, authenticated;
grant select, insert, update, delete on public.discord_role_sync to service_role;

alter table public.discord_team_roles enable row level security;
revoke all on table public.discord_team_roles from anon, authenticated;
grant select, insert, update, delete on public.discord_team_roles to service_role;
