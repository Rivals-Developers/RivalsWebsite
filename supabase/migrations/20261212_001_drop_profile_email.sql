-- Stop storing email addresses.
--
-- Login asks Auth0/Discord only for identity (openid profile), never email, and
-- nothing on the site uses an address: names fall back to the display name,
-- Riot name or Discord username. This drops what was collected before.
--
-- Deploy the code that no longer selects profiles.email first, then run this:
-- the old code reads the column and would error once it is gone.

-- The directory view exposes profiles.email, so it has to be rebuilt without
-- it before the column can go. A view's columns can't be removed by
-- `create or replace`, hence drop + create.
drop view if exists public.player_directory;

alter table public.profiles drop column if exists email;

create view public.player_directory
with (security_invoker = true) as
select
  p.id as profile_id,
  p.display_name,
  p.display_name_is_custom,
  p.avatar_url,
  p.role,
  p.discord_id,
  p.discord_username,
  primary_account.riot_name,
  primary_account.riot_tag,
  primary_account.puuid,
  coalesce(accounts.puuids, '{}') as puuids,
  coalesce(accounts.riot_ids, '{}') as riot_ids,
  latest_signup.season_id as latest_signup_season_id,
  latest_signup.status as latest_signup_status,
  latest_signup.discord_handle as latest_signup_discord_handle
from public.profiles p
left join lateral (
  select a.riot_name, a.riot_tag, a.puuid
  from public.riot_accounts a
  where a.profile_id = p.id and a.is_primary
) primary_account on true
left join lateral (
  select
    array_agg(a.puuid order by a.is_primary desc, a.created_at)
      filter (where a.puuid is not null) as puuids,
    array_agg(
      case when a.riot_tag is null then a.riot_name else a.riot_name || '#' || a.riot_tag end
      order by a.is_primary desc, a.created_at
    ) as riot_ids
  from public.riot_accounts a
  where a.profile_id = p.id and a.status = 'approved'
) accounts on true
left join lateral (
  select s.season_id, s.status, s.discord_handle
  from public.player_signups s
  where s.profile_id = p.id
  order by s.updated_at desc
  limit 1
) latest_signup on true;

-- Recreating the view loses its old grants, and Supabase no longer grants new
-- objects automatically. Same access as before; it is security_invoker, so
-- profiles' row-level security still applies to each caller.
grant select on public.player_directory to anon, authenticated, service_role;
